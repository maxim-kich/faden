import { test, expect, type Locator, type Page } from "./test";
import { dialogClosed, followDialogs } from "./helpers";
async function createFile(page: Page, title: string) {
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page
    .getByRole("textbox", { name: "File name", exact: true })
    .fill(title);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue(title);
}
const names = (page: Page) =>
  page.locator("nav[aria-label=Documents] .tree-name > span");
const row = (page: Page, name: string) =>
  page.locator(".tree-row", {
    has: page.locator(".tree-name > span", {
      hasText: new RegExp(`^${name}$`),
    }),
  });
// A closing menu still covers the tree for a moment.
async function menuClosed(page: Page) {
  await expect(page.locator("[data-slot=dropdown-menu-content]")).toHaveCount(
    0,
  );
}
async function saved(page: Page) {
  await expect(page.locator(".save-indicator")).toHaveText("Saved", {
    timeout: 15000,
  });
}

test("files can be put in the writer's own order by drag or keyboard, and it lasts", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  for (const name of ["Chapter 2", "Chapter 3", "Chapter 1"])
    await createFile(page, name);
  // Each new one is last.
  await expect(names(page)).toHaveText([
    "Untitled",
    "Chapter 2",
    "Chapter 3",
    "Chapter 1",
  ]);

  // Dragging onto the upper edge of a row shows a line, then puts it there.
  const target = row(page, "Chapter 2");
  const box = (await target.boundingBox())!;
  await row(page, "Chapter 1").hover();
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + 4, { steps: 4 });
  await page.mouse.move(box.x + 40, box.y + 3, { steps: 2 });
  await expect(target).toHaveClass(/drop-before/);
  await page.mouse.up();
  await expect(names(page)).toHaveText([
    "Untitled",
    "Chapter 1",
    "Chapter 2",
    "Chapter 3",
  ]);
  await expect(page.locator(".drop-before, .drop-after")).toHaveCount(0);
  // Reloading also clears the drag WebKit's test driver leaves behind.
  await saved(page);
  await page.reload();
  await expect(names(page)).toHaveText([
    "Untitled",
    "Chapter 1",
    "Chapter 2",
    "Chapter 3",
  ]);

  // Alt+↓ moves the focused file one place down and keeps it focused.
  const chapter3 = page.getByRole("button", { name: "Chapter 3", exact: true });
  await page
    .getByRole("button", { name: "Chapter 1", exact: true })
    .press("Alt+ArrowDown");
  await expect(names(page)).toHaveText([
    "Untitled",
    "Chapter 2",
    "Chapter 1",
    "Chapter 3",
  ]);
  await expect(
    page.getByRole("button", { name: "Chapter 1", exact: true }),
  ).toBeFocused();
  // The row menu's Move up does the same.
  await page
    .getByRole("button", { name: "File actions: Chapter 3", exact: true })
    .click();
  await page.getByRole("menuitem", { name: /^Move up/ }).click();
  await menuClosed(page);
  await expect(names(page)).toHaveText([
    "Untitled",
    "Chapter 2",
    "Chapter 3",
    "Chapter 1",
  ]);
  await expect(chapter3).toBeVisible();

  await saved(page);
  await page.reload();
  await expect(names(page)).toHaveText([
    "Untitled",
    "Chapter 2",
    "Chapter 3",
    "Chapter 1",
  ]);

  // Renaming keeps the place: there is no alphabetical sort, only the
  // writer's own order.
  await page.getByRole("button", { name: "Chapter 2", exact: true }).click();
  const title = page.getByRole("textbox", {
    name: "Document title",
    exact: true,
  });
  await title.fill("Zebra");
  await title.press("Tab");
  await expect(names(page)).toHaveText([
    "Untitled",
    "Zebra",
    "Chapter 3",
    "Chapter 1",
  ]);
  await page
    .getByRole("button", { name: "File actions: Chapter 1", exact: true })
    .click();
  await expect(page.getByRole("menuitem", { name: /Sort/ })).toHaveCount(0);
  await expect(
    page.getByRole("menuitem", { name: /^Move down/ }),
  ).toBeDisabled();
});

test("a folder dragged between files keeps its contents and lands in place", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await followDialogs(page);
  await createFile(page, "Afterword");
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Folder name", exact: true })
    .fill("Part One");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await dialogClosed(page);
  await page
    .getByRole("button", { name: "Folder actions: Part One", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "New file", exact: true }).click();
  await page
    .getByRole("textbox", { name: "File name", exact: true })
    .fill("Scene");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Scene");
  await expect(names(page)).toHaveText([
    "Untitled",
    "Afterword",
    "Part One",
    "Scene",
  ]);
  // Above the first file: the folder moves before both files.
  const target = row(page, "Untitled");
  const box = (await target.boundingBox())!;
  await row(page, "Part One").hover();
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + 4, { steps: 4 });
  await page.mouse.move(box.x + 40, box.y + 3, { steps: 2 });
  await expect(target).toHaveClass(/drop-before/);
  await page.mouse.up();
  await expect(names(page)).toHaveText([
    "Part One",
    "Scene",
    "Untitled",
    "Afterword",
  ]);
  await saved(page);
  await page.reload();
  await expect(names(page)).toHaveText([
    "Part One",
    "Scene",
    "Untitled",
    "Afterword",
  ]);
  // Renaming the folder in place keeps its spot.
  await page
    .getByRole("button", { name: "Folder actions: Part One", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Folder name", exact: true })
    .fill("Act I");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(names(page)).toHaveText([
    "Act I",
    "Scene",
    "Untitled",
    "Afterword",
  ]);
  await saved(page);
  await page.reload();
  await expect(names(page)).toHaveText([
    "Act I",
    "Scene",
    "Untitled",
    "Afterword",
  ]);
});

test("a new folder is last, and open folders can be put in any order, also below the last one", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await followDialogs(page);
  for (const name of ["Zoo", "Middle", "Attic"]) {
    await page.getByRole("button", { name: "New folder", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Folder name", exact: true })
      .fill(name);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await dialogClosed(page);
  }
  await expect(names(page)).toHaveText(["Untitled", "Zoo", "Middle", "Attic"]);
  await page
    .getByRole("button", { name: "Folder actions: Attic", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "New file", exact: true }).click();
  await page
    .getByRole("textbox", { name: "File name", exact: true })
    .fill("Scene");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await dialogClosed(page);
  await expect(names(page)).toHaveText([
    "Untitled",
    "Zoo",
    "Middle",
    "Attic",
    "Scene",
  ]);
  // Below the last file of the open "Attic": after "Attic", not in it, and
  // the line starts where the folders do.
  const target = row(page, "Scene");
  const box = (await target.boundingBox())!;
  await row(page, "Zoo").hover();
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + box.height - 5, { steps: 4 });
  await page.mouse.move(box.x + 40, box.y + box.height - 4, { steps: 2 });
  await expect(target).toHaveClass(/drop-after/);
  expect(
    await target.evaluate((el) =>
      getComputedStyle(el).getPropertyValue("--drop-depth"),
    ),
  ).toBe("0");
  await page.mouse.up();
  const after = ["Untitled", "Middle", "Attic", "Scene", "Zoo"];
  await expect(names(page)).toHaveText(after);
  await expect(row(page, "Zoo")).toHaveCSS("--depth", "0");
  await saved(page);
  await page.reload();
  await expect(names(page)).toHaveText(after);
  // The lower edge of an open folder with nothing in it is below it.
  const empty = row(page, "Zoo");
  const edge = (await empty.boundingBox())!;
  await row(page, "Middle").hover();
  await page.mouse.down();
  await page.mouse.move(edge.x + 40, edge.y + edge.height - 5, { steps: 4 });
  await page.mouse.move(edge.x + 40, edge.y + edge.height - 4, { steps: 2 });
  await expect(empty).toHaveClass(/drop-after/);
  await page.mouse.up();
  await expect(names(page)).toHaveText([
    "Untitled",
    "Attic",
    "Scene",
    "Zoo",
    "Middle",
  ]);
});

test("replace in all files lists files in the tree's order", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  for (const name of ["Alpha", "Beta", "Gamma"]) {
    await createFile(page, name);
    await page.locator(".tiptap").fill(`Anna in ${name}.`);
  }
  await page
    .getByRole("button", { name: "Gamma", exact: true })
    .press("Alt+ArrowUp");
  await page
    .getByRole("button", { name: "Gamma", exact: true })
    .press("Alt+ArrowUp");
  await expect(names(page)).toHaveText(["Untitled", "Gamma", "Alpha", "Beta"]);
  await page.keyboard.press("ControlOrMeta+Shift+h");
  const dialog = page.getByRole("dialog", { name: "Replace in all files" });
  await dialog.getByRole("textbox", { name: "Find in all files" }).fill("Anna");
  await expect(dialog.locator(".project-replace-title")).toHaveText([
    "Gamma",
    "Alpha",
    "Beta",
  ]);
});

test("the search is underlined and Esc leaves it, open folders have a turned chevron and a guide line, the open file's row is plain, and every hover is one fill", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await followDialogs(page);
  // The new file and folder buttons sit beside the "Library" heading.
  const heading = page.locator(".tree-heading");
  await expect(heading).toHaveText("Library");
  await heading
    .getByRole("button", { name: "New folder", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Folder name", exact: true })
    .fill("Part/Inner");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await dialogClosed(page);
  const search = await page.locator(".file-search").evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      background: style.backgroundColor,
      top: style.borderTopWidth,
      bottom: style.borderBottomWidth,
    };
  });
  expect(search).toEqual({
    background: "rgba(0, 0, 0, 0)",
    top: "0px",
    bottom: "1px",
  });
  const folder = page.locator(".tree-folder", {
    has: page.locator(".tree-name > span", { hasText: /^Part$/ }),
  });
  const look = () =>
    folder.evaluate((el) => {
      const content = el.querySelector(
        ":scope > [data-slot=collapsible-content]",
      );
      return {
        turn: getComputedStyle(el.querySelector(".tree-turn")!).rotate,
        // Shown only while the folder's files are.
        guide: content?.getClientRects().length
          ? getComputedStyle(content, "::before").width
          : null,
      };
    });
  await expect.poll(look).toEqual({ turn: "90deg", guide: "1px" });
  // The open file's row: the sheet's paper, no accent and no bar.
  const selected = page.locator(".tree-row.selected");
  await expect(selected).toContainText("Untitled");
  expect(
    await selected.evaluate((el) => ({
      background: getComputedStyle(el).backgroundColor,
      bar: getComputedStyle(el, "::before").content,
      border: getComputedStyle(el).borderLeftWidth,
    })),
  ).toEqual({ background: "rgb(255, 254, 251)", bar: "none", border: "0px" });
  // Closed, the chevron turns back and the guide line goes with the files.
  await folder.locator(".tree-name").first().click();
  await expect.poll(look).toEqual({ turn: "none", guide: null });
  // Esc clears the search and gives focus back to where it was.
  const openRow = selected.locator(".tree-name");
  await openRow.focus();
  const field = page.getByRole("textbox", { name: "Search files" });
  await field.click();
  await field.fill("Untitled");
  await expect(page.locator(".tree-heading")).toHaveCount(0);
  await field.press("Escape");
  await expect(field).toHaveValue("");
  await expect(openRow).toBeFocused();
  // One hover fill: a row, Settings and the statistics button.
  const fill = async (locator: Locator) => {
    await locator.hover();
    return expect
      .poll(() =>
        locator.evaluate((el) => getComputedStyle(el).backgroundColor),
      )
      .toBe("rgb(216, 212, 205)");
  };
  await fill(page.locator(".tree-row", { hasText: "Part" }));
  await fill(page.getByRole("button", { name: "Settings", exact: true }));
  await fill(page.locator(".stats-trigger"));
  await fill(heading.getByRole("button", { name: "New file", exact: true }));
  // The chevron rail: at every level, icons line up whether the row is a
  // file or a folder, each level steps in 16px, and a folder's guide line
  // runs through its chevron's centre. It has the search line's color.
  await folder.locator(".tree-name").first().click();
  await expect.poll(look).toEqual({ turn: "90deg", guide: "1px" });
  const rail = await page.evaluate(() => {
    const left = (el: Element) => el.getBoundingClientRect().left;
    const rows = [...document.querySelectorAll(".tree-row")];
    const icons = rows.map((row) => {
      const depth = Number(getComputedStyle(row).getPropertyValue("--depth"));
      const icon = row.querySelector(".tree-name > svg:not(.tree-turn)")!;
      return Math.round(left(icon) - left(row) - depth * 16);
    });
    const guides = [
      ...document.querySelectorAll(
        ".tree-folder > [data-slot=collapsible-content]",
      ),
    ]
      .filter((content) => content.getClientRects().length)
      .map((content) => {
        const chevron = content.parentElement!.querySelector(".tree-turn")!;
        const box = chevron.getBoundingClientRect();
        const line = getComputedStyle(content, "::before");
        const x = left(content) + parseFloat(line.left) + 0.5;
        return {
          off: Math.round(x - (box.left + box.width / 2)),
          color: line.backgroundColor,
        };
      });
    return {
      icons: [...new Set(icons)],
      guides,
      search: getComputedStyle(document.querySelector(".file-search")!)
        .borderBottomColor,
    };
  });
  expect(rail.icons).toEqual([22]);
  expect(rail.guides.length).toBeGreaterThan(1);
  for (const guide of rail.guides)
    expect(guide).toEqual({ off: 0, color: rail.search });
  // While the statistics are open, their button is on, with the one
  // toggle fill (a tint of the text), not the open row's tile.
  const stats = page.locator(".stats-trigger");
  await stats.click();
  await expect(stats).toHaveAttribute("aria-expanded", "true");
  await page.mouse.move(600, 400);
  await expect
    .poll(() =>
      stats.evaluate((el) => {
        const probe = document.createElement("i");
        probe.style.backgroundColor = "var(--toggle-on)";
        document.body.append(probe);
        const on = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return getComputedStyle(el).backgroundColor === on;
      }),
    )
    .toBe(true);
});

test("on a phone, Esc in a search clears it and keeps the file sheet open; elsewhere, or with nothing to clear, Esc closes it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await page.getByRole("button", { name: "Show files", exact: true }).click();
  const sheet = page.locator('[data-slot="sheet-content"]');
  await expect(sheet).toBeVisible();
  const field = sheet.getByRole("textbox", { name: "Search files" });
  await field.fill("Untitled");
  await field.press("Escape");
  await expect(field).toHaveValue("");
  // Open, not closing: a closing sheet stays visible while it slides away.
  await expect(sheet).toHaveAttribute("data-state", "open");
  // The open file's row has focus again, inside the sheet.
  await expect(sheet.locator('.tree-name[aria-current="page"]')).toBeFocused();
  // Esc from the clear button isn't the search's: the sheet closes.
  await field.fill("Untitled");
  await field.press("Tab");
  await expect(
    sheet.getByRole("button", { name: "Clear search", exact: true }),
  ).toBeFocused();
  // Its tooltip, shown on keyboard focus, takes the first Esc, as anywhere.
  await expect(page.getByRole("tooltip")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  // With nothing to clear, Esc closes the sheet as before.
  await page.getByRole("button", { name: "Show files", exact: true }).click();
  await expect(sheet).toHaveAttribute("data-state", "open");
  await field.fill("");
  await field.focus();
  await field.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("folders are named and renamed by name alone, and moved with Move", async ({
  page,
}) => {
  test.slow();
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await followDialogs(page);
  const dialog = page.getByRole("dialog");
  const field = dialog.getByRole("textbox", { name: "Folder name" });
  const title = page.getByRole("textbox", { name: "Document title" });
  const menu = async (label: string, item?: string) => {
    await page.getByRole("button", { name: label, exact: true }).click();
    if (item)
      await page.getByRole("menuitem", { name: item, exact: true }).click();
  };
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  const closed = () => dialogClosed(page);
  for (const name of ["Novel", "Archive"]) {
    await menu("New folder");
    await field.fill(name);
    await button("Create").click();
    await closed();
  }
  // The menus: short names, the same for files.
  const items = page.getByRole("menuitem");
  await menu("Folder actions: Novel");
  await expect(items).toHaveText([
    "New file",
    "New folder",
    "Rename",
    "Move",
    "Export",
    "Move up",
    "Move down",
    "Delete",
  ]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await menu("File actions: Untitled");
  await expect(items).toHaveText([
    "Rename",
    "Move",
    "Move up",
    "Move down",
    "Delete",
  ]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  // A new folder in another asks only for its name.
  await menu("Folder actions: Novel", "New folder");
  await expect(field).toHaveValue("");
  await expect(dialog).toContainText("New folder in “Novel”");
  await field.fill("Drafts");
  await page.keyboard.press("Enter");
  await closed();
  // So does a new file in it, and it lands there.
  await menu("Folder actions: Novel/Drafts", "New file");
  await dialog.getByRole("textbox", { name: "File name" }).fill("Scene");
  await page.keyboard.press("Enter");
  await closed();
  await expect(title).toHaveAttribute("title", "Novel/Drafts/Scene.md");

  // Renaming shows only the name, chosen, and can't move the folder.
  await menu("Folder actions: Novel/Drafts", "Rename");
  await expect(field).toHaveValue("Drafts");
  await expect(field).toBeFocused();
  await field.fill("Archive/Chapters");
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText(
    "Enter a folder name without slashes.",
  );
  await field.fill("Chapters");
  await button("Rename").click();
  await closed();
  await expect(title).toHaveAttribute("title", "Novel/Chapters/Scene.md");
  // A renamed folder is a new row too.
  await expect(row(page, "Chapters").locator(".tree-name")).toBeFocused();

  // A folder can't move into itself, what is inside it, or where it is.
  const options = dialog.getByRole("option");
  const names = () => options.locator("span.block").allTextContents();
  await menu("Folder actions: Novel", "Move");
  await expect(
    dialog.getByRole("combobox", { name: "Find a folder" }),
  ).toBeFocused();
  await expect.poll(names).toEqual(["Archive"]);
  // Enter does nothing until a folder is chosen.
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await closed();
  const archive = row(page, "Archive").locator(".tree-name");
  await archive.click();
  await expect(archive).toHaveAttribute("aria-expanded", "false");
  await menu("Folder actions: Novel/Chapters", "Move");
  await expect.poll(names).toEqual(["Top level", "Archive"]);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(dialog.getByRole("option", { selected: true })).toContainText(
    "Archive",
  );
  await page.keyboard.press("Enter");
  await closed();
  await expect(title).toHaveAttribute("title", "Archive/Chapters/Scene.md");
  // Its menu button is gone; focus goes to the folder in its new place,
  // which opens if it was closed.
  await expect(archive).toHaveAttribute("aria-expanded", "true");
  await expect(row(page, "Chapters").locator(".tree-name")).toBeFocused();

  // A folder of that name already there: the dialog stays and says so.
  await menu("Folder actions: Novel", "New folder");
  await field.fill("Chapters");
  await page.keyboard.press("Enter");
  await closed();
  await menu("Folder actions: Archive/Chapters", "Move");
  await dialog.getByRole("option", { name: "Novel Top level" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "That folder already exists.",
  );
  // To the top level, by typing.
  await dialog.getByRole("combobox").fill("top");
  await expect.poll(names).toEqual(["Top level"]);
  await page.keyboard.press("Enter");
  await closed();
  await expect(title).toHaveAttribute("title", "Chapters/Scene.md");

  // Files move the same way.
  await menu("File actions: Scene", "Move");
  await options.filter({ hasText: "Archive" }).click();
  await closed();
  await expect(title).toHaveAttribute("title", "Archive/Scene.md");
  await expect(row(page, "Scene").locator(".tree-name")).toBeFocused();
  // A deleted file leaves no row; focus goes to the open file's.
  await menu("File actions: Scene", "Delete");
  await button("Move to Trash").click();
  await closed();
  await expect(row(page, "Untitled").locator(".tree-name")).toBeFocused();
});

test("a folder that only a file's path makes is never merged into by a move, rename or new folder", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await followDialogs(page);
  const doc = (id: string, title: string, folder: string) => ({
    id,
    title,
    folder,
    markdown: `${title} text.`,
    updated: new Date().toISOString(),
    comments: [],
    proposals: [],
    translations: {},
    chat: [],
  });
  // "Archive" and "Archive/Draft" aren't listed; only a file is in them.
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 1,
        docs: [
          doc("one", "One", "Draft"),
          doc("two", "Two", "Archive/Draft"),
          doc("three", "Three", "Archive/Final"),
        ],
        folders: ["Draft"],
        sources: [],
        settings: {
          context: "",
          style: "",
          instructions: "",
          language: "",
          openToLibrary: false,
          fontSize: 20,
        },
        activeId: "one",
        chat: [],
      }),
    ),
  });
  await expect(page.locator(".tiptap")).toHaveText("One text.");
  const tree = ["Archive", "Draft", "Two", "Final", "Three", "Draft", "One"];
  await expect(names(page)).toHaveText(tree);
  const dialog = page.getByRole("dialog");
  const menu = async (label: string, item: string) => {
    await page.getByRole("button", { name: label, exact: true }).click();
    await page.getByRole("menuitem", { name: item, exact: true }).click();
  };
  const refused = async () => {
    await expect(dialog.getByRole("alert")).toHaveText(
      "That folder already exists.",
    );
    await page.keyboard.press("Escape");
    await dialogClosed(page);
    await expect(names(page)).toHaveText(tree);
  };
  // The list offers the same folders the tree shows, this one too.
  await menu("Folder actions: Draft", "Move");
  await dialog.getByRole("option", { name: "Archive Top level" }).click();
  await refused();
  const field = dialog.getByRole("textbox", { name: "Folder name" });
  for (const [label, item, name] of [
    ["Folder actions: Archive/Final", "Rename", "draft"],
    ["Folder actions: Archive", "New folder", "Draft"],
  ]) {
    await menu(label, item);
    await field.fill(name);
    await page.keyboard.press("Enter");
    await refused();
  }
  // A file only joins the files there, and not one of the same name.
  await menu("File actions: One", "Move");
  await dialog.getByRole("option", { name: "Draft Archive" }).click();
  await dialogClosed(page);
  await expect(names(page)).toHaveText([
    "Archive",
    "Draft",
    "Two",
    "One",
    "Final",
    "Three",
    "Draft",
  ]);
  // Nor by dragging. (Last: after any drag, even on a plain page, WebKit's
  // test engine sends the next press no pointerdown, so it opens no menu.)
  const before = await names(page).allTextContents();
  await row(page, "Draft").last().dragTo(row(page, "Archive"));
  await expect(
    page.getByRole("alert").filter({ hasText: "That folder already exists." }),
  ).toBeVisible();
  await expect(names(page)).toHaveText(before);
});

test("a folder edit that would lose or merge files is refused, and the tree stays", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await followDialogs(page);
  const doc = (id: string, title: string, folder: string) => ({
    id,
    title,
    folder,
    markdown: `${title} text.`,
    updated: new Date().toISOString(),
    comments: [],
    proposals: [],
    translations: {},
    chat: [],
  });
  // A title with a slash, from an older backup, makes the path
  // "Final/Scene.md" without a folder "Final". A folder name a disk can't
  // hold can come from one too.
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 1,
        docs: [
          doc("scene", "Scene", "Draft"),
          doc("final", "Final/Scene", ""),
          doc("notes", "Notes", "Book"),
        ],
        folders: ["Book", "Draft", "Old: notes"],
        sources: [],
        settings: {
          context: "",
          style: "",
          instructions: "",
          language: "",
          openToLibrary: false,
          fontSize: 20,
        },
        activeId: "scene",
        chat: [],
      }),
    ),
  });
  await expect(page.locator(".tiptap")).toHaveText("Scene text.");
  const tree = await names(page).allTextContents();
  expect(tree).toContain("Old: notes");
  const dialog = page.getByRole("dialog");
  const menu = async (label: string, item: string) => {
    await page.getByRole("button", { name: label, exact: true }).click();
    await page.getByRole("menuitem", { name: item, exact: true }).click();
  };
  const refused = async (message: string) => {
    await expect(dialog.getByRole("alert")).toHaveText(message);
    await page.keyboard.press("Escape");
    await dialogClosed(page);
    // What it said goes with it.
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(names(page)).toHaveText(tree);
  };

  // A folder with a file in it can't be deleted, and Delete isn't offered.
  await menu("Folder actions: Book", "Delete");
  await expect(dialog).toContainText(
    "“Book” can't be deleted yet. Move or delete the files inside this folder first.",
  );
  await expect(dialog.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialogClosed(page);
  await expect(names(page)).toHaveText(tree);

  // Renamed, its file would have the other file's path.
  await menu("Folder actions: Draft", "Rename");
  await dialog.getByRole("textbox", { name: "Folder name" }).fill("Final");
  await page.keyboard.press("Enter");
  await refused("A file with that name already exists in the destination.");

  // The Move list never offers the folder itself or a folder inside it, so
  // the same message shows here for a destination with a name a disk can't
  // hold. (Moving a folder into itself is in tests/files-edits.test.js.)
  await menu("Folder actions: Draft", "Move");
  await dialog.getByRole("option", { name: "Old: notes Top level" }).click();
  await refused("Enter a valid folder path outside this folder.");
});

test("an edit draws no other file's row again", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  for (const name of ["One", "Two", "Three"]) await createFile(page, name);
  await saved(page);
  /** The files whose rows were drawn since the last call. React gives an
   *  element new props each time its component is drawn, and only then. */
  const drawn = () =>
    page.locator(".tree-row").evaluateAll((rows) => {
      const seen = ((window as any).seenProps ??= new WeakMap());
      return rows.flatMap((row) => {
        const key = Object.keys(row).find((k) => k.startsWith("__reactProps$"));
        const props = (row as any)[key!];
        const same = seen.get(row) === props;
        seen.set(row, props);
        return same
          ? []
          : [row.querySelector(".tree-name > span")!.textContent];
      });
    });
  expect(await drawn()).toEqual(["Untitled", "One", "Two", "Three"]);
  await page.locator(".tiptap").click();
  await page.keyboard.type("Words.");
  await expect(page.locator(".save-indicator")).toHaveText("Saving…");
  await saved(page);
  expect(await drawn()).toEqual(["Three"]);
  // Opening another file changes the two rows that say which one is open.
  await row(page, "One").locator(".tree-name").click();
  await expect(row(page, "One")).toHaveClass(/selected/);
  await expect(row(page, "Three")).not.toHaveClass(/selected/);
  await saved(page);
  expect(await drawn()).toEqual(["One", "Three"]);
  // A row drawn before the edit still knows what was written since.
  await row(page, "Three").locator(".tree-name").click();
  await expect(page.locator(".tiptap")).toHaveText("Words.");
});
