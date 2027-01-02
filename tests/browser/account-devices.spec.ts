import {
  closeSettings,
  openDevices,
  openSettings,
  account,
  ADA,
  dialog,
  invited,
  lastCode,
  open,
  pressRead as press,
  signIn,
  signInLater,
  tooSoon,
  type Site,
  readIt,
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
/** As if the server had just been asked how the keys stand. */
const standing = (page: Page, keys: string) =>
  page.evaluate(async (keys) => {
    const path = "/src/ui/account/who.ts";
    const { setStanding } = await import(/* @vite-ignore */ path);
    setStanding({ is: "ok", keys });
  }, keys);
/** The buttons' words, in their order. */
const answers = (page: Page, window: string) =>
  dialog(page, window).locator(".panel-footer").getByRole("button");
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
  await openDevices(page);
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
  await readIt(page);
  await page.keyboard.press("Enter");
  await expect(list).toHaveCount(0);
  await expect(
    dialog(page, "Settings").getByRole("button", { name: "Show devices" }),
  ).toBeFocused();
});

test("a double click in the list signs nothing out: the question has to be read", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await others(w, ["iPhone, Safari", 1], ["iPad, Safari", 2], ["Mac", 3]);
  for (const [row, title] of [
    [0, "Sign out this device?"],
    [2, "Sign out iPad, Safari?"],
    [3, "Sign out Mac?"],
  ] as const) {
    await openDevices(page);
    const button = dialog(page, "Your devices")
      .getByRole("listitem")
      .nth(row)
      .getByRole("button");
    const { x, y, width, height } = (await button.boundingBox())!;
    const pressed = await tooSoon(page, title);
    await page.mouse.click(x + width / 2, y + height / 2);
    await pressed();
    await page.waitForTimeout(300);
    expect(await names(w)).toHaveLength(4);
    await expect(dialog(page, title)).toBeVisible();
    await press(page, title, "Cancel");
    await press(page, "Your devices", "Done");
    await closeSettings(page);
  }
});

test("two devices with one name: the question says which", async ({ page }) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await others(w, ["iPhone, Safari", 1], ["iPhone, Safari", 0], ["Mac", 0]);
  await openDevices(page);
  const rows = dialog(page, "Your devices").getByRole("listitem");
  const ask = dialog(page, "Sign out iPhone, Safari?");
  await rows.filter({ hasText: "yesterday" }).getByRole("button").click();
  await expect(ask).toContainText("Seen yesterday");
  await press(page, "Sign out iPhone, Safari?", "Cancel");
  await press(page, "Your devices", "Sign out Mac");
  await expect(dialog(page, "Sign out Mac?")).not.toContainText("Seen");
});

test("closing doesn't take back what is under way", async ({ page }) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await others(w, ["Mac", 1]);
  await openDevices(page);
  await press(page, "Your devices", "Sign out Mac");
  let go = () => {};
  const held = new Promise<void>((done) => (go = done));
  await page.route("**/api/account/devices/*", async (route) => {
    await held;
    await route.fallback();
  });
  await press(page, "Sign out Mac?", "Sign out");
  await page.keyboard.press("Escape");
  await press(page, "Sign out Mac?", "Cancel");
  await expect(dialog(page, "Sign out Mac?")).toBeVisible();
  go();
  await expect(dialog(page, "Your devices").getByRole("status")).toHaveText(
    "Mac is signed out.",
  );
});

test("another sign-in here by now: the window goes, and signs nothing out", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await others(w, ["Mac", 1]);
  await openDevices(page);
  await press(page, "Your devices", "Sign out Mac");
  await expect(dialog(page, "Sign out Mac?")).toBeVisible();
  const { session } = await put(page);
  await put(page, { session: { ...session, device: "e".repeat(32) } });
  // Not told yet: the answer finds it out.
  await press(page, "Sign out Mac?", "Sign out");
  await closeSettings(page);
  expect(await names(w)).toHaveLength(2);

  await page.reload();
  await choose(page, "Sign out");
  await expect(dialog(page, "Sign out this device?")).toBeVisible();
  await put(page, { session: { ...session, device: "f".repeat(32) } });
  await page.evaluate(async () => {
    const path = "/src/ui/account/who.ts";
    await (await import(/* @vite-ignore */ path)).lookAgain();
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await names(w)).toHaveLength(2);
  expect((await put(page)).session.token).toBeTruthy();
});

test("another tab that hangs is in the way: signed out all the same, and the window closes", async ({
  page,
  context,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  const other = await context.newPage();
  await other.goto("/");
  await other.evaluate(
    () =>
      new Promise<void>((done) => {
        const opening = indexedDB.open("faden-account");
        opening.onsuccess = () => {
          (window as any).held = opening.result;
          done();
        };
      }),
  );
  await page.evaluate(() => {
    IDBObjectStore.prototype.clear = () => {
      throw new DOMException("No.", "UnknownError");
    };
  });
  await choose(page, "Sign out");
  await press(page, "Sign out this device?", "Sign out");
  await expect.poll(() => names(w), { timeout: 15_000 }).toEqual([]);
  await expect(account(page)).toHaveText("Join");
  await expect(dialog(page, "Sign out this device?")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await other.close();
  await expect
    .poll(() =>
      page.evaluate(async () =>
        (await indexedDB.databases()).map(({ name }) => name),
      ),
    )
    .not.toContain("faden-account");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the list while offline, and once the connection is back", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await offline(page);
  await openDevices(page);
  const list = dialog(page, "Your devices");
  await expect(list).toContainText(
    "We can’t reach our server. Try again when you’re online.",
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
  await openDevices(page);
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
  await closeSettings(page);

  await offline(page);
  await choose(page, "Sign out");
  await press(page, "Sign out this device?", "Sign out");
  await expect(dialog(page, "Signed out here")).toContainText(
    "so this device stays in your list.",
  );
  await press(page, "Signed out here", "OK");
  await expect(account(page)).toHaveText("Join");
  await expect(account(page)).toBeFocused();
  expect(await names(w)).toHaveLength(2);
  expect(await put(page)).toEqual({});
});

test("Settings: the account's own section, and it goes with the sign-in", async ({
  page,
}) => {
  const { w, asked } = await invited(page);
  await open(page);
  const settings = dialog(page, "Settings");
  const sections = settings.getByRole("tab");
  await page.locator(".sidebar-settings").click();
  await expect(sections.first()).toHaveText("Appearance");
  await page.keyboard.press("Escape");

  await signInLater(page, w);
  await others(w, ["iPhone, Safari", 1]);
  await openSettings(page);
  await expect(sections.first()).toHaveText("Account");
  await expect(sections.first()).toHaveAttribute("data-state", "active");
  const section = settings.getByRole("region", { name: ADA });
  await expect(section).toContainText("Not set up yet");
  // Nobody is asked for the devices until they are to be seen.
  expect(asked).not.toContain("/api/account/devices");
  await section.getByRole("button", { name: "Show devices" }).click();
  await press(page, "Your devices", "Sign out iPhone, Safari");
  await press(page, "Sign out iPhone, Safari?", "Sign out");
  await press(page, "Your devices", "Done");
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
  await expect(ask.locator("p")).toHaveText([
    "Once signed out, this device keeps your writing but no longer sends changes.",
    "Your recovery key isn’t confirmed yet. Keep it, but it may not work.",
  ]);
  await expect(ask.getByRole("button", { name: "Wait" })).toBeFocused();
  await readIt(page);
  await page.keyboard.press("Enter");
  await expect(ask).toHaveCount(0);
  await expect(account(page)).toHaveText("Aada");
  await choose(page, "Sign out");
  await press(page, "Sign out this device?", "Sign out anyway");
  await expect(account(page)).toHaveText("Join");
  await expect.poll(() => names(w)).toEqual([]);
});

const NEW_WAITS = [
  "Once signed out, this device keeps your writing but no longer sends changes.",
  "Your new recovery key isn’t confirmed yet. Keep both keys, the new one and the one before.",
  "To come back, you need one of them or another of your devices.",
];
const DONT_FIT = [
  "The keys here and on our server don’t fit together. This device may be the only one that can open what is on our server.",
  "If you go on, that may be lost. Your writing stays on this device.",
];
const REMOVES =
  "This removes the account and its keys from this device. Your writing stays here.";

test("signing out while a new recovery key waits, and with keys that don't fit: the words follow", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await makeKeys(page);
  await page.route("**/api/account/keys", (route) => route.abort());
  await makeKeys(page);
  await choose(page, "Sign out");
  const title = "Sign out this device?";
  const words = dialog(page, title).locator("p");
  await expect(words).toHaveText(NEW_WAITS);
  await expect(answers(page, title)).toHaveText(["Cancel", "Sign out"]);
  // Found out while it is asked: other buttons, which have to be read too.
  await readIt(page);
  await standing(page, "unsure");
  await expect(words).toHaveText(DONT_FIT);
  await expect(answers(page, title)).toHaveText(["Sign out anyway", "Cancel"]);
  await answers(page, title).first().click();
  await expect(dialog(page, title)).toBeVisible();
  expect(await names(w)).toHaveLength(1);
  await press(page, title, "Cancel");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await choose(page, "Sign out");
  await expect(dialog(page, title).getByText("Cancel")).toBeFocused();
  await press(page, title, "Sign out anyway");
  await expect.poll(() => names(w)).toEqual([]);
});

test("signing out takes long: the words and the buttons stay as they were read", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await makeKeys(page);
  await page.route("**/api/account/keys", (route) => route.abort());
  await makeKeys(page);
  const title = "Sign out this device?";
  const words = dialog(page, title).locator("p");
  let go = () => {};
  for (const [keys, says, buttons, name] of [
    ["", NEW_WAITS, ["Cancel", "Sign out"], "Sign out"],
    ["unsure", DONT_FIT, ["Sign out anyway", "Cancel"], "Sign out anyway"],
  ] as const) {
    const held = new Promise<void>((done) => (go = done));
    await page.route(
      "**/api/account/devices/this",
      async (route) => {
        await held;
        await route.fallback();
      },
      { times: 1 },
    );
    await choose(page, "Sign out");
    if (keys) await standing(page, keys);
    await expect(words).toHaveText([...says]);
    await press(page, title, name);
    await expect(account(page)).toHaveText("Join");
    await page.waitForTimeout(500);
    await expect(words).toHaveText([...says]);
    await expect(answers(page, title)).toHaveText([...buttons]);
    go();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    if (keys) continue;
    await signIn(page, w);
    // It comes a moment after the code.
    await press(page, "Add this device", "Close dialog");
  }
});

test("forgetting while a recovery key waits, and with keys that don't fit", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await page.route("**/api/account/keys", (route) => route.abort());
  await makeKeys(page);
  await w.db.prepare("DELETE FROM session").run();
  await openSettings(page);
  await expect(account(page)).toHaveText("AadaSigned out");
  await closeSettings(page);
  await choose(page, "Forget on this device");
  const title = "Forget on this device?";
  const words = dialog(page, title).locator("p");
  await expect(words).toHaveText([
    REMOVES,
    "Your recovery key isn’t confirmed yet. Keep it, but it may not work.",
  ]);
  await expect(answers(page, title)).toHaveText(["Cancel", "Forget"]);
  await standing(page, "unsure");
  // That the writing stays was said in the first line.
  await expect(words).toHaveText([
    REMOVES,
    DONT_FIT[0],
    "If you go on, that may be lost.",
  ]);
  await expect(answers(page, title)).toHaveText(["Forget anyway", "Cancel"]);
  await press(page, title, "Forget anyway");
  await expect(account(page)).toHaveText("Join");
  expect(await put(page)).toEqual({});
});

test("signed out by the server: Forget on this device, from Settings and the menu", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await w.db.prepare("DELETE FROM session").run();
  // Settings asks the server, and finds it out.
  await openSettings(page);
  await expect(account(page)).toHaveText("AadaSigned out");
  await closeSettings(page);
  await account(page).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Sign in again",
    "Account",
    "Forget on this device",
  ]);
  await page.getByRole("menuitem", { name: "Account", exact: true }).click();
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
  await expect(account(page)).toHaveText("Join");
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
  await expect(account(page)).toHaveText("Join");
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
  await expect(account(page)).toHaveText("Join");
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
  await openDevices(page);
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
