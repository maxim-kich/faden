// Scrolls: the Settings switch, and the words that follow it.
import { test, expect, type Page } from "./test";
import { savedWorkspace } from "./helpers";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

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

// A Scroll: a folder opened as one page of all its files (behind the flag
// "scrolls" and the switch). One editor holds it; each file is saved on its
// own.

/** Opens the app with Scrolls on: the flag, and the switch in Settings. */
async function openWithScrolls(page: Page) {
  await page.goto("/?flags=scrolls");
  await expect(page.locator(".tiptap")).toBeVisible();
  await (await scrollsSwitch(page)).click();
  await page.keyboard.press("Escape");
  await expect(button(page, "New Scroll")).toBeVisible();
}

/** Imports a folder "Novel" with a nested folder "Later". */
async function importNovel(page: Page, extra: Record<string, string> = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "faden-scroll-"));
  const folder = path.join(root, "Novel");
  await mkdir(path.join(folder, "Later"), { recursive: true });
  const files: Record<string, string> = {
    "Beginning.md": "It was a dark night.\n",
    "Middle.md": "# Storm\n\nRain fell.\n",
    "Later/Ending.md": "Dawn came.\n",
    ...extra,
  };
  for (const [name, text] of Object.entries(files))
    await writeFile(path.join(folder, name), text);
  await page.locator("input[webkitdirectory]").setInputFiles(folder);
  await expect(
    page.getByRole("button", { name: "Ending", exact: true }),
  ).toBeVisible();
  await rm(root, { recursive: true, force: true });
}
const folderName = (page: Page, name: string) =>
  page.locator(".folder-name", {
    has: page.locator("span", { hasText: new RegExp(`^${name}$`) }),
  });
const scroll = (page: Page) => page.locator(".scroll-editor .tiptap");
const titles = (page: Page) =>
  page.locator(".scroll-editor :is(.scroll-title, .scroll-folder)");
/** The stored files of the folder, by title. */
async function stored(page: Page) {
  const w = await savedWorkspace(page);
  return Object.fromEntries(
    w.docs
      .filter((d: any) => d.folder.startsWith("Novel"))
      .map((d: any) => [d.title, { markdown: d.markdown, content: d.content }]),
  );
}

test("a folder's name opens its Scroll and the chevron only opens and closes the folder", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importNovel(page);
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
    "Later",
    "Ending",
    "Beginning",
    "Middle",
  ]);
  await expect(folderName(page, "Novel")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.locator(".document-title")).toHaveText("Novel");
  expect(await stored(page)).toEqual(before);

  // Find works across the Scroll; a file's versions wait for later.
  await page.getByRole("button", { name: "File menu", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Find" })).toHaveCount(1);
  await expect(
    page.getByRole("menuitem", { name: "Version history" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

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
    "Later",
    "Ending",
    "Beginning",
    "Middle",
  ]);
  await expect(scroll(page)).toContainText("It was a dark night. Cold.");

  // A file's name in the panel opens that file alone.
  await page.getByRole("button", { name: "Middle", exact: true }).click();
  await expect(scroll(page)).toHaveCount(0);
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Middle");
});

test("Find steps through every file of the Scroll and Replace all saves each file it changed", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importNovel(page, { "Beginning.md": "The rain began at night.\n" });
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(4);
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
    "Later",
    "Ending",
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
    "Later",
    "Ending",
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
    "Later",
    "Ending",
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
  await importNovel(page);
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(4);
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

test("a selection across two files is deleted from both, keeps both, and comes back with undo", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importNovel(page);
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(4);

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
    "Later",
    "Ending",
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

test("the Scroll follows the panel and keeps what was typed", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importNovel(page);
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
    "Later",
    "Ending",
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
    "Later",
    "Ending",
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
  await importNovel(page);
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
  // Above the folder: two lines move past it.
  await expect(titles(page)).toHaveText([
    "Beginning",
    "Later",
    "Ending",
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

test("a Scroll with a file the visual editor can't show doesn't open, and an empty one says so", async ({
  page,
}) => {
  await openWithScrolls(page);
  await importNovel(page, {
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

test("with the switch off, a folder's name opens and closes it as before", async ({
  page,
}) => {
  await page.goto("/?flags=scrolls");
  await expect(page.locator(".tiptap")).toBeVisible();
  await importNovel(page);
  await folderName(page, "Novel").click();
  await expect(
    page.getByRole("button", { name: "Beginning", exact: true }),
  ).toBeHidden();
  await expect(scroll(page)).toHaveCount(0);
});

test("a reload just after typing in a Scroll warns first, and the text is kept", async ({
  page,
}) => {
  await page.clock.install();
  await openWithScrolls(page);
  await importNovel(page);
  await folderName(page, "Novel").click();
  await expect(titles(page)).toHaveCount(4);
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
