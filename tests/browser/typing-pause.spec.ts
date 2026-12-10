// Typing is turned into Markdown and saved once the writer pauses
// (src/core/pause.ts). What reads the text, or ends the page, before then
// gets it at once: nothing typed is lost.
import { test, expect, type Page } from "./test";
import { savedWorkspace } from "./helpers";

const writing = (page: Page) =>
  page.getByRole("textbox", { name: "Document text" });
const status = (page: Page) => page.locator(".save-indicator");
/** The stored text of the file with this title. */
const stored = async (page: Page, title = "Untitled") =>
  (await savedWorkspace(page))?.docs.find(
    (d: { title: string }) => d.title === title,
  )?.markdown ?? "";

/**
 * Opens the app with its timers stopped, once it has saved: typing then
 * waits for a pause that never comes, until the test lets time go on.
 */
async function openWithTimeStopped(page: Page) {
  await page.clock.install();
  await page.goto("/");
  await expect(writing(page)).toBeVisible();
  await expect(status(page)).toHaveText("Saved");
  await page.clock.pauseAt(new Date(Date.now() + 1000));
}

/** Types at the end of the open file, and checks that it waits. */
async function typeWaiting(page: Page, text: string, title?: string) {
  await writing(page).click();
  await page.keyboard.type(text);
  await expect(writing(page)).toContainText(text);
  await expect(status(page)).toHaveText("Saving…");
  expect(await stored(page, title)).not.toContain(text);
}

test("a reload just after typing warns first, and staying saves the text", async ({
  page,
}) => {
  await openWithTimeStopped(page);
  await typeWaiting(page, "Kept across a reload.");
  // The text isn't saved yet: the browser asks before leaving, and its
  // save starts as it asks. The writer stays.
  const warned = page.waitForEvent("dialog").then(async (dialog) => {
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
  });
  // Leaving ends the evaluation.
  const reload = page.evaluate(() => location.reload()).catch(() => {});
  await warned;
  await reload;
  // Saved with time still stopped: not by the pause.
  await expect.poll(() => stored(page)).toContain("Kept across a reload.");
  await page.clock.resume();
  await page.reload();
  await expect(writing(page)).toHaveText("Kept across a reload.");
  await expect(status(page)).toHaveText("Saved");
});

test("text typed just before switching files is kept", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page
    .getByRole("textbox", { name: "File name", exact: true })
    .fill("Second");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const title = page.getByRole("textbox", { name: "Document title" });
  await expect(title).toHaveValue("Second");
  await expect(status(page)).toHaveText("Saved");
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await typeWaiting(page, "Typed in Second.", "Second");
  await page
    .locator(".file-tree .tree-name")
    .filter({ hasText: "Untitled" })
    .click();
  await expect(title).toHaveValue("Untitled");
  // Saved with the switch, before any pause.
  await expect.poll(() => stored(page, "Second")).toContain("Typed in Second.");
  await page
    .locator(".file-tree .tree-name")
    .filter({ hasText: "Second" })
    .click();
  await expect(writing(page)).toHaveText("Typed in Second.");
});

test("text typed just before the page is hidden is saved", async ({ page }) => {
  await openWithTimeStopped(page);
  await typeWaiting(page, "Saved as the page hides.");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  // Saved at once, with time still stopped.
  await expect.poll(() => stored(page)).toContain("Saved as the page hides.");
});
