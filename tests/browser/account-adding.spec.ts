import {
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

const says = (page: Page, window: string) =>
  expect(dialog(page, window)).toBeVisible(SOON);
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
  await account(page).click();
  await page.getByRole("menuitem", { name: "Devices" }).click();
  await press(page, "Your devices", "Add a device");
};
/** Both have pressed. Gives the digits that the new one shows. */
async function begin(page: Page, fresh: Page) {
  await press(fresh, "Add this device", "Add this device");
  await addAnother(page);
  await says(fresh, "Type these digits there");
  await says(page, "Type the six digits");
  return shown(fresh);
}
async function shown(fresh: Page) {
  const digits = dialog(fresh, "Type these digits there").getByText(
    /^\d{3} \d{3}$/,
  );
  return (await digits.textContent())!;
}
const field = (page: Page) =>
  dialog(page, "Type the six digits").getByLabel("Six digits");
async function type(page: Page, digits: string) {
  await field(page).fill(digits);
  await press(page, "Type the six digits", "Add");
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

test("a device is added, with the keyboard: the digits typed on the other one, then Yes", async ({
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
  const wait = dialog(fresh, "Go to your other device");
  await expect(wait).toContainText("signed in as ada@example.org.");
  await expect(wait.getByRole("heading")).toBeFocused();

  await addAnother(page);
  await expect(dialog(page, "Add a device")).toContainText(
    "On the new device, sign in to Faden and press Add this device.",
  );
  await says(fresh, "Type these digits there");
  await says(page, "Type the six digits");
  const digits = await shown(fresh);
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveAttribute("autocomplete", "off");
  await expect(dialog(page, "Type the six digits")).toContainText(
    /The new device calls itself \w+, \w+Account: ada@example\.org/,
  );
  await readIt(page);
  // Too few don't count.
  await page.keyboard.type("12");
  await page.keyboard.press("Enter");
  const alert = page.getByRole("alert");
  await expect(alert).toHaveText("There are six digits.");
  await page.keyboard.type(wrong(digits).replace(" ", ""));
  await expect(field(page)).toHaveValue(wrong(digits));
  await page.keyboard.press("Enter");
  await expect(alert).toHaveText(
    "Those aren’t the digits. Check what the new device shows now. 2 tries left.",
  );
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(digits);
  await page.keyboard.press("Enter");
  const added = dialog(page, `${digits} was added`);
  await expect(added).toBeVisible(SOON);
  // Not closed by a key that was still pressed.
  await page.keyboard.press("Enter");
  await expect(added).toBeVisible();
  await expect(field(page)).toHaveCount(0);

  const question = dialog(fresh, `Was ${digits} added?`);
  await expect(question).toBeVisible(SOON);
  await expect(question.getByRole("button")).toHaveText([
    "Yes",
    "No, stop",
    "",
  ]);
  await expect(question.getByRole("heading")).toBeFocused();
  await fresh.keyboard.press("Enter");
  await expect(question).toBeVisible();
  await readIt(fresh);
  await fresh.keyboard.press("Tab");
  await expect(question.getByRole("button", { name: "Yes" })).toBeFocused();
  await fresh.keyboard.press("Enter");
  await says(fresh, "This device is added");
  await press(fresh, "This device is added", "OK");
  await expect(account(fresh)).toHaveText("Aada");
  await expect(account(fresh)).toBeFocused();
  await press(page, `${digits} was added`, "Done");
  await expect(account(page)).toBeFocused();
  expect(await keysCall(fresh, "check")).toMatchObject({ keys: "ready" });
  await fresh.context().close();
});

test("No, and once more: the digits are new, and the old ones count for nothing", async ({
  page,
  browser,
}) => {
  const { fresh } = await two(page, browser);
  const first = await begin(page, fresh);
  await type(page, first);
  await says(page, `${first} was added`);
  await says(fresh, `Was ${first} added?`);
  await press(fresh, `Was ${first} added?`, "No, stop");
  await expect(dialog(fresh, "Not added")).toContainText(
    "If the other one still says “added”, that was for the old digits.",
  );
  await expect(account(fresh)).toHaveText("AadaNot added yet");
  await press(fresh, "Not added", "Start again");
  await says(fresh, "Go to your other device");
  await press(page, `${first} was added`, "Done");
  await addAnother(page);
  await says(fresh, "Type these digits there");
  await says(page, "Type the six digits");
  await expect(field(page)).toHaveValue("");
  const second = await shown(fresh);
  await type(page, second);
  await says(fresh, `Was ${second} added?`);
  await press(fresh, `Was ${second} added?`, "Yes");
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
  await expect(page.getByRole("alert")).toContainText("2 tries left.");
  await type(page, wrong(digits));
  await expect(page.getByRole("alert")).toContainText("1 try left.");
  await type(page, wrong(digits));
  await expect(dialog(page, "Not added")).toContainText(
    "The digits were wrong three times.",
  );
  await says(fresh, "Not added");

  await press(fresh, "Not added", "Start again");
  await press(page, "Not added", "Start again");
  await says(page, "Type the six digits");
  await says(fresh, "Type these digits there");
  await press(fresh, "Type these digits there", "Cancel");
  await expect(fresh.getByRole("dialog")).toHaveCount(0);
  await says(page, "Look at the new device");
  await press(page, "Look at the new device", "Start again");
  await says(page, "Add a device");
  // Closed, it asks for nothing more.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(account(page)).toBeFocused();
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
  await expect(dialog(page, "Ten minutes are over")).toContainText(
    "No device was added.",
  );
  await expect(dialog(fresh, "Ten minutes are over")).toContainText(
    "This device wasn’t added, and the digits no longer work.",
  );
  await fresh.context().close();
});

for (const side of ["new", "other"] as const)
  test(`the ${side} device is signed out meanwhile: it says so, and signs in again`, async ({
    page,
    browser,
  }) => {
    const { w, fresh } = await two(page, browser);
    await begin(page, fresh);
    await signOutOnServer(w, side === "new" ? "last" : "first");
    const [one, title, words] =
      side === "new"
        ? [fresh, "Not added", "was signed out, so it wasn’t added."]
        : [page, "Look at the new device", "so it can’t add another one now."];
    await expect(dialog(one, title)).toContainText(words, SOON);
    await press(one, title, "Sign in again");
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
  await type(page, digits);
  await says(fresh, `Was ${digits} added?`);
  await fresh.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await press(fresh, `Was ${digits} added?`, "Yes");
  await expect(dialog(fresh, "Not added")).toContainText(
    "This browser can’t keep your keys, so this device wasn’t added.",
  );
  await fresh.context().close();
});

test("it ends as the keys are being stored: what is said is what is true", async ({
  page,
  browser,
}) => {
  const { fresh, code } = await two(page, browser);
  const digits = await begin(page, fresh);
  await type(page, digits);
  await says(fresh, `Was ${digits} added?`);
  let held = 0;
  let answer = () => {};
  const slow = new Promise<void>((done) => (answer = done));
  await fresh.route("**/api/account", async (route) => {
    if (route.request().method() === "GET" && !held++) await slow;
    await route.fallback();
  });
  await press(fresh, `Was ${digits} added?`, "Yes");
  const moment = dialog(fresh, "One moment");
  await expect(moment).toBeVisible();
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
  await account(page).click();
  await page.getByRole("menuitem", { name: "Devices" }).click();
  const list = dialog(page, "Your devices");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByRole("button", { name: "Add a device" })).toHaveCount(
    0,
  );
  await press(page, "Your devices", "Done");
  await page.route("**/api/account/keys", (route) => route.abort());
  await keysCall(page, "make");
  await addAnother(page);
  await expect(dialog(page, "Not possible yet")).toContainText(
    "Our server hasn’t confirmed this device’s keys yet.",
  );
  await press(page, "Not possible yet", "OK");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

/** The middle of a button. */
async function middle(page: Page, window: string, button: string) {
  const box = await dialog(page, window)
    .getByRole("button", { name: button, exact: true })
    .boundingBox();
  return [box!.x + box!.width / 2, box!.y + box!.height / 2] as const;
}

for (const width of [1280, 390])
  test(`the question comes under a finger that is on Cancel, ${width} pixels wide: that never adds the device`, async ({
    page,
    browser,
  }) => {
    const { fresh } = await two(page, browser);
    await fresh.setViewportSize({ width, height: 720 });
    const digits = await begin(page, fresh);
    const cancel = await middle(fresh, "Type these digits there", "Cancel");
    // Whatever stands there is pressed as the question comes, and then Yes.
    await fresh.evaluate((at) => {
      const clicked: string[] = [];
      Object.assign(window, { clicked });
      let since = 0;
      const press = () => {
        const yes = [...document.querySelectorAll("button")].find(
          (button) => button.textContent === "Yes",
        );
        if (!yes) return;
        const under = document.elementFromPoint(...at)?.closest("button");
        if (!since) clicked.push(under?.textContent ?? "nothing", "Yes");
        since ||= performance.now();
        under?.click();
        yes.click();
      };
      // For 300 ms, and no more if the page stood still for longer.
      const again = () => {
        if (performance.now() - since > 300) return;
        press();
        requestAnimationFrame(again);
      };
      const coming = new MutationObserver(() => {
        press();
        if (!since) return;
        coming.disconnect();
        requestAnimationFrame(again);
      });
      coming.observe(document, { childList: true, subtree: true });
    }, cancel);
    await type(page, digits);
    const question = `Was ${digits} added?`;
    await says(fresh, question);
    await expect
      .poll(() =>
        fresh.evaluate(() => (window as { clicked?: string[] }).clicked),
      )
      // On a phone the buttons stand elsewhere, as the window's height changes.
      .toEqual([width < 640 ? "nothing" : "No, stop", "Yes"]);
    await readIt(fresh);
    await expect(
      dialog(fresh, question).getByRole("button", { name: "Yes" }),
    ).toBeEnabled();
    // And once it can have been read, it stops.
    if (width < 640) await press(fresh, question, "No, stop");
    else await fresh.mouse.click(...cancel);
    await says(fresh, "Not added");
    expect(await keysCall(fresh, "check")).toMatchObject({ keys: "needed" });
    await fresh.context().close();
  });

test("a double-click doesn't press what comes under it", async ({
  page,
  browser,
}) => {
  const { fresh } = await two(page, browser);
  // The second click is made in the page, as soon as something else is there.
  const cancels = await tooSoon(fresh, "Go to your other device");
  await press(fresh, "Add this device", "Add this device");
  await cancels();
  await says(fresh, "Go to your other device");
  await addAnother(page);
  await says(page, "Type the six digits");
  const digits = await shown(fresh);
  const closes = await tooSoon(page, `${digits} was added`);
  await type(page, digits);
  await closes();
  await expect(page.getByRole("dialog", { name: "was added" })).toBeVisible(
    SOON,
  );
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

test("no connection after Yes: the writer can leave, and nothing is stored later", async ({
  page,
  browser,
}) => {
  const { fresh } = await two(page, browser);
  const digits = await begin(page, fresh);
  await type(page, digits);
  const lost = (route: { abort(): Promise<void> }) => route.abort();
  await fresh.route("**/api/account", lost);
  await press(fresh, `Was ${digits} added?`, "Yes");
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
  await says(fresh, "Go to your other device");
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
  await says(fresh, "Go to your other device");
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
  await expect(dialog(fresh, "Not added")).toContainText(
    "Your sign-in or your keys changed in the meantime.",
  );
  await fresh.context().close();
});

test("a message is altered on the way: neither device blames its sign-in", async ({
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
  await addAnother(page);
  await expect(dialog(page, "Not added")).toContainText(
    "Start again on both devices.",
    SOON,
  );
  for (const one of [page, fresh]) {
    await says(one, "Not added");
    await expect(dialog(one, "Not added")).not.toContainText("changed");
  }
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
  await type(page, digits);
  await says(page, "Please wait");
  await page.clock.fastForward("10:01");
  await says(page, "Look at the new device");
  // The new one hears of it.
  await says(fresh, "Not added");
  // The field is empty again.
  await press(page, "Look at the new device", "Start again");
  await says(page, "Add a device");
  await press(fresh, "Not added", "Start again");
  await says(page, "Type the six digits");
  await expect(field(page)).toHaveValue("");
  await fresh.context().close();
});

test("what was checked is named, whatever is in the field by then", async ({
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
  await says(page, `${digits} was added`);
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
    await press(
      other,
      side === "new" ? "Type the six digits" : "Type these digits there",
      "Cancel",
    );
    const ended = side === "new" ? "Not added" : "Look at the new device";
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
    const waits = side === "new" ? "Go to your other device" : "Add a device";
    await says(one, waits);
    await one.waitForTimeout(1500);
    await expect(dialog(one, waits)).toBeVisible();
    expect(begun.length).toBe(1);
    await fresh.context().close();
  });
