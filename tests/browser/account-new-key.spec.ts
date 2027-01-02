import {
  account,
  another,
  dialog,
  invited,
  keysCall,
  open,
  press,
  pressRead,
  reach,
  showKey,
  signInLater,
  sleeper,
  tooSoon,
  typeLast,
  notice,
  readIt,
} from "./accounts";
import { FLAGS_KEY } from "../../src/flags";
import { test, expect, type Browser, type Page } from "./test";

// A new recovery key in place of the one before, from Settings, with the
// server's own code answering.
test.use({ flags: "accounts" });
test.setTimeout(60_000);

const NEW = "Your new recovery key";
const row = (page: Page) =>
  page.getByRole("tabpanel", { name: "Account" }).filter({ visible: true });
const again = (page: Page) =>
  row(page).getByRole("button", { name: "Make a new one" });
async function settings(page: Page) {
  await account(page).click();
  await page.getByRole("menuitem", { name: "Account", exact: true }).click();
}
/** Signed in with a first recovery key. Gives its code. */
async function start(page: Page) {
  const { w } = await invited(page);
  await signInLater(page, w);
  const code: string = await keysCall(page, "make");
  await expect(account(page)).toHaveText("Aada");
  return { w, code };
}
/** Makes a new one on the screen, up to its last step. */
async function make(page: Page) {
  await settings(page);
  return makeHere(page);
}
async function makeHere(page: Page) {
  await again(page).click();
  const groups = await showKey(page, false, NEW);
  await press(page, NEW, "I’ve saved it");
  await typeLast(page, groups[6]);
  return groups.join("-");
}
async function other(
  browser: Browser,
  w: Parameters<typeof another>[1],
  code: string,
) {
  const page = await another(browser, w);
  await press(page, "Add this device", "Close dialog");
  await keysCall(page, "open", code);
  await expect(account(page)).toHaveText("Aada");
  return page;
}

test("a new recovery key, with the keyboard: the old one works until the new one does", async ({
  page,
}) => {
  const { code } = await start(page);
  await settings(page);
  await expect(row(page)).toContainText(
    "Recovery keyKey number 1Make a new one",
  );
  await again(page).press("Enter");
  const window = dialog(page, NEW);
  await expect(window).toContainText(
    "Keep your old key until Faden says that the new one works.",
  );
  const first = await showKey(page, false, NEW);
  await expect(window).toContainText("Key number 2");
  await expect(
    window.getByRole("button", { name: "I’ve saved it" }),
  ).toBeFocused();
  // Leaving changes nothing.
  await page.keyboard.press("Escape");
  await expect(dialog(page, "Stop here?")).toContainText(
    "Your old recovery key stays as it is. Keep it.",
  );
  await press(page, "Stop here?", "Stop");
  await expect(again(page)).toBeFocused();
  expect(await keysCall(page, "open", code)).toMatchObject({ keys: "ready" });

  await page.keyboard.press("Enter");
  const groups = await showKey(page, false, NEW);
  expect(groups).not.toEqual(first);
  await page.keyboard.press("Enter");
  await typeLast(page, groups[6]);
  await expect(dialog(page, "Your new recovery key works")).toContainText(
    "It is key number 2. Key number 1 no longer works in Faden. Destroy it.",
  );
  await readIt(page);
  await page.keyboard.press("Enter");
  await expect(row(page)).toContainText("Key number 2");
  await expect(again(page)).toBeFocused();
  expect(await keysCall(page, "open", code)).toEqual({ is: "cannot-open" });
  expect(await keysCall(page, "open", groups.join("-"))).toMatchObject({
    keys: "ready",
  });
});

test("the server can't be reached: before the key, that is said; after it, both are kept until the new one works", async ({
  page,
}) => {
  await start(page);
  await settings(page);
  await page.route("**/api/account", (route) => route.abort());
  await again(page).click();
  await expect(dialog(page, NEW).getByRole("alert")).toHaveText(
    "We can’t reach our server. Try again when you’re online.",
  );
  await page.unroute("**/api/account");
  await press(page, NEW, "Try again");
  const groups = await showKey(page, false, NEW);
  await press(page, NEW, "I’ve saved it");
  await page.route("**/api/account/keys", (route) => route.abort());
  await typeLast(page, groups[6]);
  const wait = "Saved here, not confirmed yet";
  await expect(dialog(page, wait)).toContainText(
    "Keep both keys, the new one and the one before,",
  );
  await press(page, wait, "OK");
  await expect(row(page)).toContainText("Key number 1");
  // No other one until then.
  await again(page).click();
  await expect(dialog(page, wait)).toBeVisible();
  await press(page, wait, "OK");
  await page.unroute("**/api/account/keys");
  await page.reload();
  await expect(dialog(page, "Your new recovery key works")).toBeVisible({
    timeout: 10_000,
  });
  await pressRead(page, "Your new recovery key works", "OK");
  await settings(page);
  await expect(row(page)).toContainText("Key number 2");
});

test("another device made a newer one: that is told there, and to who saved one meanwhile", async ({
  page,
  browser,
}) => {
  const { w, code } = await start(page);
  const phone = await other(browser, w, code);
  await settings(page);
  await again(page).click();
  const groups = await showKey(page, false, NEW);
  await press(page, NEW, "I’ve saved it");
  await make(phone);
  await pressRead(phone, "Your new recovery key works", "OK");
  await typeLast(page, groups[6]);
  const newer = dialog(page, "There is a newer key");
  await expect(newer).toContainText(
    "The key you saved on this device isn’t valid. Destroy it.",
  );
  await pressRead(page, "There is a newer key", "OK");
  await expect(row(page)).toContainText("Key number 2");
  await page.reload();
  await expect(account(page)).toHaveText("Aada");
  await page.waitForTimeout(4000);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // The next one is told on the other device by itself.
  await make(page);
  await pressRead(page, "Your new recovery key works", "OK");
  await phone.reload();
  await expect(dialog(phone, "There is a newer key")).toBeVisible({
    timeout: 10_000,
  });
  await pressRead(phone, "There is a newer key", "OK");
  await expect.poll(() => notice(phone)).toBe(null);
  await phone.reload();
  await expect(account(phone)).toHaveText("Aada");
  await phone.waitForTimeout(4000);
  await expect(phone.getByRole("dialog")).toHaveCount(0);
  await phone.context().close();
});

test("another device was first, and another tab has told it: the new key isn't said to work", async ({
  page,
  browser,
}) => {
  const sleeping = await sleeper(page);
  const { w, code } = await start(page);
  await page.route("**/api/account/keys", (route) => route.abort());
  await make(page);
  await press(page, "Saved here, not confirmed yet", "OK");
  await page.keyboard.press("Escape");
  const phone = await other(browser, w, code);
  await keysCall(phone, "make");
  await phone.context().close();
  await sleeping.sleep();
  const tab = await page.context().newPage();
  await tab.addInitScript(
    ([key]) => localStorage.setItem(key, "accounts"),
    [FLAGS_KEY],
  );
  await reach(tab, w);
  await open(tab);
  await pressRead(tab, "There is a newer key", "OK");
  await expect(tab.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => notice(tab)).toBe(null);
  await sleeping.wake();
  // Longer than a window waits that opens by itself.
  await page.waitForTimeout(5000);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

// ---- What is said is about the key that counts, or it isn't said ----

const WAIT = "Saved here, not confirmed yet";
const WORKS = "Your new recovery key works";
const NEWER = "There is a newer key";
const cut = (page: Page) =>
  page.route("**/api/account/keys", (route) => route.abort());
const mend = (page: Page) => page.unroute("**/api/account/keys");
const online = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("online")));
const closeSettings = async (page: Page) => {
  await page.keyboard.press("Escape");
  await expect(row(page)).toHaveCount(0);
};
/** For longer than a window waits that opens by itself. */
async function saysNothing(page: Page) {
  await page.waitForTimeout(5000);
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("a newer key is told before another is shown, and never once that one waits", async ({
  page,
  browser,
}) => {
  const { w, code } = await start(page);
  const phone = await other(browser, w, code);
  await settings(page);
  await keysCall(phone, "make");
  const pressed = await tooSoon(page, NEWER);
  await again(page).click();
  await pressed();
  await expect(dialog(page, NEWER)).toBeVisible();
  await pressRead(page, NEWER, "OK");
  const groups = await showKey(page, false, NEW);
  await press(page, NEW, "I’ve saved it");
  await cut(page);
  await typeLast(page, groups[6]);
  await press(page, WAIT, "OK");
  await closeSettings(page);
  await saysNothing(page);
  await mend(page);
  await online(page);
  await expect(dialog(page, WORKS)).toContainText(
    "It is key number 3. Key number 2 no longer works in Faden. Destroy it.",
    { timeout: 10_000 },
  );
  await pressRead(page, WORKS, "OK");
  await saysNothing(page);
  await phone.context().close();
});

test("another tab makes the next key: nothing is said any more of the one before", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const { w, code } = await start(page);
  const phone = await other(browser, w, code);
  // Their Settings are open already: over those, nothing opens by itself.
  const tabs = [];
  for (let i = 0; i < 2; i++) {
    const tab = await page.context().newPage();
    await reach(tab, w);
    await open(tab);
    await settings(tab);
    tabs.push(tab);
  }
  await page.bringToFront();
  await settings(page);
  await again(page).click();
  const groups = await showKey(page, false, NEW);
  await press(page, NEW, "I’ve saved it");
  await keysCall(phone, "make");
  await typeLast(page, groups[6]);
  const newer = "There is a newer key";
  await expect(dialog(page, newer)).toBeVisible();
  // It isn't taken away by itself.
  await page.waitForTimeout(1500);
  await expect(dialog(page, newer)).toBeVisible();

  // One tells it before its own key, and one makes the next.
  for (const tab of tabs) {
    await tab.bringToFront();
    await again(tab).click();
    await expect(dialog(tab, newer)).toBeVisible();
  }
  await pressRead(tabs[1], newer, "OK");
  const last = (await showKey(tabs[1], false, NEW))[6];
  await press(tabs[1], NEW, "I’ve saved it");
  await typeLast(tabs[1], last);
  const works = dialog(tabs[1], "Your new recovery key works");
  await expect(works).toContainText("It is key number 3.");
  await expect(dialog(page, newer)).toHaveCount(0);
  await expect(dialog(tabs[0], newer)).toHaveCount(0);
  await expect(dialog(tabs[0], NEW)).toHaveCount(0);
  // That one works, until there is another.
  await page.waitForTimeout(1500);
  await expect(works).toBeVisible();
  await keysCall(page, "make");
  await expect(works).toHaveCount(0);
  await phone.context().close();
});

test("a key that was overtaken isn't said to work: after the next was shown, or while it waits", async ({
  page,
}) => {
  await start(page);
  await cut(page);
  await make(page);
  await press(page, WAIT, "OK");
  await mend(page);
  // Number 2 is confirmed as this window opens.
  await again(page).click();
  await showKey(page, false, NEW);
  await press(page, NEW, "Not now");
  await press(page, "Stop here?", "Stop");
  await expect(row(page)).toContainText("Key number 2");
  await closeSettings(page);
  await saysNothing(page);

  await cut(page);
  await make(page);
  await press(page, WAIT, "OK");
  await mend(page);
  await online(page);
  await expect(row(page)).toContainText("Key number 3");
  await cut(page);
  await makeHere(page);
  await press(page, WAIT, "OK");
  await closeSettings(page);
  await saysNothing(page);
});

test("confirmed, then replaced from another device before it was said: only the newer one is told", async ({
  page,
  browser,
}) => {
  const { w, code } = await start(page);
  const phone = await other(browser, w, code);
  await cut(page);
  await make(page);
  await press(page, WAIT, "OK");
  await mend(page);
  await online(page);
  await expect(row(page)).toContainText("Key number 2");
  await keysCall(phone, "make");
  await phone.context().close();
  // Its number is asked for as the section opens.
  await closeSettings(page);
  await settings(page);
  await expect(row(page)).toContainText("Key number 3");
  await closeSettings(page);
  await expect(dialog(page, NEWER)).toBeVisible({ timeout: 10_000 });
  await pressRead(page, NEWER, "OK");
  await saysNothing(page);
});

test("a slow server: that it works is said once", async ({ page }) => {
  await start(page);
  let go = () => {};
  const held = new Promise<void>((done) => (go = done));
  await page.route("**/api/account/keys", async (route) => {
    await held;
    await route.fallback();
  });
  await make(page);
  await expect(dialog(page, WAIT)).toBeVisible({ timeout: 15_000 });
  go();
  await pressRead(page, WORKS, "OK");
  await closeSettings(page);
  await saysNothing(page);
});

test("signed out in another tab while the key is shown: it is said not to work", async ({
  page,
}) => {
  await start(page);
  await settings(page);
  await again(page).click();
  const groups = await showKey(page, false, NEW);
  await press(page, NEW, "I’ve saved it");
  await page.evaluate(async () => {
    const path = "/src/platform/account/account.ts";
    await (await import(/* @vite-ignore */ path)).signOut();
  });
  await typeLast(page, groups[6]);
  await expect(dialog(page, "This key doesn’t work")).toContainText(
    "Don’t keep this key.",
  );
});

test("keys that don't fit together: no new one is made", async ({ page }) => {
  const { w } = await start(page);
  await settings(page);
  await w.db
    .prepare(
      "UPDATE account SET recovery = substr(recovery, 1, 193) || CASE substr(recovery, 194) WHEN '0' THEN '1' ELSE '0' END",
    )
    .run();
  await again(page).click();
  await expect(dialog(page, "The keys don’t fit together")).toBeVisible();
});
