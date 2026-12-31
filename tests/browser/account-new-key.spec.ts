import {
  account,
  another,
  dialog,
  invited,
  keysCall,
  open,
  press,
  reach,
  showKey,
  signInLater,
  sleeper,
  typeLast,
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
  await page.getByRole("menuitem", { name: "Account settings" }).click();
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
  await expect(row(page)).toContainText("Recovery keyNumber 1Make a new one");
  await again(page).press("Enter");
  const window = dialog(page, NEW);
  await expect(window).toContainText(
    "Keep your old key until Faden says that the new one works.",
  );
  const first = await showKey(page, false, NEW);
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
    "The one before no longer works in Faden. Destroy it.",
  );
  await page.keyboard.press("Enter");
  await expect(row(page)).toContainText("Number 2");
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
  await expect(row(page)).toContainText("Number 1");
  // No other one until then.
  await again(page).click();
  await expect(dialog(page, wait)).toBeVisible();
  await press(page, wait, "OK");
  await page.unroute("**/api/account/keys");
  await page.reload();
  await expect(dialog(page, "Your new recovery key works")).toBeVisible({
    timeout: 10_000,
  });
  await press(page, "Your new recovery key works", "OK");
  await settings(page);
  await expect(row(page)).toContainText("Number 2");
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
  await press(phone, "Your new recovery key works", "OK");
  await typeLast(page, groups[6]);
  const newer = dialog(page, "There is a newer key");
  await expect(newer).toContainText(
    "The key you saved on this device isn’t valid. Destroy it.",
  );
  await press(page, "There is a newer key", "OK");
  await expect(row(page)).toContainText("Number 2");
  await page.reload();
  await expect(account(page)).toHaveText("Aada");
  await page.waitForTimeout(4000);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // The next one is told on the other device by itself.
  await make(page);
  await press(page, "Your new recovery key works", "OK");
  await phone.reload();
  await expect(dialog(phone, "There is a newer key")).toBeVisible({
    timeout: 10_000,
  });
  await press(phone, "There is a newer key", "OK");
  await phone.waitForTimeout(500);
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
  await press(tab, "There is a newer key", "OK");
  await expect(tab.getByRole("dialog")).toHaveCount(0);
  await tab.waitForTimeout(500);
  await sleeping.wake();
  // Longer than a window waits that opens by itself.
  await page.waitForTimeout(5000);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
