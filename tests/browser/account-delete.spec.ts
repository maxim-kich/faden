import { readFile } from "node:fs/promises";
import {
  account,
  another,
  dialog,
  invited,
  keysCall,
  notNow,
  open,
  pressRead as press,
  reach,
  signIn,
  signInLater,
  tooSoon,
  type Site,
} from "./accounts";
import { test, expect, type Page } from "./test";

// Deleting the account, from Settings and once key and devices are lost, with
// the server's own code answering.
test.use({ flags: "accounts" });
test.setTimeout(60_000);

const ASK = "Delete your account?";
const DELETE = "Delete account";
const OFFLINE = "We can’t reach our server. Try again when you’re online.";
const LATER = "That didn’t work. Try again later.";
const SIGNED_OUT = "This device was signed out. Sign in again first.";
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
const refuseOnce = (page: Page) =>
  page.route(
    "**/api/account/delete",
    (route) => route.fulfill({ status: 429, json: { error: "too-many" } }),
    { times: 1 },
  );
/** Makes sync's notes for the keys that are here, and gives the name of their
 *  set; with it, what there is of them. */
const syncNotes = (page: Page, set?: string) =>
  page.evaluate(async (known) => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { readStore } = await load("/src/platform/account/store.ts");
    const notes = await load("/src/platform/sync/notes.ts");
    if (known) return notes.openAbout(known);
    const [[set, { account }]] = [...(await readStore()).keys];
    await notes.switchSending(set, account, true);
    return set;
  }, set);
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
  const set = await syncNotes(page);
  expect(await syncNotes(page, set)).toMatchObject({ on: true });
  const pressed = await tooSoon(page, ASK);
  await openQuestion(page);
  const ask = dialog(page, ASK);
  await expect(ask).toContainText("This can’t be undone.");
  await expect(ask).not.toContainText("on any of your devices is lost");
  // A key that is still pressed deletes nothing.
  await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
  await pressed();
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
  expect(await syncNotes(page, set)).toBe("nothing");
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
  await expect(alert).toHaveText(OFFLINE);
  await expect(
    dialog(page, ASK).getByRole("button", { name: "Save a backup first" }),
  ).toHaveCount(0);
  await context.setOffline(false);

  await refuseOnce(page);
  await press(page, ASK, DELETE);
  await expect(alert).toHaveText(LATER);

  await w.db.prepare("DELETE FROM session").run();
  await press(page, ASK, DELETE);
  await expect(alert).toHaveText(SIGNED_OUT);
  expect(await accounts(w)).toBe(1);
});

test("no answer: it may be deleted, and trying again finds out", async ({
  page,
  context,
}) => {
  const w = await asked(page);
  // It never arrives, and the device is signed out meanwhile.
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
  const silent = dialog(page, "No answer");
  await context.setOffline(true);
  await press(page, "No answer", "Try again");
  await expect(silent.getByRole("alert")).toHaveText(OFFLINE);
  await context.setOffline(false);
  await refuseOnce(page);
  await press(page, "No answer", "Try again");
  await expect(silent.getByRole("alert")).toHaveText(LATER);
  // The server would know of a deletion: there was none.
  await press(page, "No answer", "Try again");
  await expect(dialog(page, ASK).getByRole("alert")).toHaveText(SIGNED_OUT);
  expect(await accounts(w)).toBe(1);
});

for (const where of ["the question", "No answer", "both are lost"])
  test(`another tab signs in as somebody else: nobody's account is deleted (${where})`, async ({
    page,
    browser,
  }) => {
    const { w } = await invited(page);
    await signInLater(page, w);
    await keysCall(page, "make");
    const lost = where === "both are lost";
    const one = lost ? await another(browser, w) : page;
    if (lost) {
      await press(one, "Add this device", "Use your recovery key");
      await press(one, "Use your recovery key", "I don’t have my key");
      await press(one, "Without your key", "I have neither");
    } else await openQuestion(one);
    if (where === "No answer") {
      await one.route("**/api/account/delete", (route) => route.abort(), {
        times: 1,
      });
      await press(one, ASK, DELETE);
      await expect(dialog(one, "No answer")).toBeVisible();
    }

    const other = await one.context().newPage();
    await reach(other, w);
    await open(other);
    await other.evaluate(async () => {
      const path = "/src/platform/account/account.ts";
      await (await import(/* @vite-ignore */ path)).signOut();
    });
    await w.invite("bob@example.org");
    await signIn(other, w, "bob@example.org");
    await notNow(other);
    expect(await accounts(w)).toBe(2);

    await one.bringToFront();
    let sent = 0;
    one.on("request", (r) => void (r.url().endsWith("/delete") && sent++));
    if (where === "No answer") await press(one, "No answer", "Try again");
    else await press(one, ASK, DELETE);
    await expect(dialog(one, ASK)).toHaveCount(0);
    await expect(dialog(one, "No answer")).toHaveCount(0);
    expect(sent).toBe(0);
    expect(await accounts(w)).toBe(2);
    await one.keyboard.press("Escape");
    await expect(account(one)).toHaveText("BbobNot set up yet");
    if (lost) await one.context().close();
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
  // Nothing but the deletion itself says that the sign-in is over.
  await page.route("**/api/account/**", (route) =>
    route.request().url().endsWith("/delete")
      ? route.fallback()
      : route.abort(),
  );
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
  await expect(dialog(fresh, ASK)).toContainText(
    "What isn’t on any of your devices is lost.",
  );
  await press(fresh, ASK, DELETE);
  await expect(dialog(fresh, "Your account is deleted")).toBeVisible();
  expect(await accounts(w)).toBe(0);
  await press(fresh, "Your account is deleted", "OK");
  await expect(account(fresh)).toHaveText("Join waitlist");
  await expect(account(fresh)).toBeFocused();
  await fresh.context().close();
});
