import {
  account,
  ADA,
  dialog,
  invited,
  lastCode,
  open,
  signInLater,
  type Site,
} from "./accounts";
import { test, expect, type Page } from "./test";

// The account's devices, its section in Settings, signing out and forgetting,
// with the server's own code answering.
test.use({ flags: "accounts" });

const DAY = 86_400_000;
/** Other devices of the account that is signed in. */
async function others(w: Site, ...devices: [name: string, days: number][]) {
  for (const [i, [name, days]] of devices.entries()) {
    const id = `${i}`.repeat(32);
    await w.db
      .prepare(
        `INSERT INTO session (id, account_id, token_hash, name, made_at, seen_day)
         SELECT ?1, account_id, ?2, ?3, made_at, seen_day - ?4 FROM session LIMIT 1`,
      )
      .bind(id, `${i}`.repeat(64), name, days)
      .run();
  }
}
const names = async (w: Site) =>
  (await w.rows("session")).map(({ name }: { name: string }) => name);
const choose = async (page: Page, item: string) => {
  await account(page).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
};
const press = (page: Page, window: string, button: string) =>
  dialog(page, window)
    .getByRole("button", { name: button, exact: true })
    .click();
/** Opens the account's database, and puts `records` in. Gives all of it. */
const put = (page: Page, records: Record<string, unknown> = {}) =>
  page.evaluate(
    (records) =>
      new Promise<Record<string, any>>((done, failed) => {
        const opening = indexedDB.open("faden-account");
        opening.onsuccess = () => {
          const db = opening.result;
          const tx = db.transaction("kept", "readwrite");
          const store = tx.objectStore("kept");
          for (const [name, value] of Object.entries(records))
            store.put(value, name);
          const keys = store.getAllKeys();
          const all = store.getAll();
          tx.onabort = () => failed(tx.error);
          tx.oncomplete = () => {
            db.close();
            done(
              Object.fromEntries(
                keys.result.map((key, i) => [String(key), all.result[i]]),
              ),
            );
          };
        };
      }),
    records,
  );
/** The account's first keys, as its own window makes them. */
const makeKeys = (page: Page) =>
  page.evaluate(async () => {
    const path = "/src/platform/account/keys.ts";
    const keys = await import(/* @vite-ignore */ path);
    await (await keys.newRecoveryKey()).save();
  });
const offline = (page: Page) =>
  page.route("**/api/account/**", (route) => route.abort());

test("the list: this one first, another one is signed out, and what goes wrong is said", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  const day = (days: number) =>
    page.evaluate(
      (at) =>
        new Date(at).toLocaleDateString(undefined, {
          day: "numeric",
          month: "long",
          timeZone: "UTC",
        }),
      Date.now() - days * DAY,
    );
  // A name is only ever text.
  await others(w, ["iPad, <b>Safari</b>", 40], ["iPhone, Safari", 1]);
  await choose(page, "Devices");
  const list = dialog(page, "Your devices");
  await expect(list.getByRole("button", { name: "Done" })).toBeFocused();
  await expect(list.getByRole("listitem")).toHaveText([
    /, \w+This deviceSign out$/,
    "iPhone, SafariSeen yesterdaySign out",
    `iPad, <b>Safari</b>Not seen since ${await day(40)}Sign out`,
  ]);

  await press(page, "Your devices", "Sign out iPhone, Safari");
  const ask = dialog(page, "Sign out iPhone, Safari?");
  await expect(ask).toContainText("Change your email password first.");
  await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(list).toBeVisible();
  await press(page, "Your devices", "Sign out iPhone, Safari");
  await offline(page);
  await press(page, "Sign out iPhone, Safari?", "Sign out");
  await expect(ask.getByRole("alert")).toHaveText(
    "We can’t reach our server. Try again when you’re online.",
  );
  await page.unroute("**/api/account/**");
  await press(page, "Sign out iPhone, Safari?", "Sign out");
  await expect(list.getByRole("status")).toHaveText(
    "iPhone, Safari is signed out.",
  );
  await expect(list.getByRole("listitem")).toHaveCount(2);
  expect(await names(w)).not.toContain("iPhone, Safari");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(account(page)).toBeFocused();
});

test("the list while offline, and once the connection is back", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await offline(page);
  await choose(page, "Devices");
  const list = dialog(page, "Your devices");
  await expect(list).toContainText(
    "The list can’t be shown while you’re offline.",
  );
  await page.unroute("**/api/account/**");
  await press(page, "Your devices", "Try again");
  await expect(list.getByRole("listitem")).toHaveCount(1);
});

test("signing out this device: what it says, and while offline", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await choose(page, "Sign out");
  const ask = dialog(page, "Sign out this device?");
  // There is no key yet, so nothing is needed to come back.
  await expect(ask.locator("p")).toHaveText([
    "Once signed out, this device keeps your writing but no longer sends changes.",
  ]);
  await press(page, "Sign out this device?", "Cancel");
  await expect(account(page)).toBeFocused();

  // The keys as they are once the server has them.
  await makeKeys(page);
  await expect(account(page)).toHaveText("Aada");
  await choose(page, "Sign out");
  await expect(ask).toContainText(
    "No other device is signed in. To come back, you need your recovery key.",
  );
  await press(page, "Sign out this device?", "Cancel");
  await others(w, ["iPhone, Safari", 1]);
  await choose(page, "Devices");
  await dialog(page, "Your devices")
    .getByRole("listitem")
    .first()
    .getByRole("button")
    .click();
  await expect(ask).toContainText(
    "To come back, you need your recovery key or another of your devices.",
  );
  await press(page, "Sign out this device?", "Cancel");
  await press(page, "Your devices", "Done");

  await offline(page);
  await choose(page, "Sign out");
  await press(page, "Sign out this device?", "Sign out");
  await expect(dialog(page, "Signed out here")).toContainText(
    "so this device stays in your list.",
  );
  await press(page, "Signed out here", "OK");
  await expect(account(page)).toHaveText("Join waitlist");
  await expect(account(page)).toBeFocused();
  expect(await names(w)).toHaveLength(2);
  expect(await put(page)).toEqual({});
});

test("Settings: the account's own section, and it goes with the sign-in", async ({
  page,
}) => {
  const { w } = await invited(page);
  await open(page);
  const settings = dialog(page, "Settings");
  const sections = settings.getByRole("tab");
  await page.locator(".sidebar-settings").click();
  await expect(sections.first()).toHaveText("Appearance");
  await page.keyboard.press("Escape");

  await signInLater(page, w);
  await others(w, ["iPhone, Safari", 1]);
  await choose(page, "Account settings");
  await expect(sections.first()).toHaveText("Account");
  await expect(sections.first()).toHaveAttribute("data-state", "active");
  const section = settings.getByRole("region", { name: ADA });
  await expect(section).toContainText("Not set up yet");
  await expect(section).toContainText(/, \w+ and iPhone, Safari/);
  await section.getByRole("button", { name: "Show devices" }).click();
  await press(page, "Your devices", "Sign out iPhone, Safari");
  await press(page, "Sign out iPhone, Safari?", "Sign out");
  await press(page, "Your devices", "Done");
  await expect(section).not.toContainText("iPhone");
  await expect(
    section.getByRole("button", { name: "Show devices" }),
  ).toBeFocused();
  await section.getByRole("button", { name: "Make my recovery key" }).click();
  await press(page, "Locked before it leaves", "Not now");
  await expect(settings).toBeVisible();

  await section.getByRole("button", { name: "Sign out" }).click();
  await press(page, "Sign out this device?", "Sign out");
  await expect(sections.first()).toHaveText("Appearance");
  await expect(sections.first()).toBeFocused();
  await expect(section).toHaveCount(0);
  expect(await names(w)).toEqual([]);
});

test("the gear opens Settings where it always does", async ({ page }) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await page.locator(".sidebar-settings").click();
  const sections = dialog(page, "Settings").getByRole("tab");
  await expect(sections.first()).toHaveText("Account");
  await expect(sections.nth(1)).toHaveText("Appearance");
  await expect(sections.nth(1)).toHaveAttribute("data-state", "active");
});

test("signing out while the first recovery key waits: better not now", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  const all = "**/api/account/keys";
  await page.route(all, (route) => route.abort());
  await makeKeys(page);
  await choose(page, "Sign out");
  const ask = dialog(page, "Sign out this device?");
  await expect(ask).toContainText(
    "Your recovery key isn’t confirmed yet. Keep it, but it may not work.",
  );
  await expect(ask.getByRole("button", { name: "Wait" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(ask).toHaveCount(0);
  await expect(account(page)).toHaveText("Aada");
  await choose(page, "Sign out");
  await press(page, "Sign out this device?", "Sign out anyway");
  await expect(account(page)).toHaveText("Join waitlist");
  await expect.poll(() => names(w)).toEqual([]);
});

test("signed out by the server: Forget on this device, from Settings and the menu", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await w.db.prepare("DELETE FROM session").run();
  // The list's request finds it out.
  await choose(page, "Devices");
  await expect(account(page)).toHaveText("AadaSigned out");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await account(page).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Sign in again",
    "Account settings",
    "Forget on this device",
  ]);
  await page.getByRole("menuitem", { name: "Account settings" }).click();
  const section = dialog(page, "Settings").getByRole("region", { name: ADA });
  await expect(section.getByRole("button")).toHaveText([
    "Sign in again",
    "Forget",
  ]);
  await section.getByRole("button", { name: "Forget" }).click();
  await press(page, "Forget on this device?", "Cancel");
  await page.keyboard.press("Escape");
  await choose(page, "Forget on this device");
  await expect(dialog(page, "Forget on this device?").locator("p")).toHaveText([
    "This removes the account and its keys from this device. Your writing stays here.",
    "To come back, you need your recovery key or another of your devices.",
  ]);
  await press(page, "Forget on this device?", "Forget");
  await expect(account(page)).toHaveText("Join waitlist");
  await expect(account(page)).toBeFocused();
  expect(await put(page)).toEqual({});
});

test("only the sign-in is damaged: a new code signs in, and the keys are still there", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await makeKeys(page);
  const { session, ...keys } = await put(page);
  expect(Object.keys(keys)).toHaveLength(1);
  await put(page, { session: { ...session, device: 3 } });
  await page.reload();
  await expect(account(page)).toHaveText("Join waitlist");
  await page.evaluate(() => (location.hash = "#sign-in=ada@example.org"));
  await press(page, "Sign in", "Send code");
  const code = dialog(page, "Check your email");
  await expect(code).toBeVisible();
  // The server was told that the damaged one is over.
  await expect.poll(() => names(w)).toEqual([]);
  await code.getByLabel("Code").fill((await lastCode(w))!);
  await code.getByRole("button", { name: "Sign in" }).click();
  await expect(account(page)).toHaveText("Aada");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await put(page)).toMatchObject(keys);
});

test("a key is damaged too: Forget first, then sign in again with the same address", async ({
  page,
}) => {
  const { w, asked } = await invited(page);
  await signInLater(page, w);
  const damaged = await put(page, { "key.x": { format: 1 } });
  await page.reload();
  await expect(account(page)).toHaveText("Join waitlist");
  asked.length = 0;
  await page.evaluate(() => (location.hash = "#sign-in=ada@example.org"));
  await press(page, "Sign in", "Send code");
  const forget = dialog(page, "Forget on this device?");
  await expect(forget).toContainText(
    "Your sign-in on this device can’t be read. Forget it here, then sign in again.",
  );
  expect(asked).toEqual([]);
  expect(await put(page), "nothing goes unasked").toEqual(damaged);
  await press(page, "Forget on this device?", "Forget");
  await expect(dialog(page, "Sign in").getByLabel("Email")).toHaveValue(ADA);
  await expect.poll(() => names(w)).toEqual([]);
  expect(await put(page)).toEqual({});
  await press(page, "Sign in", "Send code");
  await expect(dialog(page, "Check your email")).toBeVisible();
});

test("what a newer Faden keeps: only an update is offered, and nothing changes", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  const { session } = await put(page);
  const newer = await put(page, {
    session: { ...session, format: 2, more: true },
  });
  await page.reload();
  await expect(account(page)).toHaveText("AadaStopped");
  await account(page).click();
  const menu = page.getByRole("menu");
  await expect(menu).toContainText("Faden needs an update to go on.");
  await expect(menu.getByRole("menuitem")).toHaveText(["Update Faden"]);
  const loaded = page.waitForEvent("load");
  await menu.getByRole("menuitem").click();
  await loaded;
  await expect(account(page)).toHaveText("AadaStopped");
  await page.locator(".sidebar-settings").click();
  await expect(dialog(page, "Settings").getByRole("tab").first()).toHaveText(
    "Appearance",
  );
  expect(await put(page)).toEqual(newer);
});

test("on a phone everything fits, with a long name and many devices", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { w } = await invited(page);
  await signInLater(page, w);
  const long = "A very long name of a device that goes on, Browser";
  await others(
    w,
    ...Array.from({ length: 9 }, (_, i): [string, number] => [
      i ? `Mac ${i}, Safari` : long,
      i,
    ]),
  );
  await page.getByRole("button", { name: "Show files", exact: true }).click();
  await choose(page, "Devices");
  const list = dialog(page, "Your devices");
  await expect(list.getByRole("listitem")).toHaveCount(10);
  const inside = async (window: typeof list) => {
    const box = (await window.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    expect(box.y + box.height).toBeLessThanOrEqual(568);
    expect(
      await window.evaluate((e) => e.scrollWidth - e.clientWidth),
    ).toBeLessThanOrEqual(0);
  };
  await inside(list);
  await list.getByRole("button", { name: `Sign out ${long}` }).click();
  await inside(dialog(page, `Sign out ${long}?`));
});
