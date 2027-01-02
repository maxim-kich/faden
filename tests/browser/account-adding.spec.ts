import {
  closeSettings,
  openDevices,
  account,
  another,
  dialog,
  invited,
  keysCall,
  lastCode,
  notNow,
  open,
  press as pressNow,
  pressRead as press,
  reach,
  signIn,
  signInLater,
  type Site,
  quiet,
  readIt,
  tooSoon,
} from "./accounts";
import { FLAGS_KEY } from "../../src/flags";
import { test, expect, type Browser, type Page } from "./test";

// Adding a device: both of its screens, side by side, with the server's own
// code answering. Each side asks every two seconds.
test.use({ flags: "accounts" });
test.setTimeout(90_000);
const SOON = { timeout: 20_000 };

const LOOK = "Look at the new device";
/** Somebody who saw the digits may have been quicker. */
const QUICKER =
  "If your other device says it was added, somebody else may have used the digits. Sign out the device you don’t know there.";
/** The new device shows the digits, and the other one has the field. */
const DIGITS = "Type these on your other device";
const FIELD = "Add a device";
const ADDED = "The new device is added";

/** The window is there. None of these has the photo. */
async function says(page: Page, window: string) {
  await expect(dialog(page, window)).toBeVisible(SOON);
  await expect(dialog(page, window).locator("img")).toHaveCount(0);
}
/** A device with keys, and a new one that has just signed in. */
async function two(page: Page, browser: Browser) {
  const { w, asked } = await invited(page);
  await signInLater(page, w);
  const code = await keysCall(page, "make");
  await expect(account(page)).toHaveText("Aada");
  const fresh = await another(browser, w);
  await says(fresh, "Add this device");
  return { w, asked, fresh, code };
}
const addAnother = async (page: Page) => {
  await openDevices(page);
  await press(page, "Your devices", "Add a device");
};
/** Both have pressed, and each knows of the other. Gives the digits. */
async function begin(page: Page, fresh: Page) {
  await press(fresh, "Add this device", "Add this device");
  await says(fresh, DIGITS);
  await addAnother(page);
  await says(page, FIELD);
  await knows(page);
  return shown(fresh);
}
const knows = (page: Page) =>
  expect(dialog(page, FIELD)).toContainText(
    /The new device calls itself \w+, \w+/,
    SOON,
  );
async function shown(fresh: Page) {
  const digits = dialog(fresh, DIGITS).getByText(/^\d{3} \d{3}$/);
  return (await digits.textContent())!;
}
const field = (page: Page) => dialog(page, FIELD).getByLabel("Six digits");
async function type(page: Page, digits: string) {
  await field(page).fill(digits);
  await press(page, FIELD, "Add");
}
/** Other digits than these. */
const wrong = (digits: string) =>
  digits.replace(/\d$/, (last) => `${(+last + 1) % 10}`);
const signOutOnServer = async (w: Site, which: "first" | "last") =>
  w.db
    .prepare(
      `DELETE FROM session WHERE rowid = (SELECT ${which === "first" ? "min" : "max"}(rowid) FROM session)`,
    )
    .run();

test("a device is added, with the keyboard: the digits typed on the other one, and no more than that", async ({
  page,
  browser,
}) => {
  const { fresh } = await two(page, browser);
  const start = dialog(fresh, "Add this device");
  await expect(start).toContainText("Signed in as ada@example.org");
  await expect(start.getByRole("heading")).toBeFocused();
  await readIt(fresh);
  // "Use your recovery key" comes first.
  await fresh.keyboard.press("Tab");
  await fresh.keyboard.press("Tab");
  await expect(
    start.getByRole("button", { name: "Add this device" }),
  ).toBeFocused();
  await fresh.keyboard.press("Enter");
  await says(fresh, DIGITS);
  const there = dialog(fresh, DIGITS);
  await expect(there).toContainText(
    "Type them only into Faden on your other device. Don’t tell them to anybody.",
  );
  await expect(there).toContainText("signed in as ada@example.org.");
  await expect(there.getByRole("heading")).toBeFocused();
  const digits = await shown(fresh);

  await addAnother(page);
  await expect(dialog(page, FIELD)).toContainText(
    "On the new device, sign in to Faden and press Add this device.",
  );
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveAttribute("autocomplete", "off");
  await knows(page);
  await expect(dialog(page, FIELD)).toContainText("Account: ada@example.org");
  await readIt(page);
  // Too few don't count.
  await page.keyboard.type("12");
  await page.keyboard.press("Enter");
  const alert = page.getByRole("alert");
  await expect(alert).toHaveText(
    "Those aren’t the digits. Check what the new device shows now.",
  );
  await page.keyboard.type(wrong(digits).replace(" ", ""));
  await expect(field(page)).toHaveValue(wrong(digits));
  await page.keyboard.press("Enter");
  await expect(alert).toHaveText(
    "Those aren’t the digits. Check what the new device shows now. 2 tries left.",
    SOON,
  );
  // The new device shows the same ones, and they are typed over the wrong ones.
  expect(await shown(fresh)).toBe(digits);
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue(wrong(digits));
  await readIt(page);
  await page.keyboard.type(digits.replace(" ", ""));
  await expect(field(page)).toHaveValue(digits);
  await page.keyboard.press("Enter");
  await expect(dialog(page, ADDED)).toBeVisible(SOON);
  // Not closed by a key that was still pressed.
  await page.keyboard.press("Enter");
  await expect(dialog(page, ADDED)).toBeVisible();
  await expect(field(page)).toHaveCount(0);

  await says(fresh, "This device is added");
  await press(fresh, "This device is added", "OK");
  await expect(account(fresh)).toHaveText("Aada");
  await expect(account(fresh)).toBeFocused();
  await press(page, ADDED, "Done");
  // The button that opened it went with the list: Settings has it.
  await expect(page.getByRole("tab", { name: "Account" })).toBeFocused();
  expect(await keysCall(fresh, "check")).toMatchObject({ keys: "ready" });
  await fresh.context().close();
});

test("the digits are nowhere but on the screen: in no title, address, request, log or store", async ({
  page,
  browser,
}) => {
  const { fresh } = await two(page, browser);
  const seen: string[] = [];
  for (const one of [page, fresh]) {
    one.on("console", (message) => seen.push(message.text()));
    one.on("pageerror", (error) => seen.push(String(error)));
    one.on("request", (request) =>
      seen.push(request.url(), request.postData() ?? ""),
    );
  }
  const digits = await begin(page, fresh);
  const look = async () => {
    for (const one of [page, fresh])
      seen.push(
        await one.title(),
        one.url(),
        await one.evaluate(() =>
          JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
        ),
      );
  };
  await look();
  await type(page, digits);
  await look();
  await says(fresh, "This device is added");
  await look();
  const all = seen.join("\n");
  const plain = digits.replace(" ", "");
  // In a longer number it would be by chance.
  for (const secret of [digits, plain])
    expect(all).not.toMatch(new RegExp(`(?<![0-9a-f])${secret}(?![0-9a-f])`));
  await expect(fresh.locator("body")).not.toContainText(digits);
  await expect(page.locator("body")).not.toContainText(digits);
  await fresh.context().close();
});

test("typed before the new device has begun: it waits for it", async ({
  page,
  browser,
}) => {
  const { fresh } = await two(page, browser);
  await addAnother(page);
  await says(page, FIELD);
  // Nobody can know them yet: these are wrong.
  await type(page, "123 456");
  await expect(dialog(page, "One moment")).toContainText(
    "The digits are being checked.",
  );
  await press(fresh, "Add this device", "Add this device");
  await says(fresh, DIGITS);
  await expect(page.getByRole("alert")).toContainText("2 tries left.", SOON);
  await type(page, await shown(fresh));
  await says(fresh, "This device is added");
  await says(page, ADDED);
  await fresh.context().close();
});

test("cancelled, and once more: the digits are new, and the old ones count for nothing", async ({
  page,
  browser,
}) => {
  const { fresh } = await two(page, browser);
  const first = await begin(page, fresh);
  await press(page, FIELD, "Cancel");
  await closeSettings(page);
  await expect(dialog(fresh, "Not added")).toContainText(
    "Start again on both devices.",
    SOON,
  );
  await expect(dialog(fresh, "Not added")).toContainText(QUICKER);
  await expect(account(fresh)).toHaveText("AadaNot added yet");
  await press(fresh, "Not added", "Start again");
  await says(fresh, DIGITS);
  await addAnother(page);
  await knows(page);
  await expect(field(page)).toHaveValue("");
  const second = await shown(fresh);
  expect(second).not.toBe(first);
  await type(page, first);
  await expect(page.getByRole("alert")).toContainText("2 tries left.", SOON);
  await type(page, second);
  await says(fresh, "This device is added");
  await fresh.context().close();
});

test("wrong three times, and cancelled: both start again", async ({
  page,
  browser,
}) => {
  const { fresh, asked } = await two(page, browser);
  const digits = await begin(page, fresh);
  await type(page, wrong(digits));
  await expect(page.getByRole("alert")).toContainText("2 tries left.", SOON);
  await type(page, wrong(digits));
  await expect(page.getByRole("alert")).toContainText("1 try left.", SOON);
  await type(page, wrong(digits));
  await expect(dialog(page, LOOK)).toContainText(
    "Go by what it says. If it wasn’t added, start again on both devices.",
    SOON,
  );
  await says(fresh, "Not added");

  await press(fresh, "Not added", "Start again");
  await says(fresh, DIGITS);
  await press(page, LOOK, "Start again");
  await knows(page);
  await press(fresh, DIGITS, "Cancel");
  await expect(fresh.getByRole("dialog")).toHaveCount(0);
  await says(page, LOOK);
  await press(page, LOOK, "Start again");
  await says(page, FIELD);
  // Closed, it asks for nothing more.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tab", { name: "Account" })).toBeFocused();
  await closeSettings(page);
  await quiet(page);
  asked.length = 0;
  await page.waitForTimeout(3000);
  expect(asked).toEqual([]);
  await fresh.context().close();
});

test("ten minutes are over: said on both", async ({ page, browser }) => {
  const { fresh } = await two(page, browser);
  await page.clock.install();
  await fresh.clock.install();
  await begin(page, fresh);
  // The first one that is over tells the server. The other one is to find out
  // by itself, and not from there.
  await page.route(/pairing\/\w+$/, (route) =>
    route.request().method() === "DELETE" ? route.abort() : route.fallback(),
  );
  await page.clock.fastForward("10:01");
  await fresh.clock.fastForward("10:01");
  await says(page, LOOK);
  await says(fresh, "Not added");
  await expect(dialog(fresh, "Not added")).toContainText(QUICKER);
  // There the other way is open too.
  await press(fresh, "Not added", "Use your recovery key");
  await says(fresh, "Use your recovery key");
  await fresh.context().close();
});

for (const side of ["new", "other"] as const)
  test(`the ${side} device is signed out meanwhile: starting again begins with signing in`, async ({
    page,
    browser,
  }) => {
    const { w, fresh } = await two(page, browser);
    await begin(page, fresh);
    await signOutOnServer(w, side === "new" ? "last" : "first");
    const [one, title] =
      side === "new" ? [fresh, "Not added"] : ([page, LOOK] as const);
    await expect(dialog(one, title)).toBeVisible(SOON);
    await press(one, title, "Start again");
    await expect(dialog(one, "Sign in").getByLabel("Email")).toHaveValue(
      "ada@example.org",
    );
    await fresh.context().close();
  });

test("the new device can't store the keys: that is said", async ({
  page,
  browser,
}) => {
  const { fresh } = await two(page, browser);
  const digits = await begin(page, fresh);
  await fresh.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await type(page, digits);
  await expect(dialog(fresh, "Not added")).toContainText(
    "This browser can’t keep your sign-in. It may be a private window.",
    SOON,
  );
  await expect(dialog(fresh, "Not added")).not.toContainText(QUICKER);
  await fresh.context().close();
});

test("it ends as the keys are being stored: what is said is what is true", async ({
  page,
  browser,
}) => {
  const { fresh, code } = await two(page, browser);
  const digits = await begin(page, fresh);
  let held = 0;
  let answer = () => {};
  const slow = new Promise<void>((done) => (answer = done));
  await fresh.route("**/api/account", async (route) => {
    if (route.request().method() === "GET" && !held++) await slow;
    await route.fallback();
  });
  await type(page, digits);
  const moment = dialog(fresh, "One moment");
  await expect(moment).toBeVisible(SOON);
  await expect(moment.getByRole("button")).toHaveCount(0);
  await fresh.keyboard.press("Escape");
  await expect(moment).toBeVisible();
  expect(await keysCall(fresh, "open", code)).toMatchObject({ keys: "ready" });
  // It takes long: the writer may leave, and then hears how it ended.
  await press(fresh, "One moment", "Close");
  answer();
  await says(fresh, "This device is added");
  await fresh.context().close();
});

test("a device whose keys aren't confirmed can't add another, and one without keys isn't asked to", async ({
  page,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await openDevices(page);
  const list = dialog(page, "Your devices");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByRole("button", { name: "Add a device" })).toHaveCount(
    0,
  );
  await press(page, "Your devices", "Done");
  await closeSettings(page);
  await page.route("**/api/account/keys", (route) => route.abort());
  await keysCall(page, "make");
  await addAnother(page);
  await expect(dialog(page, "Not possible yet")).toContainText(
    "That didn’t work. Try again later.",
  );
  await press(page, "Not possible yet", "OK");
  await closeSettings(page);
});

test("a double-click doesn't press what comes under it", async ({
  page,
  browser,
}) => {
  const { fresh } = await two(page, browser);
  // The second click is made in the page, as soon as something else is there.
  const cancels = await tooSoon(fresh, DIGITS);
  await press(fresh, "Add this device", "Add this device");
  await cancels();
  await says(fresh, DIGITS);
  await addAnother(page);
  await knows(page);
  const [cancelsThere, closes] = [
    await tooSoon(page, "One moment"),
    await tooSoon(fresh, "This device is added"),
  ];
  await type(page, await shown(fresh));
  await cancelsThere();
  await closes();
  await says(fresh, "This device is added");
  await says(page, ADDED);
  await fresh.context().close();
});

test("an Enter that is still held after the code starts nothing", async ({
  page,
  browser,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await keysCall(page, "make");
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
  });
  const fresh = await context.newPage();
  await fresh.addInitScript(
    ([key]) => localStorage.setItem(key, "accounts"),
    [FLAGS_KEY],
  );
  await reach(fresh, w);
  await open(fresh, "/#sign-in=ada%40example.org");
  await pressNow(fresh, "Sign in", "Send code");
  const code = dialog(fresh, "Check your email");
  await expect(code).toBeVisible();
  await code.getByLabel("Code").fill((await lastCode(w))!);
  const start = dialog(fresh, "Add this device");
  const held = async (times: number) => {
    for (let i = 0; i < times; i++) {
      await fresh.keyboard.down("Enter");
      await fresh.waitForTimeout(33);
    }
  };
  while (!(await start.isVisible())) await held(1);
  await held(35);
  await fresh.keyboard.up("Enter");
  await expect(start).toBeVisible();
  await context.close();
});

test("no connection as the keys arrive: the writer can leave, and nothing is stored later", async ({
  page,
  browser,
}) => {
  const { fresh } = await two(page, browser);
  const digits = await begin(page, fresh);
  const lost = (route: { abort(): Promise<void> }) => route.abort();
  await fresh.route("**/api/account", lost);
  await type(page, digits);
  await press(fresh, "One moment", "Close");
  await expect(fresh.getByRole("dialog")).toHaveCount(0);
  await fresh.unroute("**/api/account", lost);
  await fresh.waitForTimeout(3000);
  expect(await keysCall(fresh, "check")).toMatchObject({ keys: "needed" });
  await fresh.context().close();
});

test("another tab got the keys meanwhile: it isn't called not added", async ({
  page,
  browser,
}) => {
  const { fresh, code } = await two(page, browser);
  await fresh.clock.install();
  await press(fresh, "Add this device", "Add this device");
  await says(fresh, DIGITS);
  expect(await keysCall(fresh, "open", code)).toMatchObject({ keys: "ready" });
  await fresh.clock.fastForward("10:01");
  await says(fresh, "This device is added");
  await fresh.context().close();
});

test("somebody else signs in meanwhile and has keys: this device isn't called added", async ({
  page,
  browser,
}) => {
  const { w, fresh } = await two(page, browser);
  // What it hears next comes after all of it.
  let go = () => {};
  const held = new Promise<void>((done) => (go = done));
  await fresh.route("**/api/account/pairing/*", async (route) => {
    await held;
    await route.fallback();
  });
  await press(fresh, "Add this device", "Add this device");
  await says(fresh, DIGITS);
  const other = await fresh.context().newPage();
  await reach(other, w);
  await open(other);
  await other.evaluate(async () => {
    const path = "/src/platform/account/account.ts";
    await (await import(/* @vite-ignore */ path)).signOut();
  });
  await w.invite("bob@example.org");
  await signIn(other, w, "bob@example.org");
  await notNow(other);
  await keysCall(other, "make");
  await fresh.bringToFront();
  go();
  await says(fresh, "Not added");
  await fresh.context().close();
});

test("a message is altered on the way: even the right digits add nothing", async ({
  page,
  browser,
}) => {
  const { w, fresh } = await two(page, browser);
  await press(fresh, "Add this device", "Add this device");
  const first = () =>
    w.db.prepare("SELECT message_1 AS m FROM pairing").first<{ m: string }>();
  await expect.poll(async () => (await first())?.m, SOON).toBeTruthy();
  const { m } = (await first())!;
  await w.db
    .prepare("UPDATE pairing SET message_1 = ?1")
    .bind(m.slice(0, -1) + (m.endsWith("0") ? "1" : "0"))
    .run();
  const digits = await shown(fresh);
  await addAnother(page);
  await knows(page);
  // The last byte is of the name: the digits no longer count for it.
  await type(page, digits);
  await expect(page.getByRole("alert")).toContainText("2 tries left.", SOON);
  await press(page, FIELD, "Cancel");
  await press(fresh, DIGITS, "Cancel");
  await expect(account(fresh)).toHaveText("AadaNot added yet");
  await fresh.context().close();
});

test("the time is over once the digits were right: it isn't said that no device was added", async ({
  page,
  browser,
}) => {
  const { fresh } = await two(page, browser);
  await page.clock.install();
  const digits = await begin(page, fresh);
  await page.route(/pairing\/\w+\/4$/, (route) => route.abort());
  const sent = page.waitForRequest(/pairing\/\w+\/4$/, SOON);
  await type(page, digits);
  await sent;
  await says(page, "One moment");
  await page.clock.fastForward("10:01");
  await says(page, LOOK);
  // The new one still shows its digits, and they can be typed once more.
  await page.unroute(/pairing\/\w+\/4$/);
  await says(fresh, DIGITS);
  expect(await shown(fresh)).toBe(digits);
  await press(page, LOOK, "Start again");
  await knows(page);
  await expect(field(page)).toHaveValue("");
  await type(page, digits);
  await says(fresh, "This device is added");
  await says(page, ADDED);
  await fresh.context().close();
});

test("the digits count as they were when Add was pressed", async ({
  page,
  browser,
}) => {
  const { fresh } = await two(page, browser);
  const digits = await begin(page, fresh);
  await field(page).fill(digits);
  await readIt(page);
  await field(page).evaluate((input: HTMLInputElement) => {
    input.form!.requestSubmit();
    const set = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    set.call(input, "999999");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await says(page, ADDED);
  await fresh.context().close();
});

for (const side of ["new", "other"] as const)
  test(`started twice at once on the ${side} device: only one goes on, and the first is silent`, async ({
    page,
    browser,
  }) => {
    const { fresh } = await two(page, browser);
    await begin(page, fresh);
    const [one, other] = side === "new" ? [fresh, page] : [page, fresh];
    // Its own end: the other one gives up.
    await press(other, side === "new" ? FIELD : DIGITS, "Cancel");
    const ended = side === "new" ? "Not added" : LOOK;
    await says(one, ended);
    await readIt(one);
    const begun: string[] = [];
    one.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (/pairing$/.test(pathname)) begun.push(request.method());
    });
    await dialog(one, ended)
      .getByRole("button", { name: "Start again" })
      .evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
    const waits = side === "new" ? DIGITS : FIELD;
    await says(one, waits);
    await one.waitForTimeout(1500);
    await expect(dialog(one, waits)).toBeVisible();
    expect(begun.length).toBe(1);
    await fresh.context().close();
  });
