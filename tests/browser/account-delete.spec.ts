import { readFile } from "node:fs/promises";
import {
  account,
  another,
  dialog,
  invited,
  keysCall,
  pressRead as press,
  signInLater,
  type Site,
} from "./accounts";
import { test, expect, type Page } from "./test";

// Deleting the account, from Settings and once key and devices are lost, with
// the server's own code answering.
test.use({ flags: "accounts" });
test.setTimeout(60_000);

const ASK = "Delete your account?";
const DELETE = "Delete account";
const accounts = async (w: Site) =>
  (await w.db.prepare("SELECT id FROM account").all()).results.length;

/** A device with keys, and the question from Settings. */
async function asked(page: Page) {
  const { w } = await invited(page);
  await signInLater(page, w);
  await keysCall(page, "make");
  await openQuestion(page);
  return w;
}
async function openQuestion(page: Page) {
  await account(page).click();
  await page.getByRole("menuitem", { name: "Account settings" }).click();
  await page
    .getByRole("dialog", { name: "Settings" })
    .getByRole("button", { name: DELETE })
    .click();
  await expect(dialog(page, ASK)).toBeVisible();
}
/** The browser refuses to change what it keeps of the account. */
const refuseToForget = (page: Page, refuse: boolean) =>
  page.evaluate((refuse) => {
    const store = IDBObjectStore.prototype as IDBObjectStore & {
      own?: () => IDBRequest;
    };
    store.own ??= store.clear;
    store.clear = refuse
      ? () => {
          throw new DOMException("refused", "UnknownError");
        }
      : (store.own as IDBObjectStore["clear"]);
  }, refuse);

test("the account is deleted from Settings, with a backup before, and the writing stays", async ({
  page,
}) => {
  const text = page.locator(".tiptap");
  const { w } = await invited(page);
  await signInLater(page, w);
  await text.fill("What I wrote.");
  await keysCall(page, "make");
  // The second click of a double click, as the question comes.
  await page.evaluate((title) => {
    const look = () => {
      const button = [...document.querySelectorAll('[role="dialog"]')]
        .find((window) => window.textContent?.startsWith(title))
        ?.querySelector<HTMLElement>('button[type="submit"]');
      if (!button) return void requestAnimationFrame(look);
      button.click();
      Object.assign(window, { hit: true });
    };
    look();
  }, ASK);
  await openQuestion(page);
  const ask = dialog(page, ASK);
  await expect(ask).toContainText("This can’t be undone.");
  // A key that is still pressed deletes nothing.
  await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
  expect(await page.evaluate(() => (window as { hit?: true }).hit)).toBe(true);
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    ask.getByRole("button", { name: "Save a backup first" }).click(),
  ]);
  const kept = JSON.parse(await readFile(await file.path(), "utf8"));
  expect(kept.docs.length).toBeGreaterThan(0);
  expect(kept.settings).toBeTruthy();
  expect(await accounts(w)).toBe(1);

  await press(page, ASK, DELETE);
  await expect(dialog(page, "Your account is deleted")).toContainText(
    "The writing on your devices is still there.",
  );
  expect(await accounts(w)).toBe(0);
  await press(page, "Your account is deleted", "OK");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(account(page)).toHaveText("Join waitlist");
  await expect(text).toHaveText("What I wrote.");
});

test("cancelled, offline, and refused: nothing is deleted, and that is said", async ({
  page,
  context,
}) => {
  const w = await asked(page);
  await press(page, ASK, "Cancel");
  await expect(dialog(page, ASK)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await openQuestion(page);

  await context.setOffline(true);
  await press(page, ASK, DELETE);
  const alert = page.getByRole("alert");
  await expect(alert).toHaveText(
    "We can’t reach our server. Try again when you’re online.",
  );
  await expect(
    dialog(page, ASK).getByRole("button", { name: "Save a backup first" }),
  ).toHaveCount(0);
  await context.setOffline(false);

  await page.route(
    "**/api/account/delete",
    (route) => route.fulfill({ status: 429, json: { error: "too-many" } }),
    { times: 1 },
  );
  await press(page, ASK, DELETE);
  await expect(alert).toHaveText("That didn’t work. Try again later.");

  await w.db.prepare("DELETE FROM session").run();
  await press(page, ASK, DELETE);
  await expect(alert).toHaveText(
    "This device was signed out. Sign in again first.",
  );
  expect(await accounts(w)).toBe(1);
});

test("no answer: it may be deleted, and trying again finds out", async ({
  page,
  context,
}) => {
  const w = await asked(page);
  // It arrives, and its answer is lost.
  await page.route(
    "**/api/account/delete",
    async (route) => {
      await w.db.prepare("DELETE FROM session").run();
      await route.abort();
    },
    { times: 1 },
  );
  await press(page, ASK, DELETE);
  await expect(dialog(page, "No answer")).toContainText(
    "Your account may be deleted, or it may still be there.",
  );
  // Offline now: that says nothing about the first try.
  await context.setOffline(true);
  await press(page, "No answer", "Try again");
  await expect(dialog(page, "No answer")).toBeVisible();
  await context.setOffline(false);
  await press(page, "No answer", "Try again");
  await expect(dialog(page, "Probably deleted")).toContainText(
    "This device is signed out now",
  );
  await press(page, "Probably deleted", "Forget on this device");
  await expect(dialog(page, "Probably deleted")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(account(page)).toHaveText("Join waitlist");
});

test("our server fails on the way: that isn't called undeleted", async ({
  page,
}) => {
  const w = await asked(page);
  await page.route(
    "**/api/account/delete",
    (route) => route.fulfill({ status: 503, json: { error: "not-available" } }),
    { times: 1 },
  );
  await press(page, ASK, DELETE);
  await press(page, "No answer", "Try again");
  await expect(dialog(page, "Your account is deleted")).toBeVisible();
  expect(await accounts(w)).toBe(0);
});

test("deleted, and it can't be removed from this device: tried again, or forgotten later", async ({
  page,
}) => {
  await asked(page);
  await refuseToForget(page, true);
  await press(page, ASK, DELETE);
  const left = dialog(page, "Your account is deleted");
  await expect(left).toContainText("couldn’t be removed from this device.");
  await press(page, "Your account is deleted", "Try again");
  await expect(left.getByRole("button", { name: "Try again" })).toBeEnabled();
  await press(page, "Your account is deleted", "Close");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await account(page).click();
  await refuseToForget(page, false);
  await page.getByRole("menuitem", { name: "Forget on this device" }).click();
  await press(page, "Forget on this device?", "Forget");
  await expect(account(page)).toHaveText("Join waitlist");
});

test("key and devices are lost: the account is deleted from the new device", async ({
  page,
  browser,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await keysCall(page, "make");
  const fresh = await another(browser, w);
  await press(fresh, "Add this device", "Use your recovery key");
  await press(fresh, "Use your recovery key", "I don’t have my key");
  await press(fresh, "Without your key", "Back");
  await press(fresh, "Use your recovery key", "I don’t have my key");
  await press(fresh, "Without your key", "I have neither");
  await expect(dialog(fresh, ASK)).toContainText(
    "Without a key, the locked copy on our server is of no use.",
  );
  await press(fresh, ASK, DELETE);
  await expect(dialog(fresh, "Your account is deleted")).toBeVisible();
  expect(await accounts(w)).toBe(0);
  await press(fresh, "Your account is deleted", "OK");
  await expect(account(fresh)).toHaveText("Join waitlist");
  await expect(account(fresh)).toBeFocused();
  await fresh.context().close();
});
