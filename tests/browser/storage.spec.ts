// Settings → Storage and backup: saved where and when, space used, protection from
// cleanup, and backups. The browser's storage answers are stubbed, so each
// case runs the same in every browser.
import { test, expect, type Page } from "./test";
import { savedWorkspace, storedEntries, switchSource } from "./helpers";

type Stub = {
  persisted?: boolean;
  persist?: boolean;
  /** null: the browser has no estimate(). */
  estimate?: { usage: number; quota: number } | null;
  /** Neither persisted() nor persist(). */
  noPersistence?: boolean;
};
async function stubStorage(page: Page, stub: Stub) {
  await page.addInitScript((stub: Stub) => {
    const proto = StorageManager.prototype as any;
    const define = (name: string, value: unknown) =>
      Object.defineProperty(proto, name, { value, configurable: true });
    if (stub.noPersistence) {
      define("persisted", undefined);
      define("persist", undefined);
    } else {
      let kept = !!stub.persisted;
      define("persisted", async () => kept);
      define("persist", async () => (kept = kept || !!stub.persist));
    }
    if (stub.estimate === null) define("estimate", undefined);
    else if (stub.estimate) define("estimate", async () => stub.estimate);
  }, stub);
}
// Every browser reports the same user agent, so the Safari-only line is
// tested on purpose below rather than appearing in the WebKit run. Neither
// names a Mac, so shortcuts stay Ctrl-based on the test machine.
const OTHER_BROWSER =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const SAFARI =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
test.use({ userAgent: OTHER_BROWSER });

/** Makes Faden look installed (opened from the Home Screen or Dock). */
async function asInstalled(page: Page) {
  await page.addInitScript(() => {
    const matchMedia = window.matchMedia.bind(window);
    window.matchMedia = (query: string) =>
      query.includes("display-mode: standalone")
        ? ({
            ...matchMedia(query),
            matches: true,
            media: query,
          } as MediaQueryList)
        : matchMedia(query);
  });
}
async function start(page: Page) {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
}
async function openStorage(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(
    dialog.getByRole("tab", { name: "Appearance", selected: true }),
  ).toBeVisible();
  await dialog.getByRole("tab", { name: "Storage and backup" }).click();
  await expect(
    dialog.getByRole("tab", { name: "Storage and backup", selected: true }),
  ).toBeVisible();
  return dialog;
}
const dialog = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const row = (page: Page, label: string) =>
  dialog(page).locator(`[data-row="${label}"]`);

test("Storage and backup shows at a glance: saved where and when, backed up, space used, protected", async ({
  page,
}) => {
  await stubStorage(page, {
    persisted: true,
    estimate: { usage: 3_000_000, quota: 10_000_000_000 },
  });
  await start(page);
  await page.locator(".tiptap").fill("A few words.");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await openStorage(page);
  await expect(row(page, "Saved")).toHaveText(/^Savedjust now$/);
  // Backup comes first, then version history and space, then how long
  // versions are kept.
  await expect(dialog(page).locator("[data-row]")).toHaveText([
    /^Saved/,
    /^Last backup/,
    /^Restore from backup/,
    /^Version history/,
    /^Space used/,
    /^Keep automatic versions/,
  ]);
  await expect(dialog(page).locator("section h3")).toHaveText([
    "Backup",
    "Storage",
  ]);
  // Far from the browser's limit: only the amount, no limit or bar.
  const space = row(page, "Space used");
  await expect(space).toHaveText(/^Space used\d+(\.\d)? (bytes|KB)$/);
  await expect(space.getByRole("meter")).toHaveCount(0);
  // The breakdown waits behind its button.
  await space.getByRole("button", { name: "Show details" }).click();
  await expect(space).toContainText(/Writing\s*\d+(\.\d)? (bytes|KB)/);
  await expect(space).toContainText(/Version history\s*0 bytes/);
  await expect(space).toContainText(/Safety copies\s*0 bytes/);
  await expect(space).toContainText(/Offline app\s*0 bytes/);
  await expect(row(page, "Version history")).toHaveText(
    /^Version history0 bytes$/,
  );
  // Protected: the row has nothing to say.
  await expect(row(page, "Protected from cleanup")).toHaveCount(0);
  // Works offline and Install app are about the app: they are in About.
  await expect(row(page, "Works offline")).toHaveCount(0);
  await dialog(page).getByRole("tab", { name: "About" }).click();
  await expect(row(page, "Works offline")).toContainText("Off in development");
  await dialog(page).getByRole("tab", { name: "Storage and backup" }).click();

  // No backup yet: the one reminder in the section.
  const backup = row(page, "Last backup");
  await expect(backup).toContainText("Never");
  await expect(backup).toContainText("Your writing is only in this browser.");
  const download = page.waitForEvent("download");
  await backup.getByRole("button", { name: "Back up", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("faden-workspace.json");
  await expect(backup).toContainText("just now");
  await expect(backup).not.toContainText("only in this browser");
  // Safety copies show only once there are some.
  await expect(row(page, "Safety copies")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  await openStorage(page);
  await expect(row(page, "Last backup")).toContainText("just now");
});

/**
 * A browser that answers persist() by itself: no until `grant` is set in
 * localStorage. Counts the requests in `faden.asks` (localStorage), so a
 * count survives a reload.
 */
async function stubAnswers(page: Page) {
  await page.addInitScript(() => {
    const proto = StorageManager.prototype as any;
    const asked = () =>
      localStorage.setItem(
        "test.asks",
        String(Number(localStorage.getItem("test.asks")) + 1),
      );
    let kept = false;
    Object.defineProperty(proto, "persisted", {
      value: async () => kept,
      configurable: true,
    });
    Object.defineProperty(proto, "persist", {
      value: async () => {
        asked();
        kept = localStorage.getItem("test.grant") === "1";
        return kept;
      },
      configurable: true,
    });
  });
}
const asks = (page: Page) =>
  page.evaluate(() => Number(localStorage.getItem("test.asks")));

test("where the browser decides by itself, Faden asks on every visit and after a backup", async ({
  page,
}) => {
  await stubAnswers(page);
  await start(page);
  // Asked at once, without waiting for the writer.
  await expect.poll(() => asks(page)).toBe(1);
  const dialog = await openStorage(page);
  const keeping = row(page, "Protected from cleanup");
  await expect(keeping).toContainText("The browser said no.");
  // A backup asks again.
  await row(page, "Last backup")
    .getByRole("button", { name: "Back up", exact: true })
    .click();
  await expect.poll(() => asks(page)).toBe(2);
  // Try again asks too, and works once the browser agrees.
  await page.evaluate(() => localStorage.setItem("test.grant", "1"));
  await keeping.getByRole("button", { name: "Try again" }).click();
  await expect(keeping).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  // The next visit asks again by itself, after an earlier no.
  await page.evaluate(() => localStorage.setItem("test.grant", "0"));
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  await expect.poll(() => asks(page)).toBe(4);
  await page.evaluate(() => localStorage.setItem("test.grant", "1"));
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  await expect.poll(() => asks(page)).toBe(5);
  await openStorage(page);
  await expect(row(page, "Protected from cleanup")).toHaveCount(0);
});

test.describe("in Firefox, which asks the writer", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
  });
  test("it asks only on Protect or a backup, and a backup not again for a week after a no", async ({
    page,
  }) => {
    await stubAnswers(page);
    await start(page);
    await page.locator(".tiptap").fill("Words that matter.");
    await expect(page.locator(".save-indicator")).toHaveText("Saved");
    const dialog = await openStorage(page);
    const keeping = row(page, "Protected from cleanup");
    await expect(
      keeping.getByRole("button", { name: "Protect" }),
    ).toBeVisible();
    // Nothing has asked: no prompt the writer didn't call for.
    expect(await asks(page)).toBe(0);
    const backup = row(page, "Last backup").getByRole("button", {
      name: "Back up",
      exact: true,
    });
    await backup.click();
    await expect.poll(() => asks(page)).toBe(1);
    await expect(keeping).toContainText("The browser said no.");
    // After a no, another backup doesn't ask; Try again does.
    await backup.click();
    await expect(row(page, "Last backup")).toContainText("just now");
    expect(await asks(page)).toBe(1);
    await keeping.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => asks(page)).toBe(2);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    // Remembered: still "said no" after a reload, without asking again.
    await page.reload();
    await expect(page.locator(".tiptap")).toBeVisible();
    await openStorage(page);
    await expect(row(page, "Protected from cleanup")).toContainText(
      "The browser said no.",
    );
    expect(await asks(page)).toBe(2);
  });
});

test("with no estimate and no persistence, Storage and backup shows only what it knows", async ({
  page,
}) => {
  await stubStorage(page, { estimate: null, noPersistence: true });
  await start(page);
  await openStorage(page);
  const space = row(page, "Space used");
  await expect(space).toContainText(/\d+(\.\d)? (bytes|KB)/);
  await expect(space).not.toContainText(" of ");
  await expect(space.getByRole("meter")).toHaveCount(0);
  await expect(row(page, "Protected from cleanup")).toHaveCount(0);
});

test("nearly full shows a warning and the bar", async ({ page }) => {
  await stubStorage(page, {
    persisted: true,
    estimate: { usage: 900_000_000, quota: 1_000_000_000 },
  });
  await start(page);
  await openStorage(page);
  const space = row(page, "Space used");
  await expect(space).toContainText("of 1 GB");
  await expect(space).toContainText(
    "Almost full. Remove old versions, or delete files you no longer need, then delete them from the trash.",
  );
  await expect(space.getByRole("meter")).toHaveAttribute("aria-valuenow", "90");
  // The line's link opens the version history by file.
  await space.getByRole("button", { name: "Remove old versions" }).click();
  const history = row(page, "Version history");
  await expect(
    history.getByRole("button", { name: "Hide version history by file" }),
  ).toBeVisible();
  await expect(history).toContainText("No earlier versions yet.");
});

test("from half the browser's limit, Space used shows the limit and a bar, without a warning", async ({
  page,
}) => {
  await stubStorage(page, {
    persisted: true,
    estimate: { usage: 600_000_000, quota: 1_000_000_000 },
  });
  await start(page);
  await openStorage(page);
  const space = row(page, "Space used");
  await expect(space).toContainText("of 1 GB");
  await expect(space.getByRole("meter")).toHaveAttribute("aria-valuenow", "60");
  await expect(space).not.toContainText("Almost full");
});

test("running out of space says so in plain words, in the app and in Storage and backup", async ({
  page,
}) => {
  await stubStorage(page, { persisted: true });
  await start(page);
  await page.locator(".tiptap").fill("Saved first.");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    (window as any).__full = true;
    IDBObjectStore.prototype.put = function (value: any, key?: IDBValidKey) {
      // Every save of typing writes the file's text record.
      if ((window as any).__full && String(key).includes(".body."))
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      return put.call(this, value, key);
    } as typeof put;
  });
  await page.locator(".tiptap").fill("Not saved yet.");
  await expect(page.locator(".save-indicator")).toHaveText("Not saved");
  await expect(
    page.getByText(/This browser has no more room for Faden/),
  ).toBeVisible();
  // Its button opens Settings on Storage and backup, not the first section.
  await page.getByRole("button", { name: "Storage and backup" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(
    settings.getByRole("tab", { name: "Storage and backup", selected: true }),
  ).toBeVisible();
  const saved = row(page, "Saved");
  await expect(saved).toContainText("Not saved");
  await expect(saved).toContainText("no more room for Faden");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
  await page.evaluate(() => ((window as any).__full = false));
  await page.getByRole("button", { name: "Retry save" }).click();
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await openStorage(page);
  await expect(row(page, "Saved")).toContainText("just now");
});

test("a failed save of writing already stored leaves Saved in Storage and backup; a failed save of an edit still shows Not saved", async ({
  page,
}) => {
  await stubStorage(page, { persisted: true });
  await start(page);
  await page.locator(".tiptap").fill("Saved first.");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await expect
    .poll(async () => (await savedWorkspace(page)).docs[0].markdown)
    .toBe("Saved first.");
  // The next transaction that can write fails, as storage that fails at
  // times does, and Ctrl/⌘+S saves the writing already stored again.
  await page.evaluate(() => {
    (window as any).aborted = false;
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (
      this: IDBDatabase,
      ...args: Parameters<typeof transaction>
    ) {
      const tx = transaction.apply(this, args);
      if (args[1] === "readwrite") {
        IDBDatabase.prototype.transaction = transaction;
        // Told a task after the abort, once the save has heard of it.
        tx.addEventListener("abort", () =>
          setTimeout(() => ((window as any).aborted = true)),
        );
        // Once the save's requests are made, in the same task.
        queueMicrotask(() => tx.abort());
      }
      return tx;
    } as typeof transaction;
  });
  await page.keyboard.press("ControlOrMeta+s");
  await expect
    .poll(() => page.evaluate(() => (window as any).aborted))
    .toBe(true);
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await openStorage(page);
  const saved = row(page, "Saved");
  await expect(saved).toContainText("just now");
  await expect(saved).not.toContainText("Not saved");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  // A failure that leaves an edit unsaved is still told there.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: any, key?: IDBValidKey) {
      if (String(key).includes(".body."))
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      return put.call(this, value, key);
    } as typeof put;
  });
  await page.locator(".tiptap").fill("Not saved yet.");
  await expect(page.locator(".save-indicator")).toHaveText("Not saved");
  await openStorage(page);
  await expect(saved).toContainText("Not saved");
  await expect(saved).toContainText("no more room for Faden");
});

test.describe("in Safari", () => {
  test.use({ userAgent: SAFARI });
  const warning =
    "Safari may delete writing here after 7 days without a visit. Back up, then add Faden to the Home Screen or Dock and restore the backup there.";

  test("unprotected and not installed: one line says what helps", async ({
    page,
  }) => {
    await stubStorage(page, { persisted: false, persist: false });
    await start(page);
    await openStorage(page);
    const keeping = row(page, "Protected from cleanup");
    // Asked by itself at load: the browser said no, and the one line stays.
    await expect(
      keeping.getByRole("button", { name: "Try again" }),
    ).toBeVisible();
    await expect(keeping.locator("p")).toHaveText(warning);
    await keeping.getByRole("button", { name: "Try again" }).click();
    await expect(keeping.locator("p")).toHaveText(warning);
  });

  test("a Safari that can't be asked still gets the line", async ({ page }) => {
    await stubStorage(page, { noPersistence: true });
    await start(page);
    await openStorage(page);
    const keeping = row(page, "Protected from cleanup");
    await expect(keeping).toContainText("No");
    await expect(keeping.locator("p")).toHaveText(warning);
  });

  test("protected, or installed: no line", async ({ page }) => {
    await stubStorage(page, { persisted: true });
    await start(page);
    await openStorage(page);
    await expect(row(page, "Protected from cleanup")).toHaveCount(0);
    const installed = await page.context().newPage();
    await asInstalled(installed);
    await stubStorage(installed, { persisted: false, persist: false });
    await start(installed);
    await openStorage(installed);
    const keeping = row(installed, "Protected from cleanup");
    await expect(
      keeping.getByRole("button", { name: "Try again" }),
    ).toBeVisible();
    await expect(keeping.locator("p")).toHaveText(
      "The browser said no. Back up now and then.",
    );
  });
});

test("with no room for the move to records, the writing opens and saves as before, and moves once there is room", async ({
  page,
}) => {
  // The browser is full: no record can be added.
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: any, key?: IDBValidKey) {
      if (localStorage.getItem("test.full") && String(key).startsWith("faden."))
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      return put.call(this, value, key);
    } as typeof put;
  });
  await page.evaluate(() => localStorage.setItem("test.full", "1"));
  await start(page);
  await page.locator(".tiptap").fill("Saved as before.");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.reload();
  await expect(page.locator(".tiptap")).toHaveText("Saved as before.");
  const stored = new Map(await storedEntries(page));
  expect(stored.has("faden.format")).toBe(false);
  expect(stored.get("margin.workspace.v1").docs[0].markdown).toBe(
    "Saved as before.",
  );

  // Room again: the next load moves it.
  await page.evaluate(() => localStorage.removeItem("test.full"));
  await page.reload();
  await expect(page.locator(".tiptap")).toHaveText("Saved as before.");
  expect((await savedWorkspace(page)).docs[0].markdown).toBe(
    "Saved as before.",
  );
});

test("opening writes nothing; switching files and views writes only which file is open", async ({
  page,
}) => {
  await start(page);
  const doc = (id: string, title: string, markdown: string) => ({
    id,
    title,
    folder: "",
    markdown,
    updated: new Date().toISOString(),
    comments: [],
    proposals: [],
    translations: {},
    chat: [],
  });
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "two-files.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 1,
        docs: [
          doc("alpha", "Alpha", "# Alpha\n\n- one\n- two\n\nA *line* here."),
          doc("beta", "Beta", "Beta **text**.\n\n1. first\n2. second\n"),
        ],
        folders: [],
        sources: [],
        settings: {
          context: "",
          style: "",
          instructions: "",
          language: "",
          openToLibrary: false,
          fontSize: 20,
        },
        activeId: "alpha",
        chat: [],
      }),
    ),
  });
  const writing = page.getByRole("textbox", { name: "Document text" });
  await expect(writing).toContainText("A line here.");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  // From here on, every write and delete is counted, whatever its key.
  await page.addInitScript(() => {
    const store = IDBObjectStore.prototype;
    const { put, delete: remove } = store;
    const puts: string[] = ((window as any).puts = []);
    store.put = function (value: any, key?: IDBValidKey) {
      puts.push(String(key));
      return put.call(this, value, key);
    } as typeof put;
    store.delete = function (key: IDBValidKey | IDBKeyRange) {
      puts.push(`delete ${String(key)}`);
      return remove.call(this, key);
    } as typeof remove;
  });
  await page.reload();
  await expect(writing).toContainText("A line here.");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.waitForTimeout(1000); // On purpose: a save would have started.
  // Opening writes nothing at all.
  expect(await page.evaluate(() => (window as any).puts)).toEqual([]);
  await page.getByRole("button", { name: "Beta", exact: true }).click();
  await expect(writing).toContainText("Beta text.");
  await switchSource(page);
  const source = page.getByRole("textbox", { name: "Markdown source editor" });
  await expect(source).toContainText("Beta **text**.");
  await switchSource(page);
  await expect(writing).toContainText("Beta text.");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  await expect(writing).toContainText("A line here.");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.waitForTimeout(1000); // On purpose: a save would have started.
  // Switching to Beta and back writes which file is open, twice, and
  // nothing else: not the views, not what the editors work out, and not
  // the id that guards the workspace, which hasn't changed.
  expect(
    (await page.evaluate(() => (window as any).puts as string[])).map((k) =>
      k.replace(/^faden\.w\.[^.]+\.d\.[^.]+\./, ""),
    ),
  ).toEqual(["open", "open"]);
});

test("blank paragraphs typed in the visual editor are saved", async ({
  page,
}) => {
  await start(page);
  const writing = page.getByRole("textbox", { name: "Document text" });
  await writing.click();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(writing.locator("p")).toHaveCount(3);
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.reload();
  await expect(writing.locator("p")).toHaveCount(3);
});

test("what is typed before the editor has finished setting itself up is saved", async ({
  page,
}) => {
  // The page's timers wait: the editor is there, its own setup not done.
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.goto("/");
  const writing = page.getByRole("textbox", { name: "Document text" });
  await expect(writing).toBeVisible();
  await writing.click();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(writing.locator("p")).toHaveCount(3);
  await page.clock.resume();
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.reload();
  await expect(writing.locator("p")).toHaveCount(3);
});

test("if the storage from before records can't be loaded once, Try again loads it", async ({
  page,
}) => {
  // The move to records can't be made (no room), and the code that reads
  // the writing as it was stored fails to load, once.
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: any, key?: IDBValidKey) {
      if (String(key).startsWith("faden."))
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      return put.call(this, value, key);
    } as typeof put;
  });
  let failed = 0;
  await page.route(/storage\/before/, (route) =>
    failed++ ? route.continue() : route.abort(),
  );
  await page.goto("/");
  // The next read loads it again: the app's own second read (development
  // builds read twice), or Try again on the recovery screen.
  const writing = page.getByRole("textbox", { name: "Document text" });
  const recovery = page.locator("main.recovery");
  await expect(async () => {
    if (await recovery.isVisible())
      await recovery
        .getByRole("button", { name: "Try again" })
        .click({ timeout: 1000 })
        .catch(() => {});
    await expect(writing).toBeVisible({ timeout: 1000 });
  }).toPass();
  expect(failed).toBeGreaterThan(1);
});

// The check at the start reads each file's text as the visual editor keeps
// it: refused for one file, none would open.
test("a Markdown file with very deeply nested quotes keeps no writing from opening", async ({
  page,
}) => {
  const writing = page.getByRole("textbox", { name: "Document text" });
  const saved = () =>
    expect(page.locator(".save-indicator")).toHaveText("Saved");
  await start(page);
  await writing.click();
  await page.keyboard.type("An ordinary line.");
  await expect(writing).toHaveText("An ordinary line.");
  await saved();
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "Deep.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(`Start.\n\n${"> ".repeat(110)}Far down.\n`),
    });
  const quotes = writing.locator("blockquote");
  await expect(quotes).toHaveCount(110);
  await saved();
  // As it was opened, and once the editor's own form of it is stored.
  await page.reload();
  await expect(quotes).toHaveCount(110);
  await writing.getByText("Start.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" More.");
  await expect(writing).toContainText("Start. More.");
  await saved();
  await page.reload();
  await expect(quotes).toHaveCount(110);
  await expect(writing).toContainText("Start. More.");
  await expect(writing).toContainText("Far down.");
  await page.getByRole("button", { name: "Untitled", exact: true }).click();
  await expect(writing).toHaveText("An ordinary line.");
});
