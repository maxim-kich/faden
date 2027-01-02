import {
  account,
  ADA,
  another,
  dialog,
  invited,
  keysCall,
  lastCode,
  open,
  press,
  pressRead,
  showKey,
  signInLater,
} from "./accounts";
import { test, expect, type Page } from "./test";
import { settle } from "./helpers";

// The windows with a field over a phone's keyboard, which leaves them about
// half the screen: all of the window scrolls, and the field is in view.
test.use({ flags: "accounts" });
test.setTimeout(90_000);
const PHONE = { width: 412, height: 856 };
const ABOVE = 356;

/** Shows or hides the keyboard: what can be seen shrinks, the page's layout
 *  doesn't. */
async function keyboard(page: Page, height = ABOVE) {
  await page.evaluate((height) => {
    const seen = window.visualViewport!;
    Object.defineProperty(seen, "height", {
      configurable: true,
      get: () => height,
    });
    seen.dispatchEvent(new Event("resize"));
  }, height);
  await settle(page);
}
/** Whether an element is all in what can be seen of the window. */
const inView = (page: Page, title: string, name: string) =>
  dialog(page, title).evaluate((panel, name) => {
    const found = [...panel.querySelectorAll("label, button, h2, input")].find(
      (one) =>
        name ? one.textContent === name : one === document.activeElement,
    )!;
    const own = found.getBoundingClientRect();
    const all = panel.getBoundingClientRect();
    return own.top >= all.top - 1 && own.bottom <= all.bottom + 1;
  }, name);
const scroll = (page: Page, title: string, to: "start" | "end") =>
  dialog(page, title).evaluate(
    (panel, to) => void (panel.scrollTop = to === "end" ? 9999 : 0),
    to,
  );

/** With the keyboard up the field and its label are in view, and all else can
 *  be scrolled to. Without it all is as before. */
async function scrolls(
  page: Page,
  title: string,
  label: string,
  button: string,
) {
  const window = dialog(page, title);
  const field = window.getByLabel(label, { exact: true });
  await field.focus();
  // It grows a little as it opens.
  await expect
    .poll(() => window.evaluate((panel) => panel.getAnimations().length))
    .toBe(0);
  const before = await window.boundingBox();
  await keyboard(page);
  const box = (await window.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(ABOVE);
  await expect.poll(() => inView(page, title, "")).toBe(true);
  expect(await inView(page, title, label)).toBe(true);
  // Nothing inside scrolls by itself.
  expect(
    await window
      .locator(".panel-body")
      .evaluate((body) => body.scrollHeight - body.clientHeight),
  ).toBeLessThanOrEqual(1);
  await scroll(page, title, "start");
  expect(await inView(page, title, title)).toBe(true);
  const photo = window.locator(".waitlist-art");
  if (await photo.count())
    expect((await photo.boundingBox())!.y).toBeGreaterThanOrEqual(box.y);
  await scroll(page, title, "end");
  expect(await inView(page, title, button)).toBe(true);
  // Typing brings the field back.
  await scroll(page, title, "start");
  await field.blur();
  await field.focus();
  await expect.poll(() => inView(page, title, "")).toBe(true);
  await keyboard(page, PHONE.height);
  expect(await window.boundingBox()).toEqual(before);
}

test("signing in and the first recovery key", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const { w } = await invited(page);
  await open(page, `/#sign-in=${ADA}`);
  await scrolls(page, "Sign in", "Email", "Send code");
  await press(page, "Sign in", "Send code");
  const code = "Check your email";
  await expect(dialog(page, code)).toBeVisible();
  await scrolls(page, code, "Code", "Sign in");
  // What went wrong is in view too.
  await keyboard(page);
  await scroll(page, code, "start");
  await page.keyboard.press("Enter");
  const wrong = dialog(page, code).getByRole("alert");
  await expect(wrong).toBeVisible();
  await expect
    .poll(async () => {
      const [all, own] = [
        await dialog(page, code).boundingBox(),
        await wrong.boundingBox(),
      ];
      return own!.y >= all!.y && own!.y + own!.height <= all!.y + all!.height;
    })
    .toBe(true);

  await dialog(page, code)
    .getByLabel("Code")
    .fill((await lastCode(w))!);
  await page.keyboard.press("Enter");
  await showKey(page);
  await press(page, "Your recovery key", "I’ve saved it");
  const last = "Type the last group";
  await expect(dialog(page, last)).toBeVisible();
  await keyboard(page, PHONE.height);
  await scrolls(page, last, "Last group", "Finish");
});

test("adding a device and using the recovery key", async ({
  page,
  browser,
}) => {
  const { w } = await invited(page);
  await signInLater(page, w);
  await keysCall(page, "make");
  await expect(account(page)).toHaveText("Aada");
  const fresh = await another(browser, w);
  await fresh.setViewportSize(PHONE);
  await expect(dialog(fresh, "Add this device")).toBeVisible();
  await account(page).click();
  await page.getByRole("menuitem", { name: "Devices" }).click();
  await pressRead(fresh, "Add this device", "Add this device");
  await pressRead(page, "Your devices", "Add a device");
  const digits = "Add a device";
  await expect(dialog(page, digits)).toContainText("The new device calls", {
    timeout: 20_000,
  });
  await page.setViewportSize(PHONE);
  await scrolls(page, digits, "Six digits", "Add");

  await fresh.keyboard.press("Escape");
  await expect(fresh.getByRole("dialog")).toHaveCount(0);
  await fresh.getByRole("button", { name: "Show files", exact: true }).click();
  await account(fresh).click();
  await fresh.getByRole("menuitem", { name: "Add this device" }).click();
  await pressRead(fresh, "Add this device", "Use your recovery key");
  const key = "Use your recovery key";
  await expect(dialog(fresh, key)).toBeVisible();
  await scrolls(fresh, key, "Recovery key", "Open my writing");
  await fresh.context().close();
});

test.describe("the waitlist, as it is today", () => {
  test.use({ flags: "" });
  for (const [name, size] of [
    ["on a phone", PHONE],
    ["beside its photo", { width: 800, height: 856 }],
  ] as const)
    test(name, async ({ page }) => {
      await page.setViewportSize(size);
      await open(page);
      if (size.width < 760)
        await page
          .getByRole("button", { name: "Show files", exact: true })
          .click();
      await account(page).click();
      const title = "Accounts are coming";
      await expect(dialog(page, title)).toBeVisible();
      for (const label of ["Email", "First name"])
        await scrolls(page, title, label, "Join the waitlist");
    });
});
