import { readFileSync } from "node:fs";
import {
  account,
  dialog,
  invited,
  lastCode,
  notNow,
  open,
  reach,
  signIn,
  signInLater,
  type Site,
} from "./accounts";
import { FLAGS_KEY } from "../../src/flags";
import { test, expect, type Browser, type Page } from "./test";

// The account's first recovery key, with the server's own code answering.
test.use({ flags: "accounts" });

const press = (page: Page, window: string, button: string) =>
  dialog(page, window)
    .getByRole("button", { name: button, exact: true })
    .click();
/** The groups of the key as it stands there; `make`: from "Why" on. */
async function showKey(page: Page, make = true) {
  if (make) await press(page, "Locked before it leaves", "Show my key");
  const key = dialog(page, "Your recovery key").getByRole("group", {
    name: "Recovery key",
  });
  await expect(key).toHaveText(/^([0-9A-Z]{4} ?){7}$/);
  // Not `allTextContents` of its parts: that crashes Playwright's Firefox.
  return (await key.textContent())!.trim().split(" ");
}
async function typeLast(page: Page, group: string) {
  await dialog(page, "Type the last group")
    .getByLabel("Last group")
    .fill(group);
  await page.keyboard.press("Enter");
}
/** What the app's own code does, as another device or a later screen would. */
const run = (page: Page, what: "new" | "open", code = "") =>
  page.evaluate(
    async ([what, code]) => {
      const path = "/src/platform/account/keys.ts";
      const keys = await import(/* @vite-ignore */ path);
      if (what === "open") return keys.openWithRecoveryKey(code);
      return (await keys.newRecoveryKey()).save();
    },
    [what, code],
  );
/** Another device of ADA's, signed in, with nothing made there. */
async function another(browser: Browser, w: Site) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
  });
  const page = await context.newPage();
  await page.addInitScript(
    ([key]) => localStorage.setItem(key, "accounts"),
    [FLAGS_KEY],
  );
  await reach(page, w);
  await signIn(page, w);
  return page;
}
const READY = { is: "ok", keys: "ready", notice: null };

test("the first recovery key, with the keyboard: seen, saved, its last group typed", async ({
  page,
  browser,
}) => {
  const { w } = await invited(page);
  await signIn(page, w);
  const why = dialog(page, "Locked before it leaves");
  await expect(why).toContainText("Is your writing on another device?");
  await expect(why.getByRole("button", { name: "Show my key" })).toBeFocused();
  await page.keyboard.press("Enter");
  const groups = await showKey(page, false);
  const code = groups.join("-");
  await expect(
    dialog(page, "Your recovery key").getByRole("button", {
      name: "I’ve saved it",
    }),
  ).toBeFocused();
  await page.keyboard.press("Enter");

  const type = dialog(page, "Type the last group");
  const field = type.getByLabel("Last group");
  await expect(field).toBeFocused();
  await expect(type).not.toContainText(groups[6]);
  await page.keyboard.type(groups[0]);
  await page.keyboard.press("Enter");
  await expect(type.getByRole("alert")).toHaveText(
    "That isn’t the last group. Look at the copy you saved.",
  );
  await press(page, "Type the last group", "Show the key again");
  expect(await showKey(page, false)).toEqual(groups);
  await press(page, "Your recovery key", "I’ve saved it");
  await expect(field).toHaveValue("");
  await expect(type.getByRole("alert")).toHaveCount(0);
  await typeLast(page, ` ${groups[6].toLowerCase()} `);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(account(page)).toHaveText("Aada");
  await expect(account(page)).toBeFocused();
  // Nothing to tell, also not after a reload.
  await page.reload();
  await expect(account(page)).toHaveText("Aada");
  await account(page).click();
  await expect(page.getByRole("menu")).toContainText("ada@example.org");
  await expect(page.getByRole("menuitem")).toHaveText([
    "Devices",
    "Account settings",
    "Sign out",
  ]);

  // On another device it opens the account's keys.
  const other = await another(browser, w);
  await expect(account(other)).toHaveText("AadaNot added yet");
  expect(await run(other, "open", code)).toEqual(READY);
  await expect(account(other)).toHaveText("Aada");
  await other.context().close();
});

test("leaving on the way: nothing is kept or sent, and the next key is another", async ({
  page,
}) => {
  const { w, asked } = await invited(page);
  await signInLater(page, w);
  await expect(account(page)).toBeFocused();
  await account(page).press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu).toContainText(
    "Nothing is sent before you have a recovery key.",
  );
  await menu.getByRole("menuitem", { name: "Make my recovery key" }).click();
  const first = await showKey(page);
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/"))
      requests.push(`${request.method()} ${request.postData()}`);
  });
  const stop = dialog(page, "Stop here?");
  await press(page, "Your recovery key", "Not now");
  await expect(stop).toContainText("Next time you get a new one.");
  await stop.getByRole("button", { name: "Go on" }).click();
  expect(await showKey(page, false)).toEqual(first);
  await press(page, "Your recovery key", "I’ve saved it");
  await page.keyboard.press("Escape");
  await expect(stop).toBeVisible();
  await stop.getByRole("button", { name: "Go on" }).click();
  await expect(dialog(page, "Type the last group")).toBeVisible();
  await page.keyboard.press("Escape");
  await stop.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(account(page)).toHaveText("AadaNot set up yet");
  expect(requests).toEqual([]);
  expect(asked.filter((path) => path.endsWith("/keys"))).toEqual([]);

  await account(page).click();
  await menu.getByRole("menuitem", { name: "Make my recovery key" }).click();
  expect(await showKey(page)).not.toEqual(first);
});

test("the server doesn't answer: the key is kept, and once it works that is told, also after a reload", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signIn(page, w);
  await press(page, "Locked before it leaves", "Show my key");
  const groups = await showKey(page, false);
  await press(page, "Your recovery key", "I’ve saved it");
  const all = "**/api/account/keys";
  await page.route(all, (route) => route.abort());
  await typeLast(page, groups[6]);
  const wait = dialog(page, "Saved here, not confirmed yet");
  await expect(wait).toContainText("Keep the key you saved.");
  await press(page, "Saved here, not confirmed yet", "OK");
  await expect(account(page)).toHaveText("Aada");
  await account(page).click();
  await expect(page.getByRole("menu")).toContainText(
    "Waiting for our serverKeep the recovery key you saved.",
  );
  // The start asks, in vain, and a minute passes before it does again.
  const vain = page.waitForEvent("requestfailed");
  await page.reload();
  await expect(account(page)).toHaveText("Aada");
  await vain;

  await page.unroute(all);
  await page.locator(".tiptap").click();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  // Not while the writer types.
  const works = dialog(page, "Your recovery key works");
  for (let i = 0; i < 10; i++) {
    await page.keyboard.type("a ");
    await page.waitForTimeout(250);
  }
  await expect(works).toHaveCount(0);
  await expect(works).toBeVisible({ timeout: 10_000 });
  // A key pressed as it opens answers nothing.
  await page.keyboard.press("Enter");
  await expect(works).toBeVisible();
  await press(page, "Your recovery key works", "OK");
  await expect(works).toHaveCount(0);
  await page.reload();
  await expect(account(page)).toHaveText("Aada");
});

test("a key that waits is sent again by itself, a minute later", async ({
  page,
}) => {
  const { w, asked } = await invited(page);
  await page.clock.install();
  await signIn(page, w);
  await press(page, "Locked before it leaves", "Show my key");
  const groups = await showKey(page, false);
  await press(page, "Your recovery key", "I’ve saved it");
  const all = "**/api/account/keys";
  await page.route(all, (route) => route.abort());
  await typeLast(page, groups[6]);
  await press(page, "Saved here, not confirmed yet", "OK");
  await page.unroute(all);
  asked.length = 0;
  await page.clock.fastForward(61_000);
  await expect.poll(() => asked).toContain("/api/account/keys");
  await expect(dialog(page, "Your recovery key works")).toBeVisible({
    timeout: 10_000,
  });
});

/** Two tabs of somebody who has no keys yet. */
async function twoTabs(page: Page) {
  const { w } = await invited(page);
  await signInLater(page, w);
  const other = await page.context().newPage();
  await other.addInitScript(
    ([key]) => localStorage.setItem(key, "accounts"),
    [FLAGS_KEY],
  );
  await reach(other, w);
  await open(other);
  await expect(account(other)).toHaveText("AadaNot set up yet");
  for (const tab of [page, other]) {
    await account(tab).click();
    await tab.getByRole("menuitem", { name: "Make my recovery key" }).click();
  }
  return { w, other };
}

test("two tabs: once one has made the key, the other makes none", async ({
  page,
}) => {
  const { other } = await twoTabs(page);
  const code = (await showKey(page)).join("-");
  await press(page, "Your recovery key", "I’ve saved it");
  await typeLast(page, code.slice(-4));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(account(other)).toHaveText("Aada");
  await press(other, "Locked before it leaves", "Show my key");
  await expect(other.getByRole("dialog")).toHaveCount(0);
  await expect(account(other)).toBeFocused();
  // Still the key that opens the account.
  expect(await run(page, "open", code)).toEqual(READY);
});

test("two tabs with a key each: the second is told that its own doesn't work", async ({
  page,
}) => {
  const { other } = await twoTabs(page);
  const code = (await showKey(page)).join("-");
  const [, , , , , , last] = await showKey(other);
  await press(page, "Your recovery key", "I’ve saved it");
  await typeLast(page, code.slice(-4));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await press(other, "Your recovery key", "I’ve saved it");
  await typeLast(other, last);
  await expect(dialog(other, "This key doesn’t work")).toContainText(
    "Something changed in another window while you were here. Don’t keep this key. If you saved one there, keep that one.",
  );
  await press(other, "This key doesn’t work", "OK");
  await expect(other.getByRole("dialog")).toHaveCount(0);
  await expect(account(other)).toHaveText("Aada");
  expect(await run(other, "open", code)).toEqual(READY);
});

test("somebody else signs in in another tab: the key shown here goes to nobody", async ({
  page,
}) => {
  const { w, other } = await twoTabs(page);
  await w.invite("eve@example.org");
  const last = (await showKey(page))[6];
  await press(other, "Locked before it leaves", "Not now");
  await account(other).click();
  await other.getByRole("menuitem", { name: "Sign out" }).click();
  await press(other, "Sign out this device?", "Sign out");
  await expect(account(other)).toHaveText("Join waitlist");
  await signIn(other, w, "eve@example.org");
  await notNow(other);
  await press(page, "Your recovery key", "I’ve saved it");
  await typeLast(page, last);
  await expect(dialog(page, "This key doesn’t work")).toBeVisible();
  await press(page, "This key doesn’t work", "OK");
  await expect(account(page)).toHaveText("EeveNot set up yet");
});

test("already set up, read at once: it isn't told again", async ({
  page,
  browser,
}) => {
  const { w } = await invited(page);
  await signIn(page, w);
  await press(page, "Locked before it leaves", "Show my key");
  const groups = await showKey(page, false);
  const other = await another(browser, w);
  await notNow(other);
  expect(await run(other, "new")).toEqual(READY);
  await other.context().close();
  await press(page, "Your recovery key", "I’ve saved it");
  await typeLast(page, groups[6]);
  const notice = () =>
    page.evaluate(async () => {
      const path = "/src/platform/account/who.ts";
      const { whoIsHere } = await import(/* @vite-ignore */ path);
      return (await whoIsHere()).who.notice;
    });
  await expect(dialog(page, "Already set up")).toBeVisible();
  expect(await notice()).toBe("refused");
  await press(page, "Already set up", "OK");
  await expect.poll(notice).toBe(null);
});

test("another device was first: the key saved here isn't valid, and that is told until it was read", async ({
  page,
  browser,
}) => {
  const { w } = await invited(page);
  await signIn(page, w);
  await press(page, "Locked before it leaves", "Show my key");
  const groups = await showKey(page, false);
  const other = await another(browser, w);
  await notNow(other);
  expect(await run(other, "new")).toEqual(READY);
  await other.context().close();
  await press(page, "Your recovery key", "I’ve saved it");
  await typeLast(page, groups[6]);
  const already = dialog(page, "Already set up");
  await expect(already).toContainText(
    "The key you saved on this device isn’t valid.",
  );
  // Closed without having been read: told again.
  await page.reload();
  await expect(already).toBeVisible({ timeout: 10_000 });
  await press(page, "Already set up", "OK");
  await expect(already).toHaveCount(0);
  await expect(account(page)).toHaveText("AadaNot added yet");
  await page.reload();
  await expect(account(page)).toHaveText("AadaNot added yet");
  await page.waitForTimeout(1500);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("another device was first, and another tab has told it: the key saved here isn't said to work", async ({
  page,
  browser,
}) => {
  const { w } = await invited(page);
  // Later this tab hears nothing of the others for a while, as if it slept.
  await page.addInitScript(() => {
    const own = Object.getOwnPropertyDescriptor(
      BroadcastChannel.prototype,
      "onmessage",
    )!;
    Object.defineProperty(BroadcastChannel.prototype, "onmessage", {
      set(hear: (event: MessageEvent) => void) {
        own.set!.call(this, (event: MessageEvent) => {
          const { missed } = window as { missed?: (() => void)[] };
          if (missed) missed.push(() => hear(event));
          else hear(event);
        });
      },
    });
  });
  await signIn(page, w);
  await press(page, "Locked before it leaves", "Show my key");
  const last = (await showKey(page, false))[6];
  await press(page, "Your recovery key", "I’ve saved it");
  await page.route("**/api/account/keys", (route) => route.abort());
  await typeLast(page, last);
  await press(page, "Saved here, not confirmed yet", "OK");
  const other = await another(browser, w);
  await notNow(other);
  expect(await run(other, "new")).toEqual(READY);
  await other.context().close();

  await page.evaluate(() => ((window as { missed?: unknown }).missed = []));
  const tab = await page.context().newPage();
  await tab.addInitScript(
    ([key]) => localStorage.setItem(key, "accounts"),
    [FLAGS_KEY],
  );
  await reach(tab, w);
  await open(tab);
  await press(tab, "Already set up", "OK");
  await expect(tab.getByRole("dialog")).toHaveCount(0);
  await expect(account(tab)).toHaveText("AadaNot added yet");
  await page.evaluate(() => {
    const its = window as { missed?: (() => void)[] };
    const { missed } = its;
    delete its.missed;
    missed!.forEach((hear) => hear());
  });
  await expect(account(page)).toHaveText("AadaNot added yet");
  // Longer than a window waits that opens by itself.
  await page.waitForTimeout(5000);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

for (const where of ["here", "in another tab"])
  test(`signing out and in ${where} while an old answer is on its way: the new sign-in is asked for too`, async ({
    page,
  }) => {
    const { w } = await invited(page);
    await w.invite("eve@example.org");
    await signInLater(page, w);
    await expect(account(page)).toHaveText("AadaNot set up yet");
    let answer = () => {};
    const slow = new Promise<void>((done) => (answer = done));
    let asked = 0;
    await page.route("**/api/account", async (route) => {
      if (route.request().method() !== "GET" || asked++)
        return route.fallback();
      await slow;
      await route.fulfill({ status: 503, body: "" });
    });
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => asked).toBe(1);
    const tab = where === "here" ? page : await page.context().newPage();
    if (tab !== page) {
      await tab.addInitScript(
        ([key]) => localStorage.setItem(key, "accounts"),
        [FLAGS_KEY],
      );
      await reach(tab, w);
      await open(tab);
    }
    await account(tab).click();
    await tab.getByRole("menuitem", { name: "Sign out" }).click();
    await press(tab, "Sign out this device?", "Sign out");
    await expect(account(tab)).toHaveText("Join waitlist");
    await tab.evaluate(() => (location.hash = "#sign-in=eve@example.org"));
    await press(tab, "Sign in", "Send code");
    const code = dialog(tab, "Check your email");
    await expect(code).toBeVisible();
    await code.getByLabel("Code").fill((await lastCode(w))!);
    await press(tab, "Check your email", "Sign in");
    await expect(account(page)).toHaveText(/^Eeve/);
    expect(asked).toBe(1);
    answer();
    await expect(account(page)).toHaveText("EeveNot set up yet");
  });

test("keys that don't fit together: that stays on the button when the server can't be asked", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await run(page, "new");
  await expect(account(page)).toHaveText("Aada");
  const again = () =>
    page.evaluate(() => window.dispatchEvent(new Event("online")));
  // The recovery key of another set of keys, or a changed byte.
  await w.db
    .prepare(
      "UPDATE account SET recovery = '01000000ff' || substr(recovery, 11, 183) || CASE substr(recovery, 194) WHEN '0' THEN '1' ELSE '0' END",
    )
    .run();
  await again();
  await expect(account(page)).toHaveText("AadaStopped");
  let asked = 0;
  await page.route("**/api/account", (route) => {
    asked++;
    return route.abort();
  });
  await again();
  await expect.poll(() => asked).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  await expect(account(page)).toHaveText("AadaStopped");

  // It is said of those keys only: not of another account's, though how they
  // stand isn't known yet.
  await page.unroute("**/api/account");
  await account(page).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await press(page, "Sign out this device?", "Sign out");
  await expect(account(page)).toHaveText("Join waitlist");
  await page.route("**/api/account", (route) => route.abort());
  await w.invite("eve@example.org");
  await page.evaluate(() => (location.hash = "#sign-in=eve@example.org"));
  await press(page, "Sign in", "Send code");
  const code = dialog(page, "Check your email");
  await expect(code).toBeVisible();
  await code.getByLabel("Code").fill((await lastCode(w))!);
  await press(page, "Check your email", "Sign in");
  await expect(code).toHaveCount(0);
  await expect(account(page)).toHaveText("Eeve");
});

test("no connection, and a browser that can't keep the key, are told", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signIn(page, w);
  const all = "**/api/account";
  await page.route(all, (route) => route.abort());
  await press(page, "Locked before it leaves", "Show my key");
  await expect(
    dialog(page, "Locked before it leaves").getByRole("alert"),
  ).toHaveText("We can’t reach our server. Try again when you’re online.");
  await page.unroute(all);
  await press(page, "Locked before it leaves", "Show my key");
  const groups = await showKey(page, false);
  await press(page, "Your recovery key", "I’ve saved it");
  await page.evaluate(() => {
    const own = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = () => {
      IDBObjectStore.prototype.put = own;
      throw new DOMException("Full.", "QuotaExceededError");
    };
  });
  await typeLast(page, groups[6]);
  await expect(
    dialog(page, "Type the last group").getByRole("alert"),
  ).toHaveText(
    "This browser can’t keep your key, so nothing was sent. It may be a private window.",
  );
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(account(page)).toHaveText("Aada");
});

test("the key is downloaded, printed and copied, and stands nowhere else", async ({
  page,
  browserName,
}) => {
  const { w } = await invited(page);
  await page.addInitScript(() => {
    const seen = window as unknown as { printed: string[]; copied: string[] };
    seen.printed = [];
    seen.copied = [];
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => void seen.copied.push(text) },
    });
    // Each frame has a window of its own.
    new MutationObserver((changes) => {
      for (const { addedNodes } of changes)
        for (const node of addedNodes)
          if (node instanceof HTMLIFrameElement)
            node.addEventListener(
              "load",
              () => {
                node.contentWindow!.print = () =>
                  void seen.printed.push(node.contentDocument!.body.innerText);
              },
              { capture: true },
            );
    }).observe(document, { childList: true, subtree: true });
  });
  await signIn(page, w);
  await press(page, "Locked before it leaves", "Show my key");
  const groups = await showKey(page, false);
  const code = groups.join("-");
  const key = dialog(page, "Your recovery key");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    key.getByRole("button", { name: "Download" }).click(),
  ]);
  // WebKit writes its own name for the spaces here.
  expect(file.suggestedFilename()).toMatch(
    /^Faden[ _]recovery[ _]key[ _]1,[ _]\d\d\.\d\d\.txt$/,
  );
  const text = readFileSync(await file.path(), "utf8");
  expect(text).toContain(`Faden recovery key\n\n${code}\n\nNumber 1\n`);
  expect(text).not.toContain("ada");
  await key.getByRole("button", { name: "Copy" }).click();
  await expect(key.getByRole("button", { name: "Copied" })).toBeVisible();
  await expect(key.getByRole("button", { name: "Copy" })).toBeVisible();
  const seen = (what: "printed" | "copied") =>
    page.evaluate(
      (what) => (window as unknown as Record<string, string[]>)[what],
      what,
    );
  expect(await seen("copied")).toEqual([code]);
  await key.getByRole("button", { name: "Print" }).click();
  await expect.poll(async () => (await seen("printed")).length).toBe(1);
  const [printed] = await seen("printed");
  expect(printed.replace(/\s/g, "")).toContain(groups.join(""));
  for (const part of ["Number 1", "Use your recovery key"])
    expect(printed, browserName).toContain(part);
  const kept = await page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href]),
  );
  expect(kept).not.toContain(groups[1]);
  // The page that was printed goes with the window.
  await press(page, "Your recovery key", "Not now");
  await press(page, "Stop here?", "Stop");
  await expect(page.locator("iframe")).toHaveCount(0);
});
