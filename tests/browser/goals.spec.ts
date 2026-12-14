import { test, expect, type Locator, type Page } from "./test";

const writing = (page: Page) =>
  page.getByRole("textbox", { name: "Document text" });
const wordCount = (page: Page) =>
  page.getByRole("button", { name: /Document words and target/ });
const docPanel = (page: Page) =>
  page.getByRole("dialog", { name: "This document" });
const statsButton = (page: Page) =>
  page.getByRole("button", { name: /^Writing statistics/ });
const statsPanel = (page: Page) =>
  page.getByRole("dialog", { name: "Writing statistics" });
/** Closes a panel with Esc and waits until it has gone. Until then, focus
 *  returning from it to its button would close the next panel at once. */
async function closePanel(page: Page, panel: Locator) {
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
}
const day = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

test("statistics in the sidebar, the open file's target by the word count, and a paste that doesn't count", async ({
  page,
}) => {
  test.slow();
  await page.goto("/");
  await expect(writing(page)).toBeVisible();
  await writing(page).click();
  await page.keyboard.type("One two three");
  await expect(wordCount(page)).toContainText("3 words");
  // Without a target there is no line under the count.
  await expect(wordCount(page).locator(".goals-meter")).toHaveCount(0);

  // The document panel: words, then reading time, then its target.
  await wordCount(page).click();
  await expect(docPanel(page)).toContainText("3 words");
  await expect(docPanel(page)).toContainText("About 1 min to read");
  await expect(docPanel(page)).not.toContainText("This session");
  await closePanel(page, docPanel(page));

  // Statistics: without a daily goal there is no ring, but the days show.
  await expect(statsButton(page).locator(".stats-ring")).toHaveCount(0);
  await statsButton(page).click();
  // This session comes first, titled like Today and Last 14 days.
  await expect(statsPanel(page).getByRole("heading")).toHaveText([
    "This session",
    "Today",
    "Last 14 days",
  ]);
  await expect(statsPanel(page)).toContainText(
    /^This session3 words\s*TodaySet goal\s*3 words/,
  );
  await expect(statsPanel(page)).toContainText("Last 14 days");
  await expect(statsPanel(page).locator(".goals-history > li")).toHaveCount(14);
  // Scaled to the busiest day: today's bar is full height.
  await expect(
    statsPanel(page).locator(".goals-history > li[data-today] > span").first(),
  ).toHaveAttribute("style", /height: 100%/);
  await expect(statsPanel(page)).not.toContainText("Not yet");

  await statsPanel(page).getByRole("button", { name: "Set goal" }).click();
  // No way to remove a goal that isn't set.
  await expect(
    statsPanel(page).getByRole("button", { name: "Remove goal" }),
  ).toHaveCount(0);
  await statsPanel(page).getByLabel("Words a day").fill("5");
  await statsPanel(page).getByRole("button", { name: "Save" }).click();
  await expect(statsPanel(page)).toContainText("3 of 5 words");
  await page.keyboard.press("Escape");
  await expect(statsPanel(page)).toHaveCount(0);

  const ring = statsButton(page).locator(".stats-ring circle + circle");
  await expect(ring).toBeVisible();
  await expect(ring).not.toHaveAttribute("data-met");
  await writing(page).press("End");
  await page.keyboard.type(" four five");
  // Met: the ring turns solid, and that is all.
  await expect(ring).toHaveAttribute("data-met", "true");
  // The daily goal doesn't draw a line under the word count.
  await expect(wordCount(page).locator(".goals-meter")).toHaveCount(0);

  // A paste of a long passage moves text; it isn't written today.
  await page.keyboard.press("Enter");
  // Through ProseMirror's own paste handling: Firefox ignores a synthetic
  // paste event's clipboard data.
  await writing(page).evaluate((el) =>
    (
      el as HTMLElement & {
        editor: { view: { pasteText(text: string): boolean } };
      }
    ).editor.view.pasteText(Array(300).fill("pasted").join(" ")),
  );
  await expect(wordCount(page)).toContainText("305 words");
  await statsButton(page).click();
  await expect(statsPanel(page)).toContainText("5 of 5 words");
  await expect(statsPanel(page)).toContainText("1 day meeting your goal");
  await closePanel(page, statsPanel(page));

  // One target for this document, with a deadline that asks for words a day.
  await wordCount(page).click();
  await docPanel(page).getByRole("button", { name: "Set target" }).click();
  await docPanel(page).getByLabel("Words", { exact: true }).fill("1,305");
  const deadline = new Date();
  deadline.setDate(deadline.getDate() + 9);
  await docPanel(page)
    .getByLabel(/Deadline/)
    .fill(day(deadline));
  await docPanel(page).getByRole("button", { name: "Save" }).click();
  await expect(docPanel(page)).toContainText("305 of 1,305 words");
  // Just the deadline under the bar, and Edit in place of Set target;
  // removing it is only in the edit form.
  await expect(docPanel(page).locator(".goals-note").last()).toHaveText(
    /^Deadline /,
  );
  await expect(docPanel(page)).not.toContainText("a day");
  await expect(
    docPanel(page).getByRole("button", { name: "Set target" }),
  ).toHaveCount(0);
  await expect(
    docPanel(page).getByRole("button", { name: /Remove/ }),
  ).toHaveCount(0);
  await expect(
    docPanel(page).getByRole("button", { name: "Edit" }),
  ).toBeVisible();
  await closePanel(page, docPanel(page));
  // Now the line under the count tracks the file's target.
  await expect(wordCount(page).locator(".goals-meter")).toBeVisible();

  // Goals and today's words are saved; the session starts again.
  await page.reload();
  await expect(writing(page)).toBeVisible();
  await statsButton(page).click();
  await expect(statsPanel(page)).toContainText("5 of 5 words");
  await expect(statsPanel(page)).toContainText("This session0 words");
  await closePanel(page, statsPanel(page));
  await wordCount(page).click();
  await expect(docPanel(page)).toContainText("305 of 1,305 words");
  // Removing the target, from its edit form.
  await docPanel(page).getByRole("button", { name: "Edit" }).click();
  await docPanel(page).getByRole("button", { name: "Remove target" }).click();
  await expect(
    docPanel(page).getByRole("button", { name: "Set target" }),
  ).toBeVisible();
  await closePanel(page, docPanel(page));
  await expect(wordCount(page).locator(".goals-meter")).toHaveCount(0);
  // And the daily goal, from its edit form.
  await statsButton(page).click();
  await statsPanel(page).getByRole("button", { name: "Edit goal" }).click();
  await statsPanel(page).getByRole("button", { name: "Remove goal" }).click();
  await expect(
    statsPanel(page).getByRole("button", { name: "Set goal" }),
  ).toBeVisible();
  await closePanel(page, statsPanel(page));
  await expect(statsButton(page).locator(".stats-ring")).toHaveCount(0);
});

test("at phone width, statistics open from the file sheet and the document panel from the top bar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/");
  await expect(writing(page)).toBeVisible();
  await wordCount(page).click();
  await expect(docPanel(page)).toContainText("0 words");
  let box = await docPanel(page).boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(15);
  expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Show files" }).click();
  await statsButton(page).click();
  await expect(statsPanel(page)).toBeVisible();
  box = await statsPanel(page).boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(15);
  expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  // The popover works inside the sheet.
  await statsPanel(page).getByRole("button", { name: "Set goal" }).click();
  await statsPanel(page).getByLabel("Words a day").fill("300");
  await statsPanel(page).getByRole("button", { name: "Save" }).click();
  await expect(statsPanel(page)).toContainText("0 of 300 words");
});

test("with the stone flag on, statistics show large numbers with muted words, a square progress line and bars on a hairline", async ({
  page,
}) => {
  await page.goto("/?flags=stone");
  await expect(writing(page)).toBeVisible();
  await writing(page).click();
  await page.keyboard.type("One two three");
  await expect(wordCount(page)).toContainText("3 words");

  await statsButton(page).click();
  const panel = statsPanel(page);
  await expect(panel).toHaveCSS("border-radius", "2px");
  // The number is large, what it counts muted and small beside it; read
  // aloud they are one.
  const session = panel.locator(".goals-figure").first();
  await expect(session).toHaveText("3 words");
  await expect(session).toHaveCSS("font-size", "24px");
  const muted = await panel.evaluate(
    (el) => getComputedStyle(el.querySelector("h3")!).color,
  );
  await expect(session.locator("span")).toHaveCSS("font-size", "13px");
  await expect(session.locator("span")).toHaveCSS("color", muted);
  // Titles are small spaced capitals; the action beside one is a quiet
  // text button.
  await expect(panel.locator("h3").first()).toHaveCSS("font-size", "11px");
  const setGoal = panel.getByRole("button", { name: "Set goal" });
  await expect(setGoal).toHaveCSS("color", muted);

  // The goal's line: square, on a quiet track, faint until it is met.
  await setGoal.click();
  // The field is underlined only.
  const field = panel.getByLabel("Words a day");
  await expect(field).toHaveCSS("border-top-width", "0px");
  await expect(field).toHaveCSS("border-bottom-width", "1px");
  await field.fill("5");
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel).toContainText("3 of 5 words");
  const meter = panel.locator(".goals-meter");
  await expect(meter).toHaveCSS("height", "4px");
  await expect(meter).toHaveCSS("border-radius", "1px");
  expect(
    await meter.evaluate((el) => getComputedStyle(el).backgroundColor),
  ).not.toBe("rgba(0, 0, 0, 0)");
  const fill = meter.locator("span");
  const faint = await fill.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  await closePanel(page, panel);
  await writing(page).press("End");
  await page.keyboard.type(" four five");
  await statsButton(page).click();
  await expect(panel.locator(".goals-meter")).toHaveAttribute(
    "data-met",
    "true",
  );
  const solid = await panel
    .locator(".goals-meter > span")
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(solid).not.toBe(faint);

  // The days stand on a hairline, with no box behind each.
  const days = panel.locator(".goals-history");
  await expect(days).toHaveCSS("border-bottom-width", "1px");
  await expect(days.locator("li[data-today]")).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
  await closePanel(page, panel);

  // The word count's panel: the same large number and muted word.
  await wordCount(page).click();
  const count = docPanel(page).locator(".goals-figure-large");
  await expect(count).toHaveText("5 words");
  await expect(count).toHaveCSS("font-size", "24px");
  await expect(count.locator("span")).toHaveCSS("color", muted);
  // In the target form, the deadline's label stands clear of the words'
  // field above it.
  await docPanel(page).getByRole("button", { name: "Set target" }).click();
  const above = await docPanel(page)
    .getByLabel("Words", { exact: true })
    .boundingBox();
  const label = await docPanel(page)
    .locator("label", { hasText: "Deadline" })
    .boundingBox();
  expect(label!.y - (above!.y + above!.height)).toBeGreaterThanOrEqual(12);
  // Its labels are plain and muted like the goal form's, "(optional)"
  // too; Save that can't be used yet lies flat with muted text.
  const quiet = docPanel(page).locator(".goals-form label, .goals-optional");
  await expect(quiet).toHaveCount(3);
  for (const el of await quiet.all()) {
    await expect(el).toHaveCSS("font-weight", "400");
    await expect(el).toHaveCSS("font-size", "11.5px");
    await expect(el).toHaveCSS("color", muted);
  }
  const save = docPanel(page).getByRole("button", { name: "Save" });
  await expect(save).toBeDisabled();
  await expect(save).toHaveCSS("opacity", "1");
  await expect(save).toHaveCSS("color", muted);
  await expect(save).toHaveCSS("height", "28px");
  await docPanel(page).getByLabel("Words", { exact: true }).fill("100");
  await expect(save).toBeEnabled();
  // Its color eases in.
  await expect
    .poll(() => save.evaluate((el) => getComputedStyle(el).color))
    .not.toBe(muted);
});

test("statistics split a count into number and word only with the stone flag on, on phones too", async ({
  page,
}) => {
  // Flag off: each count is one piece of text, with no muted word.
  await page.goto("/");
  await expect(writing(page)).toBeVisible();
  await statsButton(page).click();
  const session = statsPanel(page).locator(".goals-figure").first();
  await expect(session).toHaveText("0 words");
  await expect(session.locator("span")).toHaveCount(0);
  await closePanel(page, statsPanel(page));
  await wordCount(page).click();
  await expect(docPanel(page).locator(".goals-figure-large span")).toHaveCount(
    0,
  );
  await closePanel(page, docPanel(page));

  // Flag on at phone width: the panel fits, in the new look's type.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/?flags=stone");
  await expect(writing(page)).toBeVisible();
  await page.getByRole("button", { name: "Show files" }).click();
  await statsButton(page).click();
  const panel = statsPanel(page);
  await expect(panel).toBeVisible();
  const box = await panel.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(15);
  expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  const figure = panel.locator(".goals-figure").first();
  await expect(figure).toHaveText("0 words");
  await expect(figure).toHaveCSS("font-size", "24px");
  await expect(figure.locator("span")).toHaveText("words");
  await expect(panel.locator("h3").first()).toHaveCSS("font-weight", "400");
  await expect(panel.locator(".goals-history")).toHaveCSS(
    "border-bottom-width",
    "1px",
  );
  // Set goal is small to look at but 44px to tap, and the goal's field is
  // in 16px text, which phones don't zoom into.
  const setGoal = panel.getByRole("button", { name: "Set goal" });
  await expect(setGoal).toHaveCSS("height", "44px");
  await setGoal.click();
  await expect(
    panel.locator('.goals-form [data-slot="input"]').first(),
  ).toHaveCSS("font-size", "16px");
});
