// Scrolls: a folder made one in its menu, and the folders inside it.
import { test, expect, type Page } from "./test";
import {
  backUp,
  holdFrames,
  holdRequests,
  savedWorkspace,
  viewButton,
  viewsCard,
} from "./helpers";
import {
  button,
  folderName,
  importNovel,
  importScroll,
  scrollSwitch,
  stored,
  switchScroll,
} from "./novel";

/** The open menu's Scroll switch when a folder above (`outer`) turned it
 *  on: on and disabled, saying so only on hover, and always as its
 *  description. */
async function expectTurnedOnAbove(page: Page, outer: string) {
  const note = `Turned on in “${outer}”`;
  const item = scrollSwitch(page);
  await expect(item).toBeChecked();
  await expect(item).toBeDisabled();
  await expect(item).toHaveAccessibleName("Scroll");
  await expect(item).toHaveAccessibleDescription(note);
  await expect(page.getByText(note)).toBeHidden();
  // A disabled item takes no pointer: what holds it does.
  await item.locator("..").hover();
  await expect(page.getByRole("tooltip")).toHaveText(note);
  // Up onto the item above: the tooltip goes, the menu stays.
  const box = (await item.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y - box.height, {
    steps: 4,
  });
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(item).toBeVisible();
}
// A Scroll: a folder opened as one page of all its files, once its switch
// is on. One editor holds it; each file is saved on its own.

/** Opens the app. */
async function openWithScrolls(page: Page) {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
}

const scroll = (page: Page) => page.locator(".scroll-editor .tiptap");
const titles = (page: Page) => page.locator(".scroll-editor .scroll-title");
test("a folder's name opens its Scroll and the chevron only opens and closes the folder", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page);
  const before = await stored(page);

  // The chevron: the folder closes and opens in the panel, nothing else.
  await folderName(page, "Novel").locator(".tree-chevron").click();
  await expect(
    page.getByRole("button", { name: "Beginning", exact: true }),
  ).toBeHidden();
  await expect(scroll(page)).toHaveCount(0);
  await folderName(page, "Novel").locator(".tree-chevron").click();
  await expect(
    page.getByRole("button", { name: "Beginning", exact: true }),
  ).toBeVisible();

  // The name: every file below it on one page, in the panel's order, each
  // under its name. Opening it changes nothing that is stored.
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveText([
    "Later / Ending",
    "Beginning",
    "Middle",
  ]);
  await expect(folderName(page, "Novel")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.locator(".document-title")).toHaveText("Novel");
  expect(await stored(page)).toEqual(before);

  // Find works across the Scroll, and so does a file's version history.
  await expect(
    viewsCard(page).getByRole("button", { name: "Find" }),
  ).toBeEnabled();
  await expect(
    viewsCard(page).getByRole("button", { name: "Version history" }),
  ).toBeEnabled();

  // Typing saves that file only, after a pause.
  await scroll(page).getByText("It was a dark night.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Cold.");
  await expect
    .poll(async () => (await stored(page)).Beginning.markdown.trimEnd(), {
      timeout: 10000,
    })
    .toBe("It was a dark night. Cold.");
  const after = await stored(page);
  expect(after.Middle).toEqual(before.Middle);
  expect(after.Ending).toEqual(before.Ending);

  // The Scroll opens again after a reload, on this device.
  await page.reload();
  await expect(titles(page)).toHaveText([
    "Later / Ending",
    "Beginning",
    "Middle",
  ]);
  await expect(scroll(page)).toContainText("It was a dark night. Cold.");

  // Go to file opens a file of the Scroll alone.
  await page.keyboard.press("ControlOrMeta+o");
  await page
    .getByRole("combobox", { name: "Find file", exact: true })
    .fill("Middle");
  await expect(
    page.getByRole("option").filter({ hasText: "Middle" }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(scroll(page)).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Middle");
});

test("Find steps through every file of the Scroll and Replace all saves each file it changed", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page, { "Beginning.md": "The rain began at night.\n" });
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(3);
  const before = await stored(page);

  // From the top: "Ending" first, then "Beginning" and "Middle".
  await scroll(page).getByText("Dawn came.").click();
  await page.keyboard.press("ControlOrMeta+f");
  const find = page.getByRole("form", { name: "Find and replace" });
  const field = find.getByRole("textbox", { name: "Find in document" });
  await expect(field).toHaveAttribute("placeholder", "Find in this Scroll…");
  // A file's name is no text to find.
  await field.fill("Middle");
  await expect(find.getByRole("status")).toHaveText("0 of 0");
  await field.fill("rain");
  await expect(find.getByRole("status")).toHaveText("1 of 2");
  const current = scroll(page).locator(".find-match.current");
  await expect(current).toHaveText("rain");
  await expect(
    scroll(page).locator(".scroll-file", {
      has: page.locator(".find-match.current"),
    }),
  ).toContainText("The rain began");
  await find.getByRole("button", { name: "Next match" }).click();
  await expect(find.getByRole("status")).toHaveText("2 of 2");
  await expect(current).toHaveText("Rain");
  await expect(
    scroll(page).locator(".scroll-file", {
      has: page.locator(".find-match.current"),
    }),
  ).toContainText("Rain fell.");

  // A file moved in the panel keeps its marks, and the count stays.
  await page
    .getByRole("button", { name: "Middle", exact: true })
    .press("Alt+ArrowUp");
  await expect(titles(page)).toHaveText([
    "Later / Ending",
    "Middle",
    "Beginning",
  ]);
  await expect(scroll(page).locator(".find-match")).toHaveText([
    "Rain",
    "rain",
  ]);
  await expect(find.getByRole("status")).toHaveText(/ of 2$/);
  await page
    .getByRole("button", { name: "Middle", exact: true })
    .press("Alt+ArrowDown");
  await expect(titles(page)).toHaveText([
    "Later / Ending",
    "Beginning",
    "Middle",
  ]);
  await expect(scroll(page).locator(".find-match")).toHaveText([
    "rain",
    "Rain",
  ]);

  await find.locator(".find-show-replace").click();
  await find.getByRole("textbox", { name: "Replace with" }).fill("snow");
  await find.getByRole("button", { name: "Replace all", exact: true }).click();
  await expect(find.getByRole("status")).toHaveText("Replaced 2 matches");
  await expect(titles(page)).toHaveText([
    "Later / Ending",
    "Beginning",
    "Middle",
  ]);
  await expect
    .poll(
      async () => {
        const files = await stored(page);
        return [
          files.Beginning.markdown.trimEnd(),
          files.Middle.markdown.trimEnd(),
        ];
      },
      { timeout: 10000 },
    )
    .toEqual(["The snow began at night.", "# Storm\n\nsnow fell."]);
  expect((await stored(page)).Ending).toEqual(before.Ending);
  // Each file keeps what it had as a version of its own.
  const w = await savedWorkspace(page);
  for (const title of ["Beginning", "Middle"]) {
    const file = w.docs.find((d: any) => d.title === title);
    expect(
      file.revisions.some((r: any) => r.markdown === before[title].markdown),
    ).toBe(true);
  }
});

test("the word count counts the Scroll's files, and a selection in it", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page);
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(3);
  const count = page.locator(".word-count");
  // 5 + 3 + 2: the files' text, without the names above them.
  await expect(count).toHaveText("10 words");

  await scroll(page).getByText("Dawn came.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Birds sang.");
  await expect(count).toHaveText("12 words", { timeout: 10000 });
  // All of it selected: still none of the names or the folder's.
  await page.keyboard.press("ControlOrMeta+a");
  await expect(count).toHaveText("12 of 12 words");
  // An arrow ends the selection, in WebKit too.
  await page.keyboard.press("ArrowRight");
  await expect(count).toHaveText("12 words");
  // Select all, then a click into one file: typing changes that file only.
  const before = await stored(page);
  await page.keyboard.press("ControlOrMeta+a");
  await expect(count).toHaveText("12 of 12 words");
  await scroll(page).getByText("It was a dark night.").click();
  await expect(count).toHaveText("12 words");
  await page.keyboard.press("End");
  await page.keyboard.type(" Still.");
  await expect
    .poll(async () => (await stored(page)).Beginning.markdown.trimEnd(), {
      timeout: 10000,
    })
    .toBe("It was a dark night. Still.");
  const after = await stored(page);
  expect(after.Middle).toEqual(before.Middle);
  expect(after.Ending).toEqual(before.Ending);
  await expect(count).toHaveText("13 words", { timeout: 10000 });

  await count.click();
  const panel = page.getByRole("dialog", { name: "This Scroll" });
  await expect(panel).toContainText("13 words");
  await expect(panel.getByRole("button", { name: "Set target" })).toHaveCount(
    0,
  );
});

test("the rail's arrows and their keys go from file to file, named after it, and stay put above a document's own marks", async ({
  page,
}) => {
  // It types 60 headings one key at a time, about 360 keys, each a little
  // slower as the marks grow: alone in Firefox the test takes about 19 s,
  // and beside other tests it runs past the usual 30 s.
  test.slow();
  await openWithScrolls(page);
  // "Middle" has two headings: their marks show while the caret is in it.
  await importScroll(page, {
    "Middle.md": "# Storm\n\nRain fell.\n\n## Thunder\n\nLoud.\n",
  });
  const panel = page.getByRole("navigation", { name: "Documents" });
  const files = page.getByRole("navigation", { name: "Files" });
  const sections = page.getByRole("navigation", { name: "Sections" });
  const up = files.locator(".section-arrow").first();
  const down = files.locator(".section-arrow").last();
  const marks = sections.locator(".section-mark");
  const lines = () =>
    marks.evaluateAll((all) =>
      all.map((m) => {
        const r = m.querySelector("span")!.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height].map(Math.round);
      }),
    );

  // "Middle" alone: a document's rail, and no arrows.
  await panel.getByRole("button", { name: "Middle", exact: true }).click();
  await expect(marks).toHaveCount(2);
  await expect(files).toHaveCount(0);
  const plain = await lines();

  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(3);
  // The caret starts in the first file. Each arrow is named after the file
  // it goes to; the up arrow has none.
  await expect(up).toBeDisabled();
  await expect(up).toHaveAttribute("aria-label", "No previous file");
  await expect(down).toHaveAttribute("aria-label", "Beginning");
  await down.hover();
  const tip = page.locator('[data-slot="tooltip-content"]');
  const toBeginning = tip.filter({ hasText: "Beginning" });
  // Only the file's name, in a plain box, as far from the button as other
  // icon buttons' tooltips.
  await expect(toBeginning).toHaveText("Beginning");
  await expect(toBeginning.locator("svg")).toHaveCount(0);
  const away = async () =>
    (await toBeginning.boundingBox())!.x -
    (await down.boundingBox().then((b) => b!.x + b!.width));
  await expect.poll(away).toBeGreaterThanOrEqual(9);
  await expect.poll(away).toBeLessThanOrEqual(11);
  await expect(marks).toHaveCount(0);
  const placed = async () =>
    [await up.boundingBox(), await down.boundingBox()].map((b) => b!.y);
  const without = await placed();
  await down.click();
  await expect(up).toHaveAttribute("aria-label", "Later/Ending");
  await expect(down).toHaveAttribute("aria-label", "Middle");
  // The caret is at the start of that file's text.
  await page.keyboard.type("X");
  await expect(scroll(page)).toContainText("XIt was a dark night.");
  await page.keyboard.press("Backspace");
  await down.click();
  await expect(down).toBeDisabled();
  await expect(up).toHaveAttribute("aria-label", "Beginning");
  // The marks are the caret's file's, as its own rail draws them, and the
  // arrows stay where they were.
  await expect(marks).toHaveCount(2);
  await expect(marks.first()).toHaveAttribute("aria-label", "Storm");
  await page.mouse.move(600, 400);
  await expect.poll(lines).toEqual(plain);
  expect(await placed()).toEqual(without);
  // The arrows are 24px squares where the gutter is wide, touch, and
  // centre on the marks' line as they rest.
  const upBox = (await up.boundingBox())!;
  const downBox = (await down.boundingBox())!;
  expect([upBox.width, upBox.height]).toEqual([24, 24]);
  expect(downBox.y).toBe(upBox.y + upBox.height);
  const centre = async (box: { x: number; width: number } | null) =>
    box!.x + box!.width / 2;
  const line = plain[0][0] + plain[0][2] / 2;
  for (const arrow of [up, down])
    expect(
      Math.abs((await centre(await arrow.boundingBox())) - line),
    ).toBeLessThanOrEqual(1);
  // A mark's name in a plain box, without a pointer, a few pixels away.
  await marks.nth(1).hover();
  const label = tip.filter({ hasText: "Thunder" });
  await expect(label).toBeVisible();
  await expect(label.locator("svg")).toHaveCount(0);
  const gap = async () =>
    (await label.boundingBox())!.x -
    (await marks
      .nth(1)
      .locator("span")
      .evaluate((e) => e.getBoundingClientRect().right));
  await expect.poll(gap).toBeGreaterThanOrEqual(0);
  await expect.poll(gap).toBeLessThanOrEqual(6);
  await page.mouse.move(600, 400);

  // The same with the keys.
  await page.keyboard.press("ControlOrMeta+Alt+ArrowUp");
  await expect(down).toHaveAttribute("aria-label", "Middle");
  await expect(marks).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Alt+ArrowUp");
  await expect(up).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+Alt+ArrowUp");
  await expect(down).toHaveAttribute("aria-label", "Beginning");
  await page.keyboard.press("ControlOrMeta+Alt+ArrowDown");
  await expect(up).toHaveAttribute("aria-label", "Later/Ending");

  // At the narrowest width with the rail, beside the open panel, the
  // arrows stay left of the writing.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 760, height: size.height });
  await expect(panel).toBeVisible();
  await expect(files).toBeVisible();
  const text = (await scroll(page).boundingBox())!;
  for (const arrow of [up, down]) {
    const box = (await arrow.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(text.x);
    // Smaller squares, in the sheet's margin.
    expect([box.width, box.height]).toEqual([16, 16]);
    expect(box.x).toBeGreaterThanOrEqual(0);
  }
  await page.setViewportSize(size);

  // The panel doesn't follow the caret: only the Scroll is marked as open.
  await expect(panel.locator("[aria-current]")).toHaveCount(1);
  await expect(folderName(page, "Novel")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(panel.locator(".selected")).toHaveCount(1);

  // Many headings keep their marks' height and scroll below the arrows.
  await scroll(page).getByText("It was a dark night.").click();
  await page.keyboard.press("End");
  for (let i = 0; i < 60; i++) await page.keyboard.type(`\n# H${i}`);
  await expect(marks).toHaveCount(60);
  expect((await marks.last().boundingBox())!.height).toBe(11);
  await expect
    .poll(() => sections.evaluate((e) => e.scrollHeight > e.clientHeight))
    .toBe(true);
  expect(await placed()).toEqual(without);
  const bottom = (await down.boundingBox())!;
  expect((await sections.boundingBox())!.y).toBeGreaterThanOrEqual(
    bottom.y + bottom.height,
  );

  // A file's name in the panel opens that file on its own.
  await panel.getByRole("button", { name: "Ending", exact: true }).click();
  await expect(scroll(page)).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Ending");
  await expect(files).toHaveCount(0);

  // A Scroll of one file has a document's rail, and no arrows.
  await page.getByRole("textbox", { name: "Document text" }).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("\n# One\n# Two");
  await expect(marks).toHaveCount(2);
  const alone = await lines();
  await expect
    .poll(async () => (await stored(page)).Ending.markdown, {
      timeout: 10000,
    })
    .toContain("# Two");
  await folderName(page, "Later").click();
  await expect(titles(page)).toHaveText(["Ending"]);
  await expect(marks).toHaveCount(2);
  await expect(files).toHaveCount(0);
  await page.mouse.move(600, 400);
  await expect.poll(lines).toEqual(alone);
});

test("typing in a Scroll's text leaves the rail's marks alone, and they still follow the headings", async ({
  page,
}) => {
  await openWithScrolls(page);
  const parts = Array.from({ length: 30 }, (_, i) => `## Part ${i}\n\nText.`);
  await importScroll(page, {
    "Middle.md": `Start here.\n\n${parts.join("\n\n")}\n`,
  });
  await folderName(page, "Novel").click();
  const sections = page.getByRole("navigation", { name: "Sections" });
  const marks = sections.locator(".section-mark");
  const mark = (name: string) =>
    sections.getByRole("button", { name, exact: true });
  await scroll(page).getByText("Start here.").click();
  await page.keyboard.press("End");
  await expect(marks).toHaveCount(30);

  // Counted, not timed: the headings measured and the marks rebuilt by
  // letters typed above every heading. The rail watches the text's size, and
  // a browser calls such a watcher once, in a frame after it starts: that
  // call measures the headings too. Watchers are called in the order they
  // were made, so once this later one is, the rail's has been.
  await page.evaluate(async () => {
    const text = document.querySelector(".scroll-editor .tiptap")!;
    await new Promise<void>((resolve) => {
      const watcher = new ResizeObserver(() => {
        watcher.disconnect();
        resolve();
      });
      watcher.observe(text);
    });
    const work = { measured: 0, rebuilt: 0 };
    (window as any).railWork = work;
    const measure = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () {
      if (this.matches(".scroll-editor h2")) work.measured++;
      return measure.call(this);
    };
    new MutationObserver((changes) => {
      work.rebuilt += changes.length;
    }).observe(document.querySelector(".section-nav")!, { childList: true });
  });
  await page.keyboard.type(" Go on.");
  await expect(scroll(page)).toContainText("Start here. Go on.");
  expect(await page.evaluate(() => (window as any).railWork)).toEqual({
    measured: 0,
    rebuilt: 0,
  });

  // A mark goes to its heading's place now, not where it was before.
  await mark("Part 12").click();
  await expect(mark("Part 12")).toHaveAttribute("aria-current", "location");
  await page.keyboard.type("b");
  await expect(mark("Part 12b")).toBeVisible();
  await expect(mark("Part 12")).toHaveCount(0);

  // Lines added above a heading move it down the page without a scroll, and
  // the current mark follows. A browser may scroll along instead, to keep
  // the text in place: turned off where it can be, and the mark is held
  // against where the headings are, whichever happened.
  await page
    .locator(".document-scroll")
    .evaluate((e) => (e.style.overflowAnchor = "none"));
  await page.keyboard.press("Home");
  for (let i = 0; i < 4; i++) await page.keyboard.press("Enter");
  await expect(scroll(page).locator("h2 + p + p + p + p + p + h2")).toHaveText(
    "Part 12b",
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const top = document
          .querySelector(".document-scroll")!
          .getBoundingClientRect().top;
        const passed = [...document.querySelectorAll(".scroll-editor h2")]
          .filter((h) => h.textContent)
          .filter((h) => h.getBoundingClientRect().top <= top + 96);
        const current = document.querySelector(".section-mark[aria-current]");
        return (
          current?.getAttribute("aria-label") === passed.at(-1)?.textContent
        );
      }),
    )
    .toBe(true);
});

test("a selection across two files is deleted from both, keeps both, and comes back with undo", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page);
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(3);

  // From inside "dark" (Beginning) to inside "Rain" (Middle).
  await scroll(page).getByText("It was a dark night.").click();
  await page.keyboard.press("End");
  for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowLeft");
  await page.keyboard.down("Shift");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.up("Shift");
  await page.keyboard.press("Backspace");
  await expect(titles(page)).toHaveText([
    "Later / Ending",
    "Beginning",
    "Middle",
  ]);
  await expect
    .poll(async () => {
      const files = await stored(page);
      return [files.Beginning.markdown, files.Middle.markdown];
    })
    .not.toEqual(["It was a dark night.\n", "# Storm\n\nRain fell.\n"]);
  const files = await stored(page);
  expect(files.Beginning.markdown.startsWith("It was a ")).toBe(true);
  expect(files.Ending.markdown).toBe("Dawn came.\n");

  await page.keyboard.press("ControlOrMeta+z");
  await expect(scroll(page)).toContainText("It was a dark night.");
  await expect(scroll(page)).toContainText("Rain fell.");
  await expect
    .poll(async () => (await stored(page)).Middle.markdown.trimEnd(), {
      timeout: 10000,
    })
    .toBe("# Storm\n\nRain fell.");
});

const history = (page: Page) =>
  page.getByRole("dialog", { name: /^Version history/ });
const historyFile = (page: Page) => history(page).locator(".history-file");

test("version history shows the caret's file, and a restore changes that file alone, with the caret at its start", async ({
  page,
}) => {
  test.slow();
  await openWithScrolls(page);
  await importScroll(page);
  await folderName(page, "Novel").click();
  await scroll(page).getByText("It was a dark night.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Cold.");

  await viewButton(page, "Version history");
  await expect(historyFile(page)).toHaveText("Beginning");
  // Saved for the caret's file only, with what was typed.
  await history(page).getByRole("button", { name: "Save version" }).click();
  await page.getByRole("textbox", { name: "Version title" }).fill("Cold");
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await expect(history(page).getByText("Cold", { exact: true })).toBeVisible();
  const w = await savedWorkspace(page);
  const named = (title: string) =>
    w.docs
      .find((d: any) => d.title === title)
      .revisions?.filter((r: any) => r.name) ?? [];
  expect(named("Beginning").map((r: any) => r.markdown.trimEnd())).toEqual([
    "It was a dark night. Cold.",
  ]);
  expect(named("Middle")).toEqual([]);

  // The panel follows the caret, named by the file's path in the Scroll.
  await scroll(page).getByText("Rain fell.").click();
  await expect(historyFile(page)).toHaveText("Middle");
  await expect(history(page).getByText("Cold", { exact: true })).toHaveCount(0);
  await scroll(page).getByText("Dawn came.").click();
  await expect(historyFile(page)).toHaveText("Later/Ending");

  // More typed in Beginning and Middle, then Beginning's version restored.
  await scroll(page).getByText("Rain fell.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Wind.");
  await scroll(page).getByText("It was a dark night. Cold.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Snow.");
  await expect(historyFile(page)).toHaveText("Beginning");
  await history(page).getByRole("button", { name: /^Cold/ }).click();
  const banner = page.getByRole("region", { name: "Version preview" });
  await expect(page.getByRole("document", { name: "Version text" })).toHaveText(
    "It was a dark night. Cold.",
  );
  await expect(scroll(page)).toBeHidden();
  // The rail's arrows go with the text they move in.
  await expect(page.getByRole("navigation", { name: "Files" })).toHaveCount(0);
  await banner.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(banner).toBeHidden();
  await expect(scroll(page)).toContainText("It was a dark night. Cold.Middle");
  await expect(scroll(page)).toContainText("Rain fell. Wind.");
  await expect(
    history(page).getByRole("button", { name: /^Before restore/ }),
  ).toBeVisible();
  await expect
    .poll(async () => {
      const files = await stored(page);
      return [
        files.Beginning.markdown.trimEnd(),
        files.Middle.markdown.trimEnd(),
      ];
    })
    .toEqual(["It was a dark night. Cold.", "# Storm\n\nRain fell. Wind."]);
  // What the restore replaced is a version of Beginning's own.
  const after = await savedWorkspace(page);
  const beginning = after.docs.find((d: any) => d.title === "Beginning");
  expect(
    beginning.revisions.some(
      (r: any) => r.markdown.trimEnd() === "It was a dark night. Cold. Snow.",
    ),
  ).toBe(true);

  // Esc closes the panel and goes back to the writing: the caret is at
  // the start of the restored file.
  await page.keyboard.press("Escape");
  await expect(history(page)).toBeHidden();
  await page.keyboard.type("Then ");
  await expect
    .poll(async () => (await stored(page)).Beginning.markdown.trimEnd(), {
      timeout: 10000,
    })
    .toBe("Then It was a dark night. Cold.");
});

test("the Scroll follows the panel and keeps what was typed", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page);
  await folderName(page, "Novel").click();
  await scroll(page).getByText("Dawn came.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Birds");

  // Renamed in the panel while the caret is in it.
  await page
    .getByRole("button", { name: "File actions: Middle", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page
    .getByRole("textbox", { name: "File name", exact: true })
    .fill("Storm");
  await page.keyboard.press("Enter");
  await expect(titles(page)).toHaveText([
    "Later / Ending",
    "Beginning",
    "Storm",
  ]);
  await expect(scroll(page)).toContainText("Dawn came. Birds");
  await expect
    .poll(async () => (await stored(page)).Ending.markdown.trimEnd(), {
      timeout: 10000,
    })
    .toBe("Dawn came. Birds");

  // A new file in the folder shows in the Scroll.
  await page
    .getByRole("button", { name: "Scroll actions: Novel", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "New file" }).click();
  await page
    .getByRole("textbox", { name: "File name", exact: true })
    .fill("Epilogue");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(titles(page)).toHaveText([
    "Later / Ending",
    "Beginning",
    // A–Z in the panel, which has no order of the writer's own here.
    "Epilogue",
    "Storm",
  ]);
});

test("a file typed in and then moved in the panel can still be undone", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page);
  await folderName(page, "Novel").click();
  await scroll(page).getByText("It was a dark night.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Wind.");
  await expect
    .poll(async () => (await stored(page)).Beginning.markdown.trimEnd(), {
      timeout: 10000,
    })
    .toBe("It was a dark night. Wind.");

  await page
    .getByRole("button", { name: "Beginning", exact: true })
    .press("Alt+ArrowUp");
  // Above the folder: it moves past the folder's file.
  await expect(titles(page)).toHaveText([
    "Beginning",
    "Later / Ending",
    "Middle",
  ]);

  await scroll(page).getByText("It was a dark night. Wind.").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(scroll(page)).toContainText("It was a dark night.");
  await expect(scroll(page)).not.toContainText("Wind.");
  await expect
    .poll(async () => (await stored(page)).Beginning.markdown.trimEnd(), {
      timeout: 10000,
    })
    .toBe("It was a dark night.");
});

test("a file in a folder of the Scroll is named by its path, folders take no line, and typing in it saves to it alone", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page, { "Later/Draft/Coda.md": "The end.\n" });
  // An empty folder in the Scroll.
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Folder name", exact: true })
    .fill("Novel/Empty");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(folderName(page, "Empty")).toBeVisible();
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveText([
    "Later / Draft / Coda",
    "Later / Ending",
    "Beginning",
    "Middle",
  ]);
  // No folder lines: only files, the empty folder nowhere.
  await expect(scroll(page).locator(":scope > *")).toHaveCount(4);
  await expect(scroll(page).locator(".scroll-file")).toHaveCount(4);
  await expect(scroll(page)).not.toContainText("Empty");
  // The folders before the name are fainter, in the same line.
  await expect(titles(page).first().locator(".scroll-path")).toHaveText(
    "Later / Draft / ",
  );

  const before = await stored(page);
  await scroll(page).getByText("The end.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Really.");
  await expect
    .poll(async () => (await stored(page)).Coda.markdown.trimEnd(), {
      timeout: 10000,
    })
    .toBe("The end. Really.");
  const after = await stored(page);
  for (const name of ["Ending", "Beginning", "Middle"])
    expect(after[name]).toEqual(before[name]);

  // The rail names the file by the same path.
  await expect(
    page.getByRole("button", { name: "Later/Ending", exact: true }),
  ).toBeVisible();

  // An inner Scroll: paths from it, not from the outer one.
  await folderName(page, "Later").click();
  await expect(titles(page)).toHaveText(["Draft / Coda", "Ending"]);

  // The Markdown view names them the same way.
  await folderName(page, "Novel").click();
  await markdownSwitch(page);
  await expect(boundaries(page)).toHaveText([
    "Later / Draft / Coda",
    "Later / Ending",
    "Beginning",
    "Middle",
  ]);
  await expect(page.locator(".scroll-source .scroll-boundary")).toHaveCount(4);
});

test("a Scroll with a file the visual editor can't show doesn't open, and an empty one says so", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page, {
    "Later/Notes.md": "A claim.[^1]\n\n[^1]: Source.\n",
  });
  const before = await stored(page);
  await folderName(page, "Novel").click();
  const notice = page.locator(".scroll-notice");
  await expect(notice).toContainText("can't open yet");
  await expect(notice.getByRole("button")).toHaveText(["Notes"]);
  expect(await stored(page)).toEqual(before);
  await notice.getByRole("button", { name: "Notes" }).click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Notes");

  await page
    .getByRole("button", { name: "Scroll actions: Novel", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "New Scroll" }).click();
  await page
    .getByRole("textbox", { name: "Scroll name", exact: true })
    .fill("Empty");
  await page.keyboard.press("Enter");
  await folderName(page, "Empty").click();
  await expect(page.locator(".scroll-notice")).toContainText(
    "There are no files in this Scroll yet.",
  );
  await page
    .getByRole("button", { name: "New file", exact: true })
    .last()
    .click();
  await page
    .getByRole("textbox", { name: "File name", exact: true })
    .fill("First");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(titles(page)).toHaveText(["First"]);
});

test("a plain folder opens and closes as before, and its switch makes it a Scroll and back, after a reload too", async ({
  page,
}) => {
  await openWithScrolls(page);
  // Settings has no Scrolls switch.
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings.getByRole("switch").first()).toBeVisible();
  await expect(settings.getByText(/Scroll/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  await importNovel(page);
  // As before: no Scroll words, and the name opens and closes the folder.
  await expect(button(page, "New folder")).toBeVisible();
  await expect(button(page, "Folder actions: Novel")).toBeVisible();
  await expect(button(page, "Folder actions: Novel/Later")).toBeVisible();
  await folderName(page, "Novel").click();
  await expect(
    page.getByRole("button", { name: "Beginning", exact: true }),
  ).toBeHidden();
  await expect(scroll(page)).toHaveCount(0);
  await folderName(page, "Novel").click();
  await expect(
    page.getByRole("button", { name: "Beginning", exact: true }),
  ).toBeVisible();

  await button(page, "Folder actions: Novel").click();
  await expect(scrollSwitch(page)).not.toBeChecked();
  await scrollSwitch(page).click();
  // The menu stays open, as for a switch.
  await expect(scrollSwitch(page)).toBeChecked();
  await expect(
    page.getByRole("menuitem", { name: "New Scroll", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  // Gone once it has faded out.
  await expect(scrollSwitch(page)).toHaveCount(0);
  await expect(button(page, "Scroll actions: Novel")).toBeVisible();
  // The folder inside it is a Scroll too; the panel's own button is not.
  await expect(button(page, "Scroll actions: Novel/Later")).toBeVisible();
  await expect(button(page, "New folder")).toBeVisible();
  await expect(button(page, "New Scroll")).toHaveCount(0);

  // Its switch is on and can't be turned off there; a note names "Novel".
  await button(page, "Scroll actions: Novel/Later").click();
  await expectTurnedOnAbove(page, "Novel");
  await page.keyboard.press("Escape");
  await expect(scrollSwitch(page)).toHaveCount(0);
  // And its name opens its own Scroll.
  await folderName(page, "Later").click();
  await expect(titles(page)).toHaveText(["Ending"]);

  // Saved with the writing, and kept after a reload.
  await expect
    .poll(async () => (await savedWorkspace(page)).scrollFolders)
    .toEqual(["Novel"]);
  await page.reload();
  await expect(button(page, "Scroll actions: Novel")).toBeVisible();
  await expect(titles(page)).toHaveText(["Ending"]);

  // Moved out of "Novel", "Later" is a plain folder again.
  await button(page, "Scroll actions: Novel/Later").click();
  await page.getByRole("menuitem", { name: "Move", exact: true }).click();
  await page.getByRole("option", { name: /^Top level/ }).click();
  await expect(button(page, "Folder actions: Later")).toBeVisible();
  await expect(scroll(page)).toHaveCount(0);

  // Off: a folder again.
  await switchScroll(page, "Novel", "Scroll");
  await expect(button(page, "Folder actions: Novel")).toBeVisible();
  await expect
    .poll(async () => "scrollFolders" in (await savedWorkspace(page)))
    .toBe(false);
  await folderName(page, "Novel").click();
  await expect(
    page.getByRole("button", { name: "Beginning", exact: true }),
  ).toBeHidden();
  await expect(scroll(page)).toHaveCount(0);
});

test("a folder switched on inside a Scroll follows the outer switch, and keeps its own for when that is off", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importNovel(page);
  const later = async () => {
    await button(page, "Scroll actions: Novel/Later").click();
    return scrollSwitch(page);
  };
  // The inner folder first, then the outer one.
  await switchScroll(page, "Novel/Later");
  await switchScroll(page, "Novel");
  let inner = await later();
  await expectTurnedOnAbove(page, "Novel");
  await page.keyboard.press("Escape");
  await expect(inner).toHaveCount(0);

  // The outer one off: the inner one is a Scroll by its own switch.
  await switchScroll(page, "Novel", "Scroll");
  await expect(button(page, "Folder actions: Novel")).toBeVisible();
  inner = await later();
  await expect(inner).toBeChecked();
  await expect(inner).toBeEnabled();
  await expect(inner).not.toHaveAccessibleDescription(/Turned on in/);
  await page.keyboard.press("Escape");
  await expect(inner).toHaveCount(0);

  // Moved out and into a Scroll: the same.
  await button(page, "Scroll actions: Novel/Later").click();
  await page.getByRole("menuitem", { name: "Move", exact: true }).click();
  await page.getByRole("option", { name: /^Top level/ }).click();
  await expect(button(page, "Scroll actions: Later")).toBeVisible();
  await switchScroll(page, "Novel");
  await button(page, "Scroll actions: Later").click();
  await page.getByRole("menuitem", { name: "Move", exact: true }).click();
  await page.getByRole("option", { name: "Novel Top level" }).click();
  inner = await later();
  await expectTurnedOnAbove(page, "Novel");
  await page.keyboard.press("Escape");
  await expect(inner).toHaveCount(0);
  await expect
    .poll(async () => (await savedWorkspace(page)).scrollFolders)
    .toEqual(["Novel/Later", "Novel"]);
  await switchScroll(page, "Novel", "Scroll");
  await expect(button(page, "Scroll actions: Novel/Later")).toBeVisible();
});

test("turning the switch off on an open Scroll opens the file the caret is in, with what was typed", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page);
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(3);
  await scroll(page).getByText("Rain fell.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Thunder.");
  await switchScroll(page, "Novel", "Scroll");
  await expect(scroll(page)).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Middle");
  await expect(page.locator(".tiptap")).toContainText("Rain fell. Thunder.");
  await expect
    .poll(async () => (await stored(page)).Middle.markdown)
    .toContain("Rain fell. Thunder.");
});

test("a reload just after typing in a Scroll warns first, and the text is kept", async ({
  page,
}) => {
  await page.clock.install();
  await openWithScrolls(page);
  await importScroll(page);
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(3);
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  // Time stops: typing waits for a pause that never comes.
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await scroll(page).getByText("Rain fell.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Thunder.");
  await expect(page.locator(".save-indicator")).toHaveText("Saving…");
  expect((await stored(page)).Middle.markdown).not.toContain("Thunder");
  const warned = page.waitForEvent("dialog").then(async (dialog) => {
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
  });
  // Leaving ends the evaluation.
  const reload = page.evaluate(() => location.reload()).catch(() => {});
  await warned;
  await reload;
  // Saved with time still stopped: not by the pause.
  await expect
    .poll(async () => (await stored(page)).Middle.markdown)
    .toContain("Rain fell. Thunder.");
  await page.clock.resume();
  await page.reload();
  await expect(scroll(page)).toContainText("Rain fell. Thunder.");
});

// A Scroll's Markdown view: every file's Markdown in one source editor,
// each after a boundary naming it that the writer can't change.
const source = (page: Page) =>
  page.getByRole("textbox", { name: "Markdown source editor" });
const boundaries = (page: Page) =>
  page.locator(".scroll-source .scroll-boundary .scroll-title");
async function markdownSwitch(page: Page) {
  await viewButton(page, "Markdown");
}
/** Selects from the first `from` to the first `to` in the view's text, as
 *  the editor counts. */
async function selectInSource(page: Page, from: string, to: string) {
  await page.evaluate(
    ([from, to]) => {
      const view = (document.querySelector(".scroll-source .cm-content") as any)
        .cmTile.root.view;
      const text: string = view.state.sliceDoc();
      view.focus();
      view.dispatch({
        selection: { anchor: text.indexOf(from), head: text.indexOf(to) },
      });
    },
    [from, to],
  );
}

test("a Scroll's Markdown view edits one file, leaves the others, and stays a setting of the Scroll", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page);
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(3);
  const before = await stored(page);

  await markdownSwitch(page);
  await expect(source(page)).toBeVisible();
  await expect(boundaries(page)).toHaveText([
    "Later / Ending",
    "Beginning",
    "Middle",
  ]);
  await expect(source(page)).toContainText("# Storm");
  // The view takes the focus.
  await expect(source(page)).toBeFocused();

  await source(page).getByText("Rain fell.").click();
  await page.keyboard.press("End");
  // An "&" is plain text to the usual view too.
  await page.keyboard.type(" **Thunder & hail.**");
  await expect
    .poll(async () => (await stored(page)).Middle.markdown, {
      timeout: 10000,
    })
    .toBe("# Storm\n\nRain fell. **Thunder & hail.**\n");
  const after = await stored(page);
  expect(after.Beginning).toEqual(before.Beginning);
  expect(after.Ending).toEqual(before.Ending);

  // Kept on this device, and never in the saved workspace.
  await page.reload();
  await expect(source(page)).toBeVisible();
  await expect(boundaries(page)).toHaveText([
    "Later / Ending",
    "Beginning",
    "Middle",
  ]);
  expect(JSON.stringify(await savedWorkspace(page))).not.toContain(
    "scrollSourceViews",
  );

  // Off: the Scroll as usual, with the edit.
  await source(page).getByText("Rain fell.").click();
  await markdownSwitch(page);
  await expect(titles(page)).toHaveText([
    "Later / Ending",
    "Beginning",
    "Middle",
  ]);
  await expect(scroll(page).locator("strong")).toHaveText("Thunder & hail.");
  // At the same place: the caret is in Middle.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            document.querySelector(".scroll-editor .tiptap") as any
          ).editor.state.selection.$head.node(1).firstChild.attrs.title,
      ),
    )
    .toBe("Middle");
  // And has the focus: typing goes on there.
  await page.keyboard.type("Lightning");
  await expect(scroll(page)).toContainText("Lightning");
});

test("in a Scroll, the caret stays at the same words across a switch to Markdown and back", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page);
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(3);
  await scroll(page).getByText("Rain fell.").click();
  await page.keyboard.press("End");
  // Just before "fell".
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
  await markdownSwitch(page);
  await expect(source(page)).toBeFocused();
  await page.keyboard.type("X");
  await expect(source(page)).toContainText("Rain Xfell.");
  await markdownSwitch(page);
  await expect(scroll(page)).toBeFocused();
  await page.keyboard.type("Y");
  await expect(scroll(page)).toContainText("Rain XYfell.");
  // At the paragraph's end too.
  await page.keyboard.press("End");
  await markdownSwitch(page);
  await expect(source(page)).toBeFocused();
  await page.keyboard.type("Z");
  await expect(source(page)).toContainText("Rain XYfell.Z");
  await markdownSwitch(page);
  await expect(scroll(page)).toBeFocused();
  await page.keyboard.type("W");
  await expect(scroll(page)).toContainText("Rain XYfell.ZW");
});

test("a Scroll opened in Markdown: keys typed at once after the switch back go into the text", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page);
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(3);
  await markdownSwitch(page);
  await expect(source(page)).toBeFocused();
  // Opened again, the page has yet to load the usual view.
  const load = await holdRequests(page, /ScrollEditor/);
  await page.reload();
  await source(page).getByText("Rain fell.").click();
  await page.keyboard.press("End");
  await markdownSwitch(page);
  await page.keyboard.type(" One");
  await expect(source(page)).toContainText("Rain fell. One");
  const release = await holdFrames(page);
  load();
  await expect(scroll(page)).toBeFocused();
  await page.keyboard.type(" two");
  await release();
  await expect(scroll(page)).toContainText("Rain fell. One two");
});

test("a Scroll switched to Markdown the moment it's on the page opens there, and keys typed at once go into the text", async ({
  page,
}) => {
  await page.clock.install();
  const load = await holdRequests(page, /ScrollEditor/);
  await openWithScrolls(page);
  await importScroll(page);
  const loaded = (files: string[]) =>
    page.evaluate(
      (files) => Promise.all(files.map((file) => import(file))).then(() => {}),
      files,
    );
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await folderName(page, "Novel").click();
  await expect(page.getByText("Opening…")).toBeVisible();
  // Pointing at the switch loads the Markdown view.
  await button(page, "Markdown").hover();
  await loaded(["/src/ui/ScrollSource.tsx", "/src/ui/proofreadPlaces.ts"]);
  load();
  await loaded(["/src/ui/ScrollEditor.tsx"]);
  await button(page, "Markdown").evaluate(async (markdown: HTMLElement) => {
    // React has drawn the Scroll once the messages it works by are through.
    for (let i = 0; i < 5; i++)
      await new Promise((done) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = done;
        port2.postMessage(null);
      });
    // The click comes as the Scroll gets on the page, before anything else.
    new MutationObserver((_, observer) => {
      if (!document.querySelector(".scroll-editor")) return;
      observer.disconnect();
      markdown.click();
    }).observe(document.body, { childList: true, subtree: true });
  });
  await expect(page.locator(".scroll-editor")).toHaveCount(0);
  // React puts it there only 300 ms after "Opening…".
  await page.clock.runFor(300);
  await page.clock.resume();
  await expect(source(page)).toBeFocused();
  await page.keyboard.type("At once. ");
  await expect(source(page)).toContainText("At once. ");
});

test("in a Scroll, text that starts like a Markdown mark stays text through a visit to Markdown", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page);
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(3);
  await scroll(page).getByText("Rain fell.").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("1986. A year");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.insertText("- b");
  await markdownSwitch(page);
  await expect(source(page)).toBeFocused();
  await page.keyboard.type("X");
  await expect(source(page)).toContainText("1986\\. A year");
  await expect(source(page)).toContainText("\\- bX");
  await markdownSwitch(page);
  await expect(scroll(page).locator("p").last()).toHaveText("1986. A year- bX");
  await expect(scroll(page).locator("ol, ul")).toHaveCount(0);
  await expect
    .poll(async () => (await stored(page)).Middle.markdown)
    .toBe("# Storm\n\nRain fell.\n\n1986\\. A year  \n\\- bX");
});

test("in a Scroll's Markdown view, deleting or pasting across a boundary keeps each file's own text", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page);
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(3);
  await markdownSwitch(page);
  await expect(boundaries(page)).toHaveCount(3);
  const before = await stored(page);

  // A paste over the boundary between Beginning and Middle: each file
  // loses its part of the selection, and the paste goes into the first.
  await selectInSource(page, "dark", "orm");
  await page.evaluate(() => {
    const view = (document.querySelector(".scroll-source .cm-content") as any)
      .cmTile.root.view;
    view.dispatch({
      ...view.state.replaceSelection("pasted"),
      userEvent: "input.paste",
    });
  });
  await expect(boundaries(page)).toHaveText([
    "Later / Ending",
    "Beginning",
    "Middle",
  ]);
  await expect
    .poll(
      async () => {
        const files = await stored(page);
        return [files.Beginning.markdown, files.Middle.markdown];
      },
      { timeout: 10000 },
    )
    .toEqual(["It was a pasted", "orm\n\nRain fell.\n"]);
  expect((await stored(page)).Ending).toEqual(before.Ending);

  // A selection from Ending into Beginning, deleted with Backspace.
  await selectInSource(page, "came", "was");
  await page.keyboard.press("Backspace");
  await expect(boundaries(page)).toHaveText([
    "Later / Ending",
    "Beginning",
    "Middle",
  ]);
  await expect
    .poll(
      async () => {
        const files = await stored(page);
        return [files.Ending.markdown, files.Beginning.markdown];
      },
      { timeout: 10000 },
    )
    .toEqual(["Dawn ", "was a pasted"]);
  expect((await stored(page)).Middle.markdown).toBe("orm\n\nRain fell.\n");

  // Backspace at the start of a file stops at its boundary.
  await selectInSource(page, "was", "was");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("It ");
  await expect
    .poll(async () => (await stored(page)).Beginning.markdown, {
      timeout: 10000,
    })
    .toBe("It was a pasted");
  expect((await stored(page)).Ending.markdown).toBe("Dawn ");
});

test("in a Scroll's Markdown view, text dragged from one file drops into another, and a change reaching across files is refused with a note", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importScroll(page);
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(3);
  await markdownSwitch(page);
  await expect(boundaries(page)).toHaveCount(3);
  /** Dispatches changes at the first place of each text, as the editor's
   *  own drag and drop or formatting would. */
  const change = (
    edits: { at: string; skip?: number; remove?: number; insert?: string }[],
    userEvent: string,
  ) =>
    page.evaluate(
      ([edits, userEvent]) => {
        const view = (
          document.querySelector(".scroll-source .cm-content") as any
        ).cmTile.root.view;
        const text: string = view.state.sliceDoc();
        view.dispatch({
          changes: edits.map((e) => {
            const from = text.indexOf(e.at) + (e.skip ?? 0);
            return { from, to: from + (e.remove ?? 0), insert: e.insert };
          }),
          userEvent,
        });
      },
      [edits, userEvent] as const,
    );

  // "dark " moves from Beginning to Middle.
  await change(
    [
      { at: "dark ", remove: 5 },
      { at: "Rain", insert: "dark " },
    ],
    "move.drop",
  );
  // Text dropped on Beginning's name lands at the start of Beginning.
  await page
    .locator(".scroll-source .scroll-title", { hasText: /^Beginning$/ })
    .evaluate((title) => {
      const data = new DataTransfer();
      data.setData("text/plain", "came ");
      const box = title.getBoundingClientRect();
      const at = {
        bubbles: true,
        cancelable: true,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
        dataTransfer: data,
      };
      title.dispatchEvent(new DragEvent("dragover", at));
      title.dispatchEvent(new DragEvent("drop", at));
    });
  await expect
    .poll(
      async () => {
        const files = await stored(page);
        return [
          files.Ending.markdown,
          files.Beginning.markdown,
          files.Middle.markdown,
        ];
      },
      { timeout: 10000 },
    )
    .toEqual([
      "Dawn came.\n",
      "came It was a night.\n",
      "# Storm\n\ndark Rain fell.\n",
    ]);
  const before = await stored(page);

  // A selection across files, dragged or formatted: nothing changes, and
  // a note says why.
  const note = page.locator(".scroll-refusal");
  await change(
    [
      { at: "night", remove: 15 },
      { at: "fell", insert: "night" },
    ],
    "move.drop",
  );
  await expect(note).toHaveText(/reaches across files/);
  await change(
    [{ at: "night", remove: 15, insert: "**night.**" }],
    "input.format",
  );
  await expect(source(page)).toContainText("It was a night.");
  await expect(boundaries(page)).toHaveText([
    "Later / Ending",
    "Beginning",
    "Middle",
  ]);
  expect(await stored(page)).toEqual(before);
});

test("in a Scroll's Markdown view, version history shows the caret's file, and a restore goes to its start", async ({
  page,
}) => {
  test.slow();
  await openWithScrolls(page);
  await importScroll(page);
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(3);
  await markdownSwitch(page);
  await expect(source(page)).toBeVisible();

  await source(page).getByText("Rain fell.").click();
  await viewButton(page, "Version history");
  await expect(historyFile(page)).toHaveText("Middle");
  await history(page).getByRole("button", { name: "Save version" }).click();
  await page.getByRole("textbox", { name: "Version title" }).fill("Rain");
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await expect(history(page).getByText("Rain", { exact: true })).toBeVisible();

  await source(page).getByText("Dawn came.").click();
  await expect(historyFile(page)).toHaveText("Later/Ending");
  await page.keyboard.press("End");
  await page.keyboard.type(" Birds.");
  await source(page).getByText("Rain fell.").click();
  await expect(historyFile(page)).toHaveText("Middle");
  await page.keyboard.press("End");
  await page.keyboard.type(" Wind.");

  await history(page).getByRole("button", { name: /^Rain/ }).click();
  await page
    .getByRole("region", { name: "Version preview" })
    .getByRole("button", { name: "Restore", exact: true })
    .click();
  await expect(source(page)).toBeVisible();
  await expect
    .poll(async () => {
      const files = await stored(page);
      return [files.Middle.markdown, files.Ending.markdown.trimEnd()];
    })
    .toEqual(["# Storm\n\nRain fell.\n", "Dawn came. Birds."]);
  await expect(source(page)).not.toContainText("Wind.");

  await page.keyboard.press("Escape");
  await expect(history(page)).toBeHidden();
  await page.keyboard.type("Then ");
  await expect
    .poll(async () => (await stored(page)).Middle.markdown, {
      timeout: 10000,
    })
    .toBe("Then # Storm\n\nRain fell.\n");

  // The other files kept their undo history: "Birds." goes with Undo,
  // after "Then ", the restore and " Wind.".
  await source(page).getByText("Dawn came. Birds.").click();
  for (let i = 0; i < 4; i++) await page.keyboard.press("ControlOrMeta+z");
  await expect(source(page)).not.toContainText("Birds.");
  await expect
    .poll(
      async () => {
        const files = await stored(page);
        return [files.Ending.markdown, files.Middle.markdown];
      },
      { timeout: 10000 },
    )
    .toEqual(["Dawn came.\n", "# Storm\n\nRain fell.\n"]);
});

for (const view of ["usual", "Markdown"] as const)
  test(`in a Scroll's ${view} view, Undo after a restore takes back the restore, and then what came before it`, async ({
    page,
  }) => {
    test.slow();
    await openWithScrolls(page);
    await importScroll(page);
    await folderName(page, "Novel").click();
    await expect(titles(page)).toHaveCount(3);
    const text =
      view === "usual"
        ? scroll(page)
        : (await markdownSwitch(page), source(page));
    if (view === "Markdown") await expect(text).toBeVisible();
    // As the usual view writes it, without the last line break.
    const middle = async () => (await stored(page)).Middle.markdown.trimEnd();

    await text.getByText("Rain fell.").click();
    await viewButton(page, "Version history");
    await expect(historyFile(page)).toHaveText("Middle");
    await history(page).getByRole("button", { name: "Save version" }).click();
    await page.getByRole("textbox", { name: "Version title" }).fill("Rain");
    await page
      .getByRole("button", { name: "Save version", exact: true })
      .click();
    await expect(
      history(page).getByText("Rain", { exact: true }),
    ).toBeVisible();

    // " fell." deleted, then the version from before restored.
    await text.getByText("Rain fell.").click();
    await page.keyboard.press("End");
    for (let i = 0; i < 6; i++) await page.keyboard.press("Backspace");
    await expect.poll(middle, { timeout: 10000 }).toBe("# Storm\n\nRain");
    await history(page).getByRole("button", { name: /^Rain/ }).click();
    await page
      .getByRole("region", { name: "Version preview" })
      .getByRole("button", { name: "Restore", exact: true })
      .click();
    await expect.poll(middle).toBe("# Storm\n\nRain fell.");

    // Undo: first the restore, then the deletion. Never old text twice.
    await page.keyboard.press("Escape");
    await expect(history(page)).toBeHidden();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(middle, { timeout: 10000 }).toBe("# Storm\n\nRain");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(middle, { timeout: 10000 }).toBe("# Storm\n\nRain fell.");
    await expect(text).toContainText("Rain fell.");
    await expect(text).not.toContainText("fell.Rain");
  });

test.describe("comments in a Scroll", () => {
  test.use({ flags: "comments" });
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  /** Selects from the first `from` to the end of the first `to` in the
   *  Scroll's text, as the editor counts. */
  async function selectInScroll(page: Page, from: string, to = from) {
    await page.evaluate(
      ([from, to]) => {
        const ed = (document.querySelector(".scroll-editor .tiptap") as any)
          .editor;
        const find = (words: string) => {
          let at = -1;
          ed.state.doc.descendants((node: any, pos: number) => {
            if (at >= 0 || !node.isText) return;
            const i = node.text.indexOf(words);
            if (i >= 0) at = pos + i;
          });
          if (at < 0) throw new Error(`“${words}” is not in the Scroll`);
          return at;
        };
        ed.commands.focus();
        ed.commands.setTextSelection({
          from: find(from),
          to: find(to) + to.length,
        });
      },
      [from, to],
    );
  }
  async function comment(page: Page, words: string, note: string) {
    await selectInScroll(page, words);
    await page.keyboard.press(`${mod}+Alt+KeyM`);
    const field = page.getByRole("textbox", { name: "Comment", exact: true });
    await expect(field).toBeFocused();
    await field.fill(note);
    await field.press(`${mod}+Enter`);
    await expect(field).toHaveCount(0);
  }
  /** Each file's comments as stored: their notes and passages. */
  async function storedComments(page: Page) {
    const w = await savedWorkspace(page);
    return Object.fromEntries(
      w.docs
        .filter((d: any) => d.folder.startsWith("Novel"))
        .map((d: any) => [
          d.title,
          (d.comments ?? []).map((c: any) => [c.text, c.anchor.text]),
        ]),
    );
  }

  test("a comment goes on the file the selection is in, shows in place, and a selection across files gets a note instead", async ({
    page,
  }) => {
    await openWithScrolls(page);
    await importScroll(page);
    await folderName(page, "Novel").click();
    await expect(titles(page)).toHaveCount(3);

    await comment(page, "Rain", "Wet");
    await comment(page, "Dawn", "Early");
    await expect(page.locator(".scroll-editor .comment-anchor")).toHaveText([
      "Dawn",
      "Rain",
    ]);
    await expect
      .poll(() => storedComments(page))
      .toEqual({
        Beginning: [],
        Middle: [["Wet", "Rain"]],
        Ending: [["Early", "Dawn"]],
      });
    // Placed in Middle's own text, as Middle alone counts it.
    const w = await savedWorkspace(page);
    const middle = w.docs.find((d: any) => d.title === "Middle");
    expect(middle.comments[0].anchor.offset).toBe("Storm\n".length);

    // The list shows the Scroll's comments in page order.
    await page.getByRole("button", { name: "Comments, 2 open" }).click();
    const panel = page.getByRole("dialog", { name: "Comments" });
    await expect(panel.locator(".comments-list > li")).toHaveCount(2);
    await expect(panel.locator(".comments-list > li").first()).toContainText(
      "Early",
    );
    await expect(panel.locator(".comments-list > li").last()).toContainText(
      "Wet",
    );
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);

    // Across two files: a note in the button's place, and no comment.
    await selectInScroll(page, "night", "Storm");
    await expect(
      page.getByRole("status").filter({ hasText: "reaches across files" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Add comment/ }),
    ).toHaveCount(0);
    await page.keyboard.press(`${mod}+Alt+KeyM`);
    await expect(
      page.getByRole("textbox", { name: "Comment", exact: true }),
    ).toHaveCount(0);
    await selectInScroll(page, "dark");
    await expect(
      page.getByRole("status").filter({ hasText: "reaches across files" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /^Add comment/ }),
    ).toBeVisible();
    expect((await storedComments(page)).Beginning).toEqual([]);

    // Typing ahead of a passage moves it with the text, in its file.
    await selectInScroll(page, "Rain");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("Cold ");
    await expect
      .poll(async () => {
        const w = await savedWorkspace(page);
        return w.docs.find((d: any) => d.title === "Middle").comments[0].anchor
          .offset;
      })
      .toBe("Storm\nCold ".length);

    // Middle alone shows its comment on the same words.
    await page.getByRole("button", { name: "Middle", exact: true }).click();
    await expect(page.locator(".tiptap .comment-anchor")).toHaveText("Rain");
  });

  test("a backup restored while a Scroll is open shows its own comments there", async ({
    page,
  }) => {
    await openWithScrolls(page);
    await importScroll(page);
    await folderName(page, "Novel").click();
    await expect(titles(page)).toHaveCount(3);
    await comment(page, "Rain", "Wet");
    const highlights = page.locator(".scroll-editor .comment-anchor");
    await expect(highlights).toHaveText(["Rain"]);
    const backup = await backUp(page);

    // A deleted, B added, with no change to the text. The list is still
    // open from adding A: its button would close it.
    const panel = page.getByRole("dialog", { name: "Comments" });
    await expect(panel).toBeVisible();
    const card = panel.getByRole("article", { name: "Comment: Wet" });
    await card
      .getByRole("button", { name: "More actions", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await card.getByRole("button", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Close comments" }).click();
    await expect(panel).toHaveCount(0);
    await comment(page, "Dawn", "Early");
    await expect(highlights).toHaveText(["Dawn"]);

    await page
      .locator("input[type=file]")
      .nth(2)
      .setInputFiles({
        name: "backup.json",
        mimeType: "application/json",
        buffer: Buffer.from(backup),
      });
    await expect(highlights).toHaveText(["Rain"]);
    await expect(
      page.getByRole("button", { name: "Comments, 1 open" }),
    ).toBeVisible();
    // An edit after it keeps the comment on its passage.
    await selectInScroll(page, "fell");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type(" hard");
    await expect
      .poll(async () => {
        const w = await savedWorkspace(page);
        return w.docs
          .find((d: any) => d.title === "Middle")
          .comments.map((c: any) => [c.text, c.anchor.text, !!c.orphaned]);
      })
      .toEqual([["Wet", "Rain", false]]);
  });

  test("a restored version of a file in a Scroll keeps its comments on their words", async ({
    page,
  }) => {
    await openWithScrolls(page);
    await importScroll(page);
    await folderName(page, "Novel").click();
    await expect(titles(page)).toHaveCount(3);
    await comment(page, "fell", "Hard");
    // A version saved before a change, then restored: read from Markdown,
    // without the passage's mark.
    await viewButton(page, "Version history");
    const history = page.getByRole("dialog", { name: /^Version history/ });
    await history.getByRole("button", { name: "Save version" }).click();
    await page.getByRole("textbox", { name: "Version title" }).fill("Before");
    await page
      .getByRole("button", { name: "Save version", exact: true })
      .click();
    await selectInScroll(page, "Rain");
    await page.keyboard.type("Snow");
    await expect(page.locator(".scroll-editor .comment-anchor")).toHaveText(
      "fell",
    );
    await history.getByRole("button", { name: /^Before/ }).click();
    await page
      .getByRole("region", { name: "Version preview" })
      .getByRole("button", { name: "Restore", exact: true })
      .click();
    await expect(scroll(page)).toContainText("Rain fell.");
    await expect(page.locator(".scroll-editor .comment-anchor")).toHaveText(
      "fell",
    );
    // Still on its passage once the Scroll has followed it.
    await page.keyboard.press("Escape");
    await selectInScroll(page, "Rain");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("Grey ");
    await expect
      .poll(async () => {
        const w = await savedWorkspace(page);
        return w.docs
          .find((d: any) => d.title === "Middle")
          .comments.map((c: any) => [
            c.anchor.text,
            c.anchor.offset,
            !!c.orphaned,
          ]);
      })
      .toEqual([["fell", "Storm\nGrey Rain ".length, false]]);
  });
});
