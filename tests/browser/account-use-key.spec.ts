import {
  account,
  another,
  dialog,
  invited,
  keysCall,
  press,
  signInLater,
} from "./accounts";
import { test, expect, type Browser, type Page } from "./test";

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

test("the recovery key adds a device, with the keyboard, and typing mistakes are told", async ({
  page,
  browser,
}) => {
  const { fresh, code } = await two(page, browser);
  const sent: string[] = [];
  fresh.on("request", (request) =>
    sent.push(`${request.url()} ${request.postData() ?? ""}`),
  );
  await fresh.keyboard.press("Shift+Tab");
  await expect(
    dialog(fresh, "Add this device").getByRole("button", { name: WINDOW }),
  ).toBeFocused();
  await fresh.keyboard.press("Enter");
  await expect(field(fresh)).toBeFocused();
  await expect(field(fresh)).toHaveAttribute("autocomplete", "off");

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
  const plain = sent.join("\n").toUpperCase();
  expect(plain).toContain("/API/ACCOUNT");
  for (const group of [code, code.replaceAll("-", "")])
    expect(plain).not.toContain(group);
  await fresh.context().close();
});

test("a key that doesn't open it, no server, and a browser that can't keep the keys", async ({
  page,
  browser,
}) => {
  const { fresh, code } = await two(page, browser);
  await press(fresh, "Add this device", WINDOW);
  // Made for another account, or an older one: it is whole, and opens nothing.
  const other = await page.evaluate(async () => {
    const path = "/src/keys/index.ts";
    const keys = await import(/* @vite-ignore */ path);
    return (await keys.makeRecovery(await keys.makeAccountKey(), null)).code;
  });
  await use(fresh, other);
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

test("the server has no keys any more: the first ones are made", async ({
  page,
  browser,
}) => {
  const { w, fresh, code } = await two(page, browser);
  await press(fresh, "Add this device", WINDOW);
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
  await press(fresh, "Add this device", WINDOW);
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
  await fresh.clock.install();
  await press(fresh, "Add this device", "Add this device");
  for (let time = 1; time <= 5; time++) {
    await expect(dialog(fresh, "Go to your other device")).toBeVisible();
    await fresh.clock.fastForward("10:01");
    if (time === 5) break;
    await expect(
      dialog(fresh, "Ten minutes are over").getByRole("button", {
        name: WINDOW,
      }),
    ).toBeVisible();
    await press(fresh, "Ten minutes are over", "Start again");
  }
  await expect(dialog(fresh, "Not added again")).toContainText(
    "That was the fifth time.",
  );
  await press(fresh, "Not added again", WINDOW);
  await expect(field(fresh)).toBeFocused();
  await fresh.context().close();
});
