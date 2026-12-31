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
  signInLater,
} from "./accounts";
import { test, expect, type Browser, type Page, type Route } from "./test";

// The recovery key opens the writing on a new device, with the server's own
// code answering.
test.use({ flags: "accounts" });
test.setTimeout(60_000);

const WINDOW = "Use your recovery key";
/** A device with keys, and a new one that asks to be added. */
async function two(page: Page, browser: Browser) {
  const { w } = await invited(page);
  await signInLater(page, w);
  const code: string = await keysCall(page, "make");
  const fresh = await another(browser, w);
  await expect(dialog(fresh, "Add this device")).toContainText(
    "No such device at hand? Use your recovery key.",
  );
  return { w, fresh, code };
}
const field = (page: Page) =>
  dialog(page, WINDOW).getByLabel("Recovery key", { exact: true });
async function use(page: Page, typed: string) {
  await field(page).fill(typed);
  await press(page, WINDOW, "Open my writing");
}

/** Whether anything of the key is in `sent`: all of it or a part, whatever is
 *  between its groups. */
function leaks(sent: string, code: string) {
  const groups = code.split("-");
  const plain = decodeURIComponent(sent.replace(/%(?![0-9a-f]{2})/gi, "%25"))
    .replaceAll("+", " ")
    .toUpperCase();
  const words = plain.split(/[^0-9A-Z]+/);
  const joined = words.join("");
  return groups.some(
    (group, i) =>
      words.includes(group) ||
      (i > 0 && joined.includes(groups[i - 1] + group)),
  );
}

test("what looks for a leak finds one", () => {
  const code = "5AXR-JCVF-T5KJ-KKF1-JVGB-Q3VF-A021";
  const spaced = code.replaceAll("-", " ");
  for (const part of [
    code,
    spaced,
    code.replaceAll("-", ""),
    code.toLowerCase(),
    "jvgb",
    "T5KJKKF1",
  ])
    for (const sent of [
      `https://faden.test/api/account?k=${encodeURIComponent(part)}`,
      `https://faden.test/api/account?k=${part.replaceAll(" ", "+")}&x=1`,
      `https://faden.test/api/account {"typed":"${part}"}`,
    ])
      expect(leaks(sent, code), sent).toBe(true);
  expect(leaks('https://faden.test/api/account {"set":"5a"}', code)).toBe(
    false,
  );
});

test("the recovery key adds a device, with the keyboard, and typing mistakes are told", async ({
  page,
  browser,
}) => {
  const { fresh, code } = await two(page, browser);
  const sent: string[] = [];
  fresh.on("request", (request) =>
    sent.push(
      [
        request.url(),
        ...Object.values(request.headers()),
        request.postData() ?? "",
      ].join(" "),
    ),
  );
  await fresh.waitForTimeout(1000);
  await fresh.keyboard.press("Tab");
  await expect(
    dialog(fresh, "Add this device").getByRole("button", { name: WINDOW }),
  ).toBeFocused();
  await fresh.keyboard.press("Enter");
  await expect(field(fresh)).toBeFocused();
  await expect(field(fresh)).toHaveAttribute("autocomplete", "off");
  await expect(field(fresh)).toHaveAttribute("spellcheck", "false");

  const alert = fresh.getByRole("alert");
  const last = code.at(-1)!;
  for (const [typed, words] of [
    [code.slice(5), "4 characters are missing."],
    [code.slice(0, -1), "1 character is missing."],
    [`${code}A`, "1 character too many."],
    [`${code} ${code.slice(0, 4)}`, "4 characters too many."],
    [
      `${code.slice(0, -1)}U`,
      "A recovery key has only letters and digits, and never a U.",
    ],
    [
      code.slice(0, -1) + (last === "7" ? "8" : "7"),
      "There’s a typing mistake. Compare each group with your copy.",
    ],
  ]) {
    await field(fresh).fill(typed);
    await fresh.keyboard.press("Enter");
    await expect(alert).toHaveText(words);
    await expect(field(fresh)).toBeFocused();
  }
  expect(sent).toEqual([]);

  await field(fresh).fill(code.toLowerCase().replaceAll("-", " "));
  await fresh.keyboard.press("Enter");
  const opened = dialog(fresh, "This device is added");
  await expect(opened).toContainText(
    "Your recovery key stays the same. Keep it.",
  );
  await press(fresh, "This device is added", "OK");
  await expect(account(fresh)).toHaveText("Aada");
  await expect(account(fresh)).toBeFocused();
  for (const device of [page, fresh])
    expect(await keysCall(device, "check")).toMatchObject({ keys: "ready" });
  // Nothing of the key was sent.
  expect(sent.join("\n")).toContain("/api/account");
  expect(leaks(sent.join("\n"), code)).toBe(false);
  await fresh.context().close();
});

test("a key that doesn't open it, no server, and a browser that can't keep the keys", async ({
  page,
  browser,
}) => {
  const { fresh, code } = await two(page, browser);
  await pressRead(fresh, "Add this device", WINDOW);
  // Made for another account, or an older one: it is whole, and opens nothing.
  const other = await page.evaluate(async () => {
    const path = "/src/keys/index.ts";
    const keys = await import(/* @vite-ignore */ path);
    return (await keys.makeRecovery(await keys.makeAccountKey(), null)).code;
  });
  await use(fresh, other);
  await expect(dialog(fresh, "This key doesn’t open it")).toContainText(
    "If you have several, try each of them.",
  );
  await expect(dialog(fresh, "This key doesn’t open it")).toContainText(
    "Signed in as ada@example.org",
  );
  await press(fresh, "This key doesn’t open it", "Try again");
  await expect(field(fresh)).toHaveValue(other);
  await expect(field(fresh)).toBeFocused();

  const alert = fresh.getByRole("alert");
  const lost = (route: { abort(): Promise<void> }) => route.abort();
  await fresh.route("**/api/account", lost);
  await use(fresh, code);
  await expect(alert).toHaveText(
    "We can’t reach our server. Try again when you’re online.",
  );
  await fresh.unroute("**/api/account", lost);
  await fresh.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await press(fresh, WINDOW, "Open my writing");
  await expect(alert).toContainText(
    "This browser can’t keep your keys, so this device wasn’t added.",
  );
  await press(fresh, WINDOW, "Cancel");
  await expect(fresh.getByRole("dialog")).toHaveCount(0);
  await expect(account(fresh)).toHaveText("AadaNot added yet");
  await expect(account(fresh)).toBeFocused();
  await fresh.context().close();
});

test("another device makes a newer key at that moment: that is said, and this one is added", async ({
  page,
  browser,
}) => {
  const { fresh, code } = await two(page, browser);
  await pressRead(fresh, "Add this device", WINDOW);
  // After the key was opened, and before it is looked at once more.
  let asked = 0;
  await fresh.route("**/api/account", async (route) => {
    if (++asked === 2) await keysCall(page, "make");
    await route.fallback();
  });
  await use(fresh, code);
  await pressRead(fresh, "There is a newer key", "OK");
  const added = dialog(fresh, "This device is added");
  await expect(added).toContainText("It can now open your writing.");
  await expect(added).not.toContainText("stays the same");
  await press(fresh, "This device is added", "OK");
  await expect(fresh.getByRole("dialog")).toHaveCount(0);
  await expect(account(fresh)).toHaveText("Aada");
  await fresh.context().close();
});

test("the server has no keys any more: the first ones are made", async ({
  page,
  browser,
}) => {
  const { w, fresh, code } = await two(page, browser);
  await pressRead(fresh, "Add this device", WINDOW);
  await w.db
    .prepare(
      "UPDATE account SET key_set = NULL, recovery = NULL, recovery_number = NULL, proof_hash = NULL",
    )
    .run();
  await use(fresh, code);
  await expect(dialog(fresh, "Locked before it leaves")).toBeVisible();
  await fresh.context().close();
});

test("the whole key is seen on one line on narrow phones", async ({
  page,
  browser,
}) => {
  const { fresh, code } = await two(page, browser);
  await pressRead(fresh, "Add this device", WINDOW);
  await field(fresh).fill(code.replaceAll("-", " "));
  for (const width of [320, 360, 375, 390, 430, 1280]) {
    await fresh.setViewportSize({ width, height: 640 });
    await expect
      .poll(() =>
        field(fresh).evaluate(
          (its: HTMLInputElement) => its.scrollWidth - its.clientWidth,
        ),
      )
      .toBeLessThanOrEqual(0);
  }
  await fresh.context().close();
});

test("the fifth time in a row that it wasn't added, the recovery key is offered first", async ({
  page,
  browser,
}) => {
  const { fresh } = await two(page, browser);
  await pressRead(fresh, "Add this device", "Add this device");
  await expect(dialog(fresh, "Go to your other device")).toBeVisible();
  await fresh.clock.install();
  for (let time = 1; time <= 5; time++) {
    await expect(dialog(fresh, "Go to your other device")).toBeVisible();
    await fresh.clock.fastForward("10:01");
    if (time === 5) break;
    await expect(
      dialog(fresh, "Ten minutes are over").getByRole("button", {
        name: WINDOW,
      }),
    ).toBeVisible();
    await pressRead(fresh, "Ten minutes are over", "Start again");
  }
  await expect(dialog(fresh, "Not added again")).toContainText(
    "That was the fifth time.",
  );
  // From here on it counts anew.
  await pressRead(fresh, "Not added again", "Start again");
  await expect(dialog(fresh, "Go to your other device")).toBeVisible();
  await fresh.clock.fastForward("10:01");
  await expect(dialog(fresh, "Ten minutes are over")).toBeVisible();
  await pressRead(fresh, "Ten minutes are over", WINDOW);
  await expect(field(fresh)).toBeFocused();
  await fresh.context().close();
});

test("this device's own first key was refused, and the valid one is typed: it is added, and nothing calls that key invalid", async ({
  page,
  browser,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await page.route("**/api/account/keys", (route) => route.abort());
  await keysCall(page, "make");
  const phone = await another(browser, w);
  const valid: string = await keysCall(phone, "make");
  await phone.context().close();
  await page.unroute("**/api/account/keys");
  // Not told yet: nothing opens by itself over a menu or a window.
  await account(page).click();
  expect(await keysCall(page, "check")).toMatchObject({
    keys: "needed",
    notice: "refused",
  });
  await page.getByRole("menuitem", { name: "Add this device" }).click();
  await pressRead(page, "Add this device", WINDOW);
  await use(page, valid);
  await expect(dialog(page, "This device is added")).toContainText(
    "Your recovery key stays the same. Keep it.",
  );
  await press(page, "This device is added", "OK");
  await page.waitForTimeout(5000);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("this browser has made a newer key itself: that one is to be kept, and the typed one not", async ({
  page,
  browser,
}) => {
  const { w, fresh, code } = await two(page, browser);
  await pressRead(fresh, "Add this device", WINDOW);
  await expect(field(fresh)).toBeVisible();
  // Another tab opens the keys, and its new one can't be sent yet.
  const tab = await fresh.context().newPage();
  await reach(tab, w);
  await open(tab);
  await keysCall(tab, "open", code);
  const keys = "**/api/account/keys";
  for (const one of [tab, fresh])
    await one.route(keys, (route) => route.abort());
  // This tab tries to send it once too, and then not for a minute.
  const tried = fresh.waitForEvent("requestfailed", (one) =>
    one.url().endsWith("/api/account/keys"),
  );
  const next: string = await keysCall(tab, "make");
  await tried;
  await fresh.bringToFront();
  await fresh.unroute(keys);

  await field(fresh).fill(code);
  await press(fresh, WINDOW, "Open my writing");
  const own = dialog(fresh, "You already have a newer key");
  await expect(own.locator("p")).toHaveText([
    "You made it on this device, and it works. It is number 2. Keep it.",
    "The key you just typed no longer works. Destroy it.",
  ]);
  expect(await keysCall(page, "open", code)).toEqual({ is: "cannot-open" });
  expect(await keysCall(page, "open", next)).toMatchObject({ keys: "ready" });
  await pressRead(fresh, "You already have a newer key", "OK");
  const added = dialog(fresh, "This device is added");
  await expect(added).toContainText("It can now open your writing.");
  await expect(added).not.toContainText("Keep it");
  await press(fresh, "This device is added", "OK");
  // Nor is it said once more that it works.
  await fresh.waitForTimeout(5000);
  await expect(fresh.getByRole("dialog")).toHaveCount(0);
  await fresh.context().close();
});

test("the whole file is pasted, or the key in quotes", async ({
  page,
  browser,
}) => {
  const { fresh, code } = await two(page, browser);
  await pressRead(fresh, "Add this device", WINDOW);
  // Firefox gives a page's own paste event no text.
  await field(fresh).evaluate(
    (input, text) =>
      input.dispatchEvent(
        Object.assign(new Event("paste", { bubbles: true, cancelable: true }), {
          clipboardData: { getData: () => text },
        }),
      ),
    `Faden recovery key\n\n${code}\n\nNumber 1\n31 December 2026`,
  );
  await expect(field(fresh)).toHaveValue(code);
  // With the browser's own clipboard.
  await field(fresh).fill(`“${code}”`);
  for (const key of ["a", "x", "v"])
    await field(fresh).press(`ControlOrMeta+${key}`);
  await expect(field(fresh)).toHaveValue(code);
  await press(fresh, WINDOW, "Open my writing");
  await expect(dialog(fresh, "This device is added")).toBeVisible();
  await fresh.context().close();
});

test("a server that is busy, and what is kept here being another Faden's or damaged: never the key's fault", async ({
  page,
  browser,
}) => {
  const { fresh, code } = await two(page, browser);
  await pressRead(fresh, "Add this device", WINDOW);
  const alert = fresh.getByRole("alert");
  for (const [status, error] of [
    [503, "not-available"],
    [429, "wait"],
  ] as const) {
    const busy = (route: Route) => route.fulfill({ status, json: { error } });
    await fresh.route("**/api/account", busy);
    await use(fresh, code);
    await expect(alert).toHaveText("That didn’t work. Try again later.");
    await fresh.unroute("**/api/account", busy);
  }
  for (const [format, words] of [
    [2, "A newer Faden signed in here. Reload the page to update."],
    [0, "Your sign-in on this device can’t be read."],
  ] as const) {
    await fresh.evaluate(
      (format) =>
        new Promise<void>((done) => {
          const opening = indexedDB.open("faden-account");
          opening.onsuccess = () => {
            const db = opening.result;
            const tx = db.transaction("kept", "readwrite");
            tx.objectStore("kept").put({ format }, "session");
            tx.oncomplete = () => {
              db.close();
              done();
            };
          };
        }),
      format,
    );
    await use(fresh, code);
    await expect(alert).toHaveText(words);
  }
  await fresh.context().close();
});
