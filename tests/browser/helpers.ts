import {
  expect,
  type BrowserContext,
  type FileChooser,
  type Page,
} from "@playwright/test";
import { toV1 } from "../../src/store/convert";
import { FORMAT_KEY, parseKey, readMap } from "../../src/store/records";

/** Lets the page finish what the last step started: two animation frames,
 *  enough for React to render and run its effects. Not a pause to wait for
 *  something; wait for that thing itself. */
export async function settle(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

/** Holds back the page's animation frames, as a busy page does by painting
 *  late, until the returned function releases them. */
export async function holdFrames(page: Page) {
  await page.evaluate(() => {
    const held = new Map<number, FrameRequestCallback>();
    const request = window.requestAnimationFrame;
    const cancel = window.cancelAnimationFrame;
    let next = -1;
    window.requestAnimationFrame = (callback) => {
      held.set(next, callback);
      return next--;
    };
    window.cancelAnimationFrame = (id) => {
      if (!held.delete(id)) cancel.call(window, id);
    };
    (window as unknown as { releaseFrames(): void }).releaseFrames = () => {
      window.requestAnimationFrame = request;
      window.cancelAnimationFrame = cancel;
      for (const callback of held.values()) request.call(window, callback);
    };
  });
  return () =>
    page.evaluate(() =>
      (window as unknown as { releaseFrames(): void }).releaseFrames(),
    );
}

/** Holds back the page's requests for `url`, as a slow connection does,
 *  until the returned function lets them go. */
export async function holdRequests(page: Page, url: RegExp) {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(url, async (route) => {
    await released;
    await route.continue();
  });
  return release;
}

/** Holds back the page's zero-delay timers, as a busy page does by running
 *  them late, until the returned function runs them, in order, before it
 *  returns. Radix gives the focus back after a dialog has closed in such a
 *  timer, so holding them opens that gap for as long as a test needs. */
export async function holdTimers(page: Page) {
  await page.evaluate(() => {
    const held = new Map<number, () => void>();
    const set = window.setTimeout;
    const clear = window.clearTimeout;
    let next = -1;
    window.setTimeout = ((
      handler: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (delay || typeof handler !== "function")
        return set.call(window, handler, delay, ...args);
      held.set(next, () => handler(...args));
      return next--;
    }) as typeof window.setTimeout;
    window.clearTimeout = (id) => {
      if (id === undefined || !held.delete(id)) clear.call(window, id);
    };
    (window as unknown as { releaseTimers(): void }).releaseTimers = () => {
      window.setTimeout = set;
      // One may clear another still held.
      for (const [id, run] of held) {
        held.delete(id);
        run();
      }
      window.clearTimeout = clear;
    };
  });
  return () =>
    page.evaluate(() =>
      (window as unknown as { releaseTimers(): void }).releaseTimers(),
    );
}

/** Tabs opened from now on don't tell each other of their saves, as one
 *  running an older version of Faden doesn't: a tab hears of another's only
 *  when it is shown or gets the focus. */
export const keepSavesQuiet = (context: BrowserContext) =>
  context.addInitScript(() => {
    BroadcastChannel.prototype.postMessage = () => {};
  });

/** Settings save after a short pause; waits for that save, e.g. before a
 *  reload. (Waiting on the pending-save marker instead was tried; WebKit
 *  reloads then failed now and then, so the pause stays until that is
 *  understood.) */
export async function waitForSave(page: Page) {
  await page.waitForTimeout(700);
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
}

/** Waits for every running animation and transition on the page to end,
 *  for measuring things that slide or fade in. One that repeats forever
 *  never ends, so it is left out. */
export async function animationsDone(page: Page) {
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished),
    ),
  );
}

type Followed = Window & { openDialogs?: Set<Element> };
/** Radix's event for a dialog or menu giving the focus back, which it sends
 *  to the element a moment after that element has left the page. */
const FOCUS_BACK = "focusScope.autoFocusOnUnmount";

/** Notes every dialog and menu as it opens, for `dialogClosed`. Call it
 *  once the page has loaded (again after a reload), before the first one
 *  opens. */
export async function followDialogs(page: Page) {
  await page.evaluate((event) => {
    const open = new Set<Element>();
    (window as Followed).openDialogs = open;
    const follow = (el: Element) => {
      if (open.has(el)) return;
      open.add(el);
      el.addEventListener(event, () => open.delete(el), { once: true });
    };
    // Radix's own: Version History and the comment panels are plain
    // sections with role="dialog" and send no such event.
    const selector = '[role="dialog"][data-state], [role="menu"][data-state]';
    const scan = (node: Node) => {
      if (!(node instanceof Element)) return;
      if (node.matches(selector)) follow(node);
      node.querySelectorAll(selector).forEach(follow);
    };
    scan(document.body);
    new MutationObserver((changes) => {
      for (const change of changes) change.addedNodes.forEach(scan);
    }).observe(document.body, { childList: true, subtree: true });
  }, FOCUS_BACK);
}

/** Waits until every dialog and menu that opened has closed and given the
 *  focus back: to what opened it, the row it moved, the writing or the
 *  page. Radix does that a moment after it has left the page, and a menu
 *  opened before then loses the focus to it and closes. Only Radix's own
 *  event says it has happened; where the focus lands doesn't. If Radix
 *  renamed the event, this would time out, never pass early. It also
 *  waits for no element with role="dialog" at all, so not for use while
 *  Version History or a comment panel is open. */
export async function dialogClosed(page: Page) {
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const open = (window as Followed).openDialogs;
        if (!open) throw new Error("Call followDialogs first.");
        return open.size;
      }),
    )
    .toBe(0);
}

/** Backs up the writing in Settings → Storage and backup, closes Settings
 *  again, and returns the backup's text. */
export async function backUp(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog
    .getByRole("tab", { name: "Storage and backup", exact: true })
    .click();
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Back up", exact: true }).click();
  const chunks: Buffer[] = [];
  for await (const chunk of await (await pending).createReadStream())
    chunks.push(Buffer.from(chunk));
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  return Buffer.concat(chunks).toString();
}

/** Opens the New file dialog (New folder with `folder`) from the files
 *  panel, showing the files first when they are hidden, and returns its
 *  import button: Import files, or Open files in the desktop app. */
export async function openImport(page: Page, folder = false, open = "Import") {
  const button = page.getByRole("button", {
    name: folder ? "New folder" : "New file",
    exact: true,
  });
  const show = page.getByRole("button", { name: "Show files", exact: true });
  // Wait for the page to draw one of them before choosing.
  await expect(button.or(show).first()).toBeVisible();
  if (!(await button.isVisible())) await show.click();
  await button.click();
  return page.getByRole("button", {
    name: `${open} ${folder ? "folder" : "files"}`,
    exact: true,
  });
}

/** Catches every file picker the page opens from now on; each call of the
 *  returned function gives the next one. Once called, take every later
 *  picker in the test from it, or the next call gets an older picker. Use
 *  it instead of `page.waitForEvent("filechooser")` for a second picker in
 *  one test. That wait has Playwright catch pickers only while it waits,
 *  and stop as soon as one arrives. In Firefox the stop can reach the
 *  browser before the picker it caught has been set up, so a real picker
 *  opens and never closes in the test browser, and the input opens no
 *  other picker. */
export function catchFileChoosers(page: Page) {
  const caught: FileChooser[] = [];
  const waiting: ((chooser: FileChooser) => void)[] = [];
  page.on("filechooser", (chooser) => {
    const next = waiting.shift();
    if (next) next(chooser);
    else caught.push(chooser);
  });
  return () =>
    caught.length
      ? Promise.resolve(caught.shift()!)
      : new Promise<FileChooser>((resolve) => waiting.push(resolve));
}

const mac = process.platform === "darwin";
/** Caret keys that do the same on every platform. On macOS, Home, End and
 *  Ctrl+End don't move the caret in a text field; ⌘ plus an arrow does. */
export const keys = {
  documentStart: mac ? "Meta+ArrowUp" : "Control+Home",
  documentEnd: mac ? "Meta+ArrowDown" : "Control+End",
  lineStart: mac ? "Meta+ArrowLeft" : "Home",
  selectToLineEnd: mac ? "Meta+Shift+ArrowRight" : "Shift+End",
};

/** Whether the app takes the page for a Mac's (⌘ shortcuts). Not always
 *  where the test runs: the Chromium and Firefox profiles report Windows. */
export const appOnMac = (page: Page) =>
  page.evaluate(() =>
    /Mac|iPhone|iPad|iPod/i.test(
      (navigator as Navigator & { userAgentData?: { platform?: string } })
        .userAgentData?.platform ||
        navigator.platform ||
        navigator.userAgent,
    ),
  );

/** Find and replace: Ctrl+H, or ⌘⌥F on a Mac (⌘H hides the app there). */
export const replaceKeys = async (page: Page) =>
  (await appOnMac(page)) ? "Meta+Alt+KeyF" : "ControlOrMeta+h";

/** Whether Tab reaches buttons. WebKit on macOS skips them, as Safari
 *  does by default; only ⌥Tab reaches them there. */
export const tabReachesButtons = (page: Page) =>
  !(mac && page.context().browser()?.browserType().name() === "webkit");

/** Presses Tab (or Shift+Tab) so that it reaches buttons: ⌥Tab in WebKit
 *  on macOS. (A Radix focus trap ignores ⌥Tab, so inside a dialog use
 *  plain Tab and tabReachesButtons.) */
export async function pressTab(page: Page, { shift = false } = {}) {
  await page.keyboard.press(
    `${tabReachesButtons(page) ? "" : "Alt+"}${shift ? "Shift+" : ""}Tab`,
  );
}

/** Everything the browser has stored for the app, by key. */
export function storedEntries(page: Page) {
  return page.evaluate(
    () =>
      new Promise<[string, any][]>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("keyval", "readonly");
          const store = tx.objectStore("keyval");
          const keys = store.getAllKeys();
          const values = store.getAll();
          tx.oncomplete = () => {
            open.result.close();
            resolve(keys.result.map((k, i) => [String(k), values.result[i]]));
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
}

/** The writing as stored, made up from its records, versions inline; or
 *  undefined if nothing is saved. */
export async function savedWorkspace(page: Page): Promise<any> {
  const stored = new Map(await storedEntries(page));
  const format = stored.get(FORMAT_KEY);
  return format ? toV1(readMap(stored), format.scope).workspace : undefined;
}

/** Whether a stored key is the record of a file's text. */
export const isTextKey = (key: unknown) =>
  typeof key === "string" && parseKey(key)?.kind === "body";

/**
 * From now on, each save of a file's text is written, but the app hears
 * that it is done only when let, as from a slow disk: the transaction
 * commits, and its completion reaches the app later. Each held save is
 * known by the text it wrote.
 */
export async function holdSaveEnds(page: Page) {
  await page.evaluate(() => {
    const held: { text: string; end(): void }[] = ((
      window as any
    ).heldSaveEnds = []);
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: any,
      key?: IDBValidKey,
    ) {
      if (/^faden\.w\.[^.]+\.body\.[^.]+$/.test(String(key)))
        (this.transaction as any).heldText = value.markdown;
      return put.call(this, value, key);
    } as typeof put;
    const done = Object.getOwnPropertyDescriptor(
      IDBTransaction.prototype,
      "oncomplete",
    )!;
    Object.defineProperty(IDBTransaction.prototype, "oncomplete", {
      ...done,
      set(this: IDBTransaction, then: ((e: Event) => void) | null) {
        done.set!.call(
          this,
          then &&
            function (this: IDBTransaction, event: Event) {
              const text = (this as any).heldText;
              if (typeof text === "string")
                held.push({ text, end: () => then.call(this, event) });
              else then.call(this, event);
            },
        );
      },
    });
  });
  const texts = () =>
    page.evaluate(() =>
      (window as any).heldSaveEnds.map((s: { text: string }) => s.text),
    ) as Promise<string[]>;
  return {
    /** The texts of the saves written and not yet heard of, oldest first. */
    texts,
    /** Waits until exactly these saves are held, oldest first. */
    reached: (...expected: string[]) => expect.poll(texts).toEqual(expected),
    /** Lets the app hear of the oldest held save, which must be of `text`. */
    letEnd: async (text: string) => {
      const found = await page.evaluate((text) => {
        const held = (window as any).heldSaveEnds;
        if (held[0]?.text !== text)
          return held.map((s: { text: string }) => s.text);
        held.shift().end();
        return null;
      }, text);
      if (found)
        throw new Error(
          `Expected a held save of ${JSON.stringify(text)} to let end, but ${found.length ? `the held saves are ${JSON.stringify(found)}` : "no save is held"}.`,
        );
    },
  };
}

/** Marks the page as moved by keys, as Tab would (ui/keyboardRings.ts),
 *  without moving the focus: focus rings show from then on. */
export async function keysMode(page: Page) {
  await page.evaluate(() =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" })),
  );
}

/** The card at the desk's right edge that switches the writing's views
 *  and modes. Phones have none: the File menu holds them. */
export const viewsCard = (page: Page) =>
  page.getByRole("complementary", { name: "Views" });

/** Whether the page is as narrow as a phone's (App.tsx's 759px). */
export const phoneWide = (page: Page) =>
  (page.viewportSize()?.width ?? 1280) < 760;

/** Clicks a view's button in the views card: "Version history", "Find",
 *  "Markdown", "Formatting", "Focus mode", "Comments"
 *  or "Proofreading". Its name may go on with a shortcut. */
export async function viewButton(page: Page, name: string) {
  await viewsCard(page)
    .getByRole("button", { name: new RegExp(`^${name}`) })
    .click();
}

const VIEWS = [
  "Version history",
  "Find",
  "Markdown",
  "Formatting",
  "Focus mode",
];
/** Whether `item`, a File menu item's name on phones, is a view the
 *  views card switches on wider screens. */
export const inViewsCard = (page: Page, item: string) =>
  !phoneWide(page) && VIEWS.includes(item);

/** Enters focus mode, with hyper focus (typewriter scrolling and fading)
 *  unless Settings turned it off: by the views card, or on a phone by its
 *  row in the File menu, which closes the menu. */
export async function enterFocusMode(page: Page) {
  if (!phoneWide(page)) await viewButton(page, "Focus mode");
  else {
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.getByRole("button", { name: "File menu", exact: true }).click();
    await page
      .getByRole("menuitemcheckbox", { name: "Focus mode", exact: true })
      .click();
    await expect(page.getByRole("menu")).toHaveCount(0);
  }
  await expect(page.locator(".app")).toHaveClass(/focus-mode/);
}

/** Turns off focus mode's full screen in Settings → Appearance, for tests
 *  that resize the window in focus mode: a browser can't resize a window
 *  that fills the screen. */
export async function focusWithoutFullScreen(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("tab", { name: "Appearance" }).click();
  const full = dialog.getByRole("switch", { name: "Full screen" });
  // Not offered where the screen can't be filled.
  if (await full.count()) {
    await full.click();
    await expect(full).not.toBeChecked();
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
}

/** Switches the open file between the visual editor and its Markdown
 *  source: by the views card, or on a phone by the switch in the File
 *  menu, closing the menu, which the switch leaves open. */
export async function switchSource(page: Page) {
  if (!phoneWide(page)) return viewButton(page, "Markdown");
  // A click on the File menu while a menu still closes would be lost.
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.getByRole("button", { name: "File menu", exact: true }).click();
  await page
    .getByRole("menuitemcheckbox", { name: "Markdown", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
}
