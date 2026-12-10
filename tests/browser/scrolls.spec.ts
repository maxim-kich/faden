// Scrolls: the Settings switch, and the words that follow it.
import { test, expect, type Page } from "./test";
import { savedWorkspace } from "./helpers";

async function start(page: Page) {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
}
async function scrollsSwitch(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  return dialog.getByRole("switch", { name: "Open folders as Scrolls" });
}
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

test.describe("with the flag on", () => {
  test.use({ flags: "scrolls" });

  test("the switch makes the screen say Scroll, after a reload too, and folder again when off", async ({
    page,
  }) => {
    await start(page);
    await button(page, "New folder").click();
    await page
      .getByRole("textbox", { name: "Folder name", exact: true })
      .fill("Book");
    await button(page, "Create").click();
    await expect(button(page, "Folder actions: Book")).toBeVisible();

    const on = await scrollsSwitch(page);
    await expect(on).not.toBeChecked();
    await on.click();
    await expect(on).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(button(page, "New Scroll")).toBeVisible();
    await expect(button(page, "Scroll actions: Book")).toBeVisible();
    // A dialog: its title, field and hint.
    await button(page, "New Scroll").click();
    const dialog = page.getByRole("dialog", { name: "New Scroll" });
    await expect(
      dialog.getByRole("textbox", { name: "Scroll name", exact: true }),
    ).toBeVisible();
    await expect(dialog).toContainText("New Scroll at the top level");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // Saved before the reload.
    await expect
      .poll(async () => (await savedWorkspace(page)).settings.scrolls)
      .toBe(true);
    await page.reload();
    await expect(page.locator(".tiptap")).toBeVisible();
    await expect(button(page, "Scroll actions: Book")).toBeVisible();
    await button(page, "Scroll actions: Book").click();
    await expect(
      page.getByRole("menuitem", { name: "New Scroll", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    const off = await scrollsSwitch(page);
    await expect(off).toBeChecked();
    await off.click();
    await expect(off).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(button(page, "New folder")).toBeVisible();
    await expect(button(page, "Folder actions: Book")).toBeVisible();
    await expect(button(page, "New Scroll")).toHaveCount(0);
  });
});

test("without the flag, Settings has no Scrolls switch", async ({ page }) => {
  await start(page);
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog.getByRole("switch").first()).toBeVisible();
  await expect(
    dialog.getByRole("switch", { name: "Open folders as Scrolls" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(button(page, "New folder")).toBeVisible();
});
