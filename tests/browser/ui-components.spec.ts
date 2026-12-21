import { test, expect, type Page, startFollowingSystem } from "./test";
import {
  animationsDone,
  catchFileChoosers,
  dialogClosed,
  followDialogs,
  holdTimers,
  keys,
  openImport,
  savedWorkspace,
  pressTab,
  settle,
  switchSource,
  tabReachesButtons,
} from "./helpers";
async function openWriter(page: any) {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
}

test("shadcn app and file menus dismiss on outside clicks, Escape and selection", async ({
  page,
}) => {
  await openWriter(page);
  const trigger = page.getByRole("button", { name: "File menu", exact: true });
  await trigger.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.locator(".document-title").click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await trigger.click();
  // Escape is meaningful once the menu has opened and taken focus.
  await expect(page.getByRole("menu")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => !!document.activeElement?.closest('[role="menu"]')),
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(trigger).toBeFocused();
  const actions = page.getByRole("button", {
    name: "File actions: Untitled",
    exact: true,
  });
  await actions.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.locator(".tiptap").click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.keyboard.type("Still writing.");
  await expect(page.locator(".tiptap")).toHaveText("Still writing.");
  await actions.click();
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(
    page.getByRole("dialog", { name: "Rename file", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the shadcn style dropdown closes outside and applies a heading without losing the passage", async ({
  page,
}) => {
  await openWriter(page);
  await page.locator(".tiptap").fill("A selected passage.");
  await page.locator(".tiptap p").click();
  const style = page.getByRole("combobox", { name: /^Text style/ });
  // Closed, it shows a short label and says the full name.
  await expect(style).toHaveText("Aa");
  await expect(style).toHaveAccessibleName("Text style: Normal text");
  // The label fits inside the picker, and the arrow doesn't move with it.
  // The drawn text fits the label's box, which clips what doesn't (half a
  // pixel allowed for rounding), and the arrow stays where it is.
  const layout = () =>
    style.evaluate((trigger) => {
      const value = trigger.querySelector("[data-slot=select-value]")!;
      const range = document.createRange();
      range.selectNodeContents(value);
      const text = range.getBoundingClientRect();
      const slot = value.getBoundingClientRect();
      const arrow = trigger.querySelector("svg")!.getBoundingClientRect();
      const box = trigger.getBoundingClientRect();
      return {
        fits:
          text.left >= slot.left - 0.5 &&
          text.right <= slot.right + 0.5 &&
          slot.right <= arrow.left &&
          arrow.right <= box.right,
        arrow: Math.round(arrow.left - box.left),
      };
    });
  const plain = await layout();
  expect(plain.fits).toBe(true);
  await style.click();
  // Open, the list has the full names.
  await expect(page.getByRole("option")).toHaveText([
    "Normal text",
    "Heading 1",
    "Heading 2",
    "Heading 3",
    "Heading 4",
    "Heading 5",
    "Heading 6",
  ]);
  await expect(page.getByRole("listbox")).toBeVisible();
  // All of them are in view, with nothing to scroll.
  for (const option of await page.getByRole("option").all())
    await expect(option).toBeInViewport({ ratio: 1 });
  // The list listens for clicks outside it a moment after it shows.
  await settle(page);
  await page.locator(".document-title").click({ force: true });
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await style.click();
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await style.click();
  await page.getByRole("option", { name: "Heading 2", exact: true }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(page.locator(".tiptap h2")).toHaveText("A selected passage.");
  await expect(style).toHaveText("H2");
  expect(await layout()).toEqual(plain);
  await expect(style).toHaveAccessibleName("Text style: Heading 2");
  await page.keyboard.type(" Still mine.");
  await expect(page.locator(".tiptap h2")).toContainText("Still mine.");
});

test("folder menus also close outside and dialog keyboard focus stays within the shadcn dialog", async ({
  page,
}) => {
  await openWriter(page);
  await followDialogs(page);
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Folder name", exact: true })
    .fill("Drafts");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await dialogClosed(page);
  await page
    .getByRole("button", { name: "Folder actions: Drafts", exact: true })
    .click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.locator(".tiptap").click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.getByRole("button", { name: "New file", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New file", exact: true });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("textbox", { name: "File name", exact: true }),
  ).toBeFocused();
  // Tab stays in the dialog. (WebKit on macOS reaches only the text field,
  // as Safari does by default, and the dialog ignores ⌥Tab.)
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    expect(
      await dialog.evaluate((node: Element) =>
        node.contains(document.activeElement),
      ),
    ).toBe(true);
  }
  // Escape closes it from its buttons too.
  const close = dialog.getByRole("button", { name: "Cancel", exact: true });
  if (tabReachesButtons(page)) await expect(close).toBeFocused();
  else await close.focus();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("a file tree menu opened just after a dialog closes stays open", async ({
  page,
}) => {
  await openWriter(page);
  await followDialogs(page);
  const newFolder = page.getByRole("button", {
    name: "New folder",
    exact: true,
  });
  await newFolder.click();
  await page
    .getByRole("textbox", { name: "Folder name", exact: true })
    .fill("Drafts");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await dialogClosed(page);
  const dialog = page.getByRole("dialog", { name: "New folder", exact: true });
  // The dialog gives the focus back a moment after it has gone. Held back,
  // that moment lasts until the timers run; with nothing opened meanwhile,
  // the focus goes back to what opened it, as always.
  await newFolder.click();
  await expect(dialog).toBeVisible();
  let release = await holdTimers(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await release();
  await expect(newFolder).toBeFocused();
  // A row's menu opened in that moment keeps the focus, and stays open.
  await newFolder.click();
  await expect(dialog).toBeVisible();
  release = await holdTimers(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  const actions = page.getByRole("button", {
    name: "Folder actions: Drafts",
    exact: true,
  });
  await actions.click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await release();
  await settle(page);
  // Closing, it would stay on the page a moment longer, to fade out.
  await expect(menu).toHaveAttribute("data-state", "open");
  expect(
    await menu.evaluate((node) => node.contains(document.activeElement)),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(actions).toBeFocused();
  // So does a popover, which takes the focus on its own panel.
  await newFolder.click();
  await expect(dialog).toBeVisible();
  release = await holdTimers(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: /Document words and target/ }).click();
  const goals = page.getByRole("dialog", { name: "This document" });
  await expect(goals).toBeVisible();
  await release();
  await settle(page);
  await expect(goals).toHaveAttribute("data-state", "open");
  expect(
    await goals.evaluate((node) => node.contains(document.activeElement)),
  ).toBe(true);
});

test("on a phone, a folder renamed, moved or deleted from the file sheet gives the focus back to its row", async ({
  page,
}) => {
  await openWriter(page);
  await followDialogs(page);
  for (const name of ["Drafts", "Old"]) {
    await page.getByRole("button", { name: "New folder", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Folder name", exact: true })
      .fill(name);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await dialogClosed(page);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Show files", exact: true }).focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "Files", exact: true });
  await expect(sheet).toBeVisible();
  const dialog = page.locator(
    '[role="dialog"]:not([data-slot="sheet-content"])',
  );
  const fromMenu = async (button: string, item: string) => {
    await sheet.getByRole("button", { name: button, exact: true }).focus();
    await page.keyboard.press("Enter");
    await page
      .getByRole("menuitem", { name: item, exact: true })
      .press("Enter");
    await expect(dialog).toBeVisible();
  };
  const row = (path: string) =>
    sheet.locator(`[data-tree-path="${path}"] .tree-name`);
  // Renamed: a new row.
  await fromMenu("Folder actions: Drafts", "Rename");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Notes");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(row("Notes")).toBeFocused();
  // Moved: the row in its new place.
  await fromMenu("Folder actions: Old", "Move");
  await page.keyboard.type("Notes");
  await page.keyboard.press("ArrowDown");
  await expect(dialog.getByRole("option", { selected: true })).toContainText(
    "Notes",
  );
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(row("Notes/Old")).toBeFocused();
  // Deleted: the open file's row.
  await fromMenu("Folder actions: Notes/Old", "Delete");
  await dialog
    .getByRole("button", { name: "Delete", exact: true })
    .press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(sheet.locator('.tree-name[aria-current="page"]')).toBeFocused();
  // A row's menu opened before the focus comes back stays open, here too.
  await fromMenu("Folder actions: Notes", "Rename");
  const release = await holdTimers(page);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Book");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  const actions = sheet.getByRole("button", {
    name: "Folder actions: Book",
    exact: true,
  });
  await actions.click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await release();
  await settle(page);
  await expect(menu).toHaveAttribute("data-state", "open");
  expect(
    await menu.evaluate((node) => node.contains(document.activeElement)),
  ).toBe(true);
});

test("source formatting returns typing focus to the editor after choosing a style", async ({
  page,
}) => {
  await openWriter(page);
  await page.locator(".tiptap").fill("My source paragraph.");
  await switchSource(page);
  const source = page.getByRole("textbox", {
    name: "Markdown source editor",
    exact: true,
  });
  await source.click();
  await page.keyboard.press(keys.documentEnd);
  await page.getByRole("combobox", { name: /^Text style/ }).click();
  await page.getByRole("option", { name: "Heading 2", exact: true }).click();
  await expect(source).toBeFocused();
  await expect(source).toContainText("## My source paragraph.");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type(" More words.");
  await expect(source).toContainText("## My source paragraph. More words.");
});

test("the hide files button lines up with the new file button below it", async ({
  page,
}) => {
  await openWriter(page);
  const hide = await page
    .getByRole("button", { name: "Hide files", exact: true })
    .boundingBox();
  const newFile = await page
    .getByRole("button", { name: "New file", exact: true })
    .boundingBox();
  expect(
    Math.abs(hide!.x + hide!.width - (newFile!.x + newFile!.width)),
  ).toBeLessThanOrEqual(1);
});

test("responsive navigation switches to a dismissible shadcn sheet after focus mode", async ({
  page,
}) => {
  await openWriter(page);
  await page.locator(".tiptap").fill("A mobile manuscript.");
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(page.locator(".app")).toHaveClass(/focus-mode/);
  // Esc, once the screen is filled, leaves both.
  const fullscreen = () => page.evaluate(() => !!document.fullscreenElement);
  await expect.poll(fullscreen).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);
  await expect.poll(fullscreen).toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });
  // Phones keep the manuscript in view; files are one tap away.
  await expect(
    page.getByRole("dialog", { name: "Files", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Show files", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Files", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Hide files", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Files", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Show files", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Files", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Files", exact: true }),
  ).toHaveCount(0);
});

test("choosing a linked file from the toolbar dialog resumes editing in the document", async ({
  page,
}) => {
  await openWriter(page);
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles([
      {
        name: "Draft.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("The first paragraph."),
      },
      {
        name: "Notes.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("Supporting notes."),
      },
    ]);
  await expect(
    page.getByRole("textbox", { name: "Document title", exact: true }),
  ).toHaveValue("Draft");
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  await page
    .getByRole("button", {
      name: /^Link \((Ctrl\+|⌘)K\)$/,
    })
    .click();
  await page.getByRole("option").filter({ hasText: "Notes" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".tiptap")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type(" More writing.");
  await expect(page.locator(".tiptap")).toContainText("More writing.");
});

test("source link insertion returns to the source caret after the dialog closes", async ({
  page,
}) => {
  await openWriter(page);
  await page.locator(".tiptap").fill("My paragraph.");
  await switchSource(page);
  const source = page.getByRole("textbox", {
    name: "Markdown source editor",
    exact: true,
  });
  await source.click();
  await page.keyboard.press(keys.documentEnd);
  await page
    .getByRole("button", {
      name: /^Link \((Ctrl\+|⌘)K\)$/,
    })
    .click();
  await page
    .getByRole("textbox", { name: "Link text", exact: true })
    .fill("Reference");
  await page
    .getByRole("textbox", { name: "Link address", exact: true })
    .fill("Notes.md");
  await page.getByRole("button", { name: "Insert link", exact: true }).click();
  await expect(source).toBeFocused();
  await page.keyboard.type(" More writing.");
  await expect(source).toContainText("[Reference](Notes.md) More writing.");
});

test("a long name in a nested folder keeps the row and its menu inside the sidebar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWriter(page);
  await followDialogs(page);
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Folder name", exact: true })
    .fill("The Lighthouse Keeper/Chapters");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await dialogClosed(page);
  const title = "The night the lamp went out and nobody noticed";
  await page
    .getByRole("button", {
      name: "Folder actions: The Lighthouse Keeper/Chapters",
      exact: true,
    })
    .click();
  await page.getByRole("menuitem", { name: "New file", exact: true }).click();
  await page
    .getByRole("textbox", { name: "File name", exact: true })
    .fill(title);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const tree = page.locator(".file-tree");
  const viewport = tree.locator('[data-slot="scroll-area-viewport"]');
  const sidebar = (await tree.boundingBox())!;
  // Every row, at every depth, is exactly as wide as the sidebar.
  const rows = tree.locator(".tree-row");
  await expect(rows).not.toHaveCount(0);
  for (const box of await rows.evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect().toJSON()),
  )) {
    expect(box.left).toBeGreaterThanOrEqual(sidebar.x);
    expect(box.right).toBeLessThanOrEqual(sidebar.x + sidebar.width);
  }
  // The long name is shortened with an ellipsis instead of widening its row.
  const name = tree
    .locator(".tree-row", { hasText: title })
    .locator(".tree-name > span");
  expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
    true,
  );
  const more = page.getByRole("button", {
    name: `File actions: ${title}`,
    exact: true,
  });
  const inside = async () => {
    const button = (await more.boundingBox())!;
    expect(button.x).toBeGreaterThanOrEqual(sidebar.x);
    expect(button.x + button.width).toBeLessThanOrEqual(
      sidebar.x + sidebar.width,
    );
  };
  // The three dots show on hover and on keyboard focus, inside the sidebar.
  await tree.locator(".tree-row", { hasText: title }).hover();
  await expect(more).toHaveCSS("opacity", "1");
  await inside();
  await page.mouse.move(800, 400);
  await more.focus();
  await pressTab(page, { shift: true });
  await pressTab(page);
  await expect(more).toBeFocused();
  await expect(more).toHaveCSS("opacity", "1");
  await inside();
  // Nothing to slide sideways to.
  expect(
    await viewport.evaluate((el) => [
      el.scrollWidth - el.clientWidth,
      el.scrollLeft,
    ]),
  ).toEqual([0, 0]);
});

test("a shortened name in the file tree shows in full in a tooltip, a name that fits shows none", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWriter(page);
  await followDialogs(page);
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  const folder = "The long winter of the lighthouse keeper's daughter";
  await page
    .getByRole("textbox", { name: "Folder name", exact: true })
    .fill(folder);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await dialogClosed(page);
  await page
    .getByRole("button", { name: `Folder actions: ${folder}`, exact: true })
    .click();
  await page.getByRole("menuitem", { name: "New file", exact: true }).click();
  const title = "The night the lamp went out and nobody noticed";
  await page
    .getByRole("textbox", { name: "File name", exact: true })
    .fill(title);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const tree = page.getByRole("navigation", { name: "Documents" });
  const file = tree.getByRole("button", { name: title, exact: true });
  const folderName = tree.getByRole("button", { name: folder, exact: true });
  const short = tree.getByRole("button", { name: "Untitled", exact: true });
  const tooltip = page.getByRole("tooltip");

  // A name that fits shows no tooltip.
  await short.hover();
  await page.waitForTimeout(700);
  await expect(tooltip).toHaveCount(0);

  // Shortened names show in full on hover.
  await file.hover();
  await expect(tooltip).toHaveText(title);
  await folderName.hover();
  // Leaving the file's name closes its tooltip, even over the row above.
  await expect(tooltip).toHaveCount(1);
  await expect(tooltip).toHaveText(folder);

  // The first click still toggles the folder and opens the file.
  await folderName.click();
  await expect(folderName).toHaveAttribute("aria-expanded", "false");
  await folderName.click();
  await expect(folderName).toHaveAttribute("aria-expanded", "true");
  await short.click();
  await expect(short).toHaveAttribute("aria-current", "page");
  await file.click();
  await expect(file).toHaveAttribute("aria-current", "page");

  // And on keyboard focus.
  await page.mouse.move(800, 400);
  await expect(tooltip).toHaveCount(0);
  await folderName.focus();
  await pressTab(page);
  await pressTab(page, { shift: true });
  await expect(folderName).toBeFocused();
  await expect(tooltip).toHaveCount(1);
  await expect(tooltip).toHaveText(folder);
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
});

test("on a phone the File menu holds the views and formatting, menus show no shortcuts, and New file imports", async ({
  page,
}) => {
  await openWriter(page);
  // Wider, the views card holds the views.
  await page.setViewportSize({ width: 390, height: 844 });
  const trigger = page.getByRole("button", { name: "File menu", exact: true });
  const formatbar = page.locator(".formatbar");
  const menu = page.getByRole("menu");
  await expect(formatbar).toBeVisible();
  // The toolbar has no formatting button any more.
  await expect(page.getByRole("button", { name: /formatting/i })).toHaveCount(
    0,
  );
  await trigger.click();
  await expect(
    menu.locator('[role="menuitem"], [role="menuitemcheckbox"]'),
  ).toHaveText([
    "Export",
    "Rename file",
    "Move file",
    "Find",
    "Formatting",
    "Markdown",
    "Focus mode",
    "Version history",
    "Delete file",
  ]);
  // Its switch, on the right, shows whether formatting is on, and it turns
  // it off and on.
  const item = page.getByRole("menuitemcheckbox", {
    name: "Formatting",
    exact: true,
  });
  await expect(item).toHaveAttribute("aria-checked", "true");
  const drawn = item.locator('[aria-hidden="true"]');
  await expect(drawn).toBeVisible();
  const [row, knob] = [
    (await item.boundingBox())!,
    (await drawn.boundingBox())!,
  ];
  expect(row.x + row.width - (knob.x + knob.width)).toBeLessThanOrEqual(12);
  // Flipping it leaves the menu open, as a switch does.
  await item.press("Enter");
  await expect(item).toHaveAttribute("aria-checked", "false");
  await expect(item).toBeFocused();
  await expect(drawn).toBeVisible();
  await expect(formatbar).toHaveCount(0);
  await item.click();
  await expect(item).toHaveAttribute("aria-checked", "true");
  await expect(menu).toBeVisible();
  await expect(formatbar).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // A file's own menu shows no shortcuts either.
  await page.setViewportSize({ width: 1280, height: 640 });
  await page.getByRole("button", { name: "Show files", exact: true }).click();
  await page
    .getByRole("button", { name: "File actions: Untitled", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Move up", exact: true }),
  ).toHaveText("Move up");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // The New file dialog imports files, also on a small phone.
  const nextChooser = catchFileChoosers(page);
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 640 });
    // A phone's width hides the files: wait for that before looking.
    if (width < 760)
      await expect(
        page.getByRole("button", { name: "Show files", exact: true }),
      ).toBeVisible();
    const files = await openImport(page);
    await expect(files).toBeVisible();
    await animationsDone(page);
    const box = (await files.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    const chooser = nextChooser();
    await files.click();
    await (
      await chooser
    ).setFiles({
      name: `Imported ${width}.md`,
      mimeType: "text/markdown",
      buffer: Buffer.from("Imported text."),
    });
    await expect(
      page.getByRole("textbox", { name: "Document title" }),
    ).toHaveValue(`Imported ${width}`);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }

  // New file in a folder imports into that folder; New folder imports a
  // folder.
  await page.setViewportSize({ width: 1280, height: 640 });
  await expect(await openImport(page, true)).toBeVisible();
  await page.getByRole("textbox", { name: "Folder name" }).fill("Drafts");
  await page.keyboard.press("Enter");
  await page
    .getByRole("button", { name: "Folder actions: Drafts", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "New file", exact: true }).click();
  const chooser = nextChooser();
  await page.getByRole("button", { name: "Import files" }).click();
  await (
    await chooser
  ).setFiles({
    name: "Inside.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("Inside text."),
  });
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Inside");
  await expect
    .poll(
      async () =>
        (await savedWorkspace(page))?.docs.find(
          (d: { title: string }) => d.title === "Inside",
        )?.folder,
    )
    .toBe("Drafts");
});

/** Shows (or with the window's height, hides) an on-screen keyboard: the
 *  visual viewport shrinks, the layout doesn't, as in phone browsers. */
async function visibleHeight(page: Page, height: number) {
  await page.evaluate((height) => {
    const vv = window.visualViewport!;
    Object.defineProperty(vv, "height", {
      configurable: true,
      get: () => height,
    });
    vv.dispatchEvent(new Event("resize"));
  }, height);
  await settle(page);
}

test("dialogs that list results keep their top edge and input in place while typing", async ({
  page,
}) => {
  test.slow();
  await openWriter(page);
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles(
      Array.from({ length: 12 }, (_, i) => ({
        name: `Chapter ${i + 1}.md`,
        mimeType: "text/markdown",
        buffer: Buffer.from(`The harbour, part ${i + 1}.`),
      })),
    );
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Chapter 1");

  const dialogs = [
    {
      open: "ControlOrMeta+o",
      title: "Open a file",
      role: "combobox" as const,
      input: "Find file",
      queries: ["Chapter 12", "nothing like it", ""],
    },
    {
      open: "ControlOrMeta+k",
      title: "Insert link",
      role: "combobox" as const,
      input: "Find a file to link",
      button: "Insert link",
      queries: ["Chapter 12", "nothing like it", ""],
    },
    {
      open: "ControlOrMeta+Shift+h",
      title: "Replace in all files",
      role: "textbox" as const,
      input: "Find in all files",
      button: "Cancel",
      queries: ["harbour", "nothing like it", ""],
      // It searches after a short pause; its status says when it has.
      status: [/^12 /, /^No matches/, /^Type what to find/],
    },
  ];
  for (const { width, height } of [
    { width: 1280, height: 800 },
    { width: 375, height: 740 },
    // A phone on its side.
    { width: 740, height: 375 },
  ]) {
    await page.setViewportSize({ width, height });
    for (const {
      open,
      title,
      role,
      input,
      queries,
      status,
      button,
    } of dialogs) {
      await page.locator(".tiptap").click();
      await page.keyboard.press(open);
      const dialog = page.getByRole("dialog", { name: title });
      const field = dialog.getByRole(role, { name: input, exact: true });
      await expect(field).toBeVisible();
      await animationsDone(page);
      const place = async () => {
        const box = (await dialog.boundingBox())!;
        return {
          top: box.y,
          input: (await field.boundingBox())!.y,
          bottom: box.y + box.height,
        };
      };
      const first = await place();
      // The search is the first row, and has the focus.
      await expect(field).toBeFocused();
      expect(first.input - first.top).toBeLessThan(20);
      // Nearer the top than the middle.
      expect(first.top).toBeLessThan(height * 0.2);
      const bottoms = new Set<number>();
      // On a phone, with the on-screen keyboard up.
      const visible = width === 1280 ? height : height / 2;
      await visibleHeight(page, visible);
      for (const [i, query] of queries.entries()) {
        await field.fill(query);
        if (status)
          await expect(dialog.getByRole("status")).toHaveText(status[i]);
        await settle(page);
        const now = await place();
        expect(now.top, `${title}, “${query}”`).toBeCloseTo(first.top, 0);
        expect(now.input, `${title}, “${query}”`).toBeCloseTo(first.input, 0);
        expect(now.bottom).toBeLessThanOrEqual(visible);
        // Whatever the results, the buttons below them stay in view.
        if (button) {
          const box = (await dialog
            .getByRole("button", { name: button, exact: true })
            .boundingBox())!;
          expect(box.y + box.height).toBeLessThanOrEqual(now.bottom);
        }
        bottoms.add(Math.round(now.bottom));
      }
      // Only the bottom edge moved.
      if (width === 1280) expect(bottoms.size).toBeGreaterThan(1);
      if (title === "Open a file") {
        // The last file can be reached, above the keyboard.
        const last = dialog.getByRole("option").last();
        // The list may still be choosing its first file after the typing,
        // which would undo an early End.
        await expect(async () => {
          await field.press("End");
          await settle(page);
          await expect(last).toHaveAttribute("aria-selected", "true", {
            timeout: 500,
          });
        }).toPass();
        await expect(last).toBeInViewport();
        const box = (await last.boundingBox())!;
        expect(box.y + box.height).toBeLessThanOrEqual((await place()).bottom);
        expect((await place()).input).toBeCloseTo(first.input, 0);
      }
      await visibleHeight(page, height);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    }
  }
});

test("search panels show keys with a mouse and a close button on small screens, in the theme's colors", async ({
  page,
  baseURL,
}) => {
  await startFollowingSystem(page, baseURL);
  await openWriter(page);
  const panel = page.getByRole("dialog", { name: "Open a file" });
  const close = panel.getByRole("button", { name: "Close dialog" });
  const open = async () => {
    await page.locator(".tiptap").click();
    await page.keyboard.press("ControlOrMeta+o");
    await expect(
      panel.getByRole("combobox", { name: "Find file", exact: true }),
    ).toBeFocused();
    await animationsDone(page);
  };
  // The theme's own colors, light and dark.
  const background = () =>
    panel.evaluate((el) => {
      const probe = document.createElement("div");
      probe.style.background = "var(--popover)";
      document.body.append(probe);
      const expected = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { actual: getComputedStyle(el).backgroundColor, expected };
    });
  const seen = new Set<string>();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await open();
    const { actual, expected } = await background();
    expect(actual).toBe(expected);
    seen.add(actual);
    // No key hints: Esc and a click outside close it, as anywhere.
    await expect(panel.locator("kbd")).toHaveCount(0);
    await expect(close).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  }
  expect(seen.size).toBe(2);

  // Custom CSS still reaches the panel.
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings
    .getByRole("textbox", { name: "Styles" })
    .fill(
      ':root [data-slot="dialog-content"].dialog-panel { border-radius: 3px; background: rgb(1, 2, 3); } [data-slot="command-input"] { font-size: 21px; }',
    );
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await open();
  await expect(panel).toHaveCSS("border-radius", "3px");
  await expect(panel).toHaveCSS("background-color", "rgb(1, 2, 3)");
  await expect(panel.getByRole("combobox")).toHaveCSS("font-size", "21px");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  // A small screen: the button closes it, and so does a tap outside.
  await page.setViewportSize({ width: 375, height: 740 });
  await open();
  await close.click();
  await expect(panel).toHaveCount(0);
  await open();
  await page.mouse.click(187, 730);
  await expect(panel).toHaveCount(0);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });
  test("the second tap of a double tap never confirms", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await openWriter(page);
    await page.keyboard.press("ControlOrMeta+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    const dark = settings.getByRole("radio", { name: "Dark" });
    await dark.check({ force: true });
    const ask = settings.getByRole("button", { name: "Reset" });
    const reset = settings.getByRole("button", { name: "Reset", exact: true });
    await ask.scrollIntoViewIfNeeded();
    await animationsDone(page);
    const at = (await ask.boundingBox())!;
    // Inside both buttons, as Reset does.
    const x = at.x + 20;
    const y = at.y + at.height / 2;
    await page.touchscreen.tap(x, y);
    await page.touchscreen.tap(x, y);
    await expect(reset).toBeVisible();
    const now = (await reset.boundingBox())!;
    expect(x > now.x && x < now.x + now.width).toBe(true);
    expect(y > now.y && y < now.y + now.height).toBe(true);
    await settle(page);
    await expect(dark).toBeChecked();
    // Half a second later, a tap is an answer. (The pause is the point.)
    await page.waitForTimeout(600);
    await page.touchscreen.tap(x, y);
    await expect(dark).not.toBeChecked();
    await expect(ask).toBeVisible();
  });
  test("theme prompts never take the second tap, even after a file is chosen", async ({
    page,
  }) => {
    await openWriter(page);
    await page.keyboard.press("ControlOrMeta+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    const button = (name: string) =>
      settings.getByRole("button", { name, exact: true });
    const theme = (name: RegExp) => settings.getByRole("radio", { name });
    // A custom theme that has been worked on, so it is only replaced after
    // asking.
    await button("Customize").click();
    // Customize puts the focus in Name a frame later: typed before that, the
    // color would land there.
    await expect(settings.getByRole("textbox", { name: "Name" })).toBeFocused();
    await settings
      .getByRole("textbox", { name: "Accent (light)", exact: true })
      .fill("#224466");
    await theme(/^Ocean/).check({ force: true });
    await button("Customize").scrollIntoViewIfNeeded();
    await animationsDone(page);
    const box = (await button("Customize").boundingBox())!;
    const y = box.y + box.height / 2;
    // Replace takes the left of where Customize was, or ends up beside it.
    await page.touchscreen.tap(box.x + 12, y);
    const replace = (await button("Replace").boundingBox())!;
    await button("Cancel").click();
    const x = Math.max(box.x, replace.x) + 4;
    expect(x).toBeLessThan(
      Math.min(box.x + box.width, replace.x + replace.width),
    );
    // A tap must not follow the last one within half a second.
    await page.waitForTimeout(600);
    await page.touchscreen.tap(x, y);
    await page.touchscreen.tap(x, y);
    await expect(button("Replace")).toBeVisible();
    await settle(page);
    await expect(theme(/^Ocean/)).toBeChecked();
    await button("Cancel").click();

    // A tap the moment each import prompt appears, as when the second tap
    // of a double tap in the file picker lands on it. Sent from the page:
    // it must arrive within half a second, however slow the machine.
    await page.setViewportSize({ width: 375, height: 740 });
    for (const name of [
      "Replace custom theme",
      "Import colors only",
      "Import colors and CSS",
    ]) {
      await page.evaluate((name) => {
        const observer = new MutationObserver(() => {
          const button = [...document.querySelectorAll("button")].find(
            (b) => b.textContent === name,
          );
          if (!button) return;
          observer.disconnect();
          button.dispatchEvent(
            new PointerEvent("pointerdown", {
              bubbles: true,
              pointerType: "touch",
            }),
          );
          button.dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              cancelable: true,
              detail: 1,
            }),
          );
          document.body.dataset.tapped = name;
        });
        observer.observe(document.body, { childList: true, subtree: true });
      }, name);
      await page.getByLabel("Import theme file").setInputFiles({
        name: "theme.json",
        mimeType: "application/json",
        buffer: Buffer.from(
          JSON.stringify({
            name: "Plain",
            canvas: "#ffffff",
            accent: "#225588",
            ...(name.includes("only") || name.includes("CSS")
              ? { css: ".brand { opacity: 1; }" }
              : {}),
          }),
        ),
      });
      await expect(page.locator("body")).toHaveAttribute("data-tapped", name);
      await settle(page);
      await expect(button(name)).toBeVisible();
      await expect(theme(/^Ocean/)).toBeChecked();
      await button("Cancel").click();
      await expect(button(name)).toHaveCount(0);
    }
    // Answered by itself, the prompt still imports.
    await page.getByLabel("Import theme file").setInputFiles({
      name: "theme.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({ name: "Plain", canvas: "#ffffff", accent: "#225588" }),
      ),
    });
    await expect(button("Replace custom theme")).toBeVisible();
    // Longer than the guard waits after a file is chosen.
    await page.waitForTimeout(600);
    await button("Replace custom theme").tap();
    await expect(theme(/^Plain/)).toBeChecked();
  });
  test("a click made by code doesn't hide the tap before it", async ({
    page,
  }) => {
    await openWriter(page);
    // As when a button opens the file picker by clicking its hidden input.
    const pressed = await page.evaluate(() => {
      const ask = document.createElement("button");
      const confirm = document.createElement("button");
      confirm.setAttribute("data-confirm", "");
      const hidden = document.createElement("input");
      document.body.append(ask, confirm, hidden);
      let pressed = 0;
      confirm.addEventListener("click", () => pressed++);
      ask.addEventListener("click", () => hidden.click());
      const tap = (el: Element, x: number) => {
        el.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            pointerType: "touch",
          }),
        );
        el.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            detail: 1,
            clientX: x,
            clientY: 300,
          }),
        );
      };
      tap(ask, 300);
      tap(confirm, 300);
      const samePlace = pressed;
      // Somewhere else on the screen, it is an answer.
      tap(confirm, 100);
      return [samePlace, pressed];
    });
    expect(pressed).toEqual([0, 1]);
  });
  test("search panels show no keys, and their fields don't make the page zoom", async ({
    page,
  }) => {
    await openWriter(page);
    test.skip(
      !(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)),
      "This browser still reports a mouse.",
    );
    for (const [key, title] of [
      ["o", "Open a file"],
      ["k", "Insert link"],
      ["Shift+h", "Replace in all files"],
    ]) {
      await page.locator(".tiptap").click();
      await page.keyboard.press(`ControlOrMeta+${key}`);
      const panel = page.getByRole("dialog", { name: title });
      const fields = panel.locator("input");
      await expect(fields.first()).toBeFocused();
      for (const field of await fields.all())
        await expect(field).toHaveCSS("font-size", "16px");
      await panel
        .getByRole("button", { name: /^(Close dialog|Cancel)$/ })
        .click();
      await expect(panel).toHaveCount(0);
    }
  });
});

test("with very little room above a keyboard, the panels' buttons stay in view", async ({
  page,
}) => {
  test.slow();
  await page.setViewportSize({ width: 740, height: 375 });
  await openWriter(page);
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles(
      Array.from({ length: 12 }, (_, i) => ({
        name: `Chapter ${i + 1}.md`,
        mimeType: "text/markdown",
        buffer: Buffer.from(`The harbour, part ${i + 1}.`),
      })),
    );
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Chapter 1");
  const panel = page.getByRole("dialog");
  /** Everything named is inside the panel, which is above the keyboard. */
  const fits = async (visible: number, buttons: string[]) => {
    await visibleHeight(page, visible);
    const box = (await panel.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(visible);
    for (const name of buttons) {
      const button = (await panel
        .getByRole("button", { name, exact: true })
        .boundingBox())!;
      expect(button.y, name).toBeGreaterThanOrEqual(box.y);
      expect(button.y + button.height, name).toBeLessThanOrEqual(
        box.y + box.height,
      );
    }
    return box;
  };

  // Inserting a link: its fields stay in view too.
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(
    panel.getByRole("combobox", { name: "Find a file to link" }),
  ).toBeFocused();
  await animationsDone(page);
  for (const visible of [145, 120]) {
    const box = await fits(visible, ["Insert link"]);
    for (const name of ["Link text", "Link address"]) {
      const field = (await panel.getByRole("textbox", { name }).boundingBox())!;
      expect(field.y + field.height).toBeLessThanOrEqual(box.y + box.height);
    }
  }
  await visibleHeight(page, 375);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  // Replacing: the rest scrolls between the search and the buttons. The
  // question is scrolled to when it opens, and takes the search's room.
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+Shift+h");
  const find = panel.getByRole("textbox", { name: "Find in all files" });
  await find.fill("harbour");
  await expect(panel.getByRole("status")).toHaveText(/^12 /);
  await animationsDone(page);
  const question = panel.getByText("12 matches in 12 files will change.");
  const body = panel.locator(".project-replace-body");
  /** All of it is in view between the top and the buttons. */
  const inBody = async (what: import("@playwright/test").Locator) => {
    const box = (await what.boundingBox())!;
    const room = (await body.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(room.y);
    expect(box.y + box.height).toBeLessThanOrEqual(room.y + room.height);
  };
  for (const visible of [145, 120]) {
    await fits(visible, ["Cancel", "Replace"]);
    await expect(find).toBeVisible();
    await panel.getByRole("button", { name: "Replace", exact: true }).click();
    await fits(visible, ["Back", "Replace 12 matches"]);
    await inBody(question);
    await panel.getByRole("button", { name: "Back", exact: true }).click();
  }
  await expect(find).toHaveValue("harbour");
  await panel.getByRole("button", { name: "Replace", exact: true }).click();
  // The replacement field can still be scrolled to.
  const replacement = panel.getByRole("textbox", {
    name: "Replace in all files with",
  });
  await replacement.scrollIntoViewIfNeeded();
  await inBody(replacement);
  // Upright, on a short phone.
  await page.setViewportSize({ width: 320, height: 568 });
  await fits(230, ["Back", "Replace 12 matches"]);
  await panel.getByRole("button", { name: "Replace 12 matches" }).click();
  await expect(panel.getByRole("status")).toContainText("Replaced 12 matches");
  await fits(230, ["Done"]);
  await page.setViewportSize({ width: 740, height: 375 });
  await fits(120, ["Done"]);
});

test("Enter links to a file only after typing or an arrow key", async ({
  page,
}) => {
  await openWriter(page);
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles(
      ["Draft", "Alpha", "Beta"].map((name) => ({
        name: `${name}.md`,
        mimeType: "text/markdown",
        buffer: Buffer.from(`${name} text.`),
      })),
    );
  const title = page.getByRole("textbox", { name: "Document title" });
  await expect(title).toHaveValue("Draft");
  const text = page.locator(".tiptap");
  const panel = page.getByRole("dialog", { name: "Insert link" });
  const search = panel.getByRole("combobox");
  const chosen = panel.getByRole("option", { selected: true });
  const links = text.locator("a");
  const open = async () => {
    await text.click();
    await page.keyboard.press(keys.documentEnd);
    await page.keyboard.press("ControlOrMeta+k");
    await expect(search).toBeFocused();
    await expect(panel.getByRole("option")).toHaveCount(3);
    await animationsDone(page);
  };
  const enterDoesNothing = async () => {
    await expect(chosen).toHaveCount(0);
    await page.keyboard.press("Enter");
    await settle(page);
    await expect(panel).toBeVisible();
    await expect(text).toHaveText("Draft text.");
    await expect(links).toHaveCount(0);
  };

  // Straight away, with the pointer over a file, with only spaces, and once
  // the search is cleared again.
  await open();
  await enterDoesNothing();
  const beta = panel.getByRole("option").filter({ hasText: "Beta" });
  await beta.hover();
  await enterDoesNothing();
  await search.fill("Beta");
  await expect(chosen).toContainText("Beta");
  await search.fill("");
  await expect(panel.getByRole("option")).toHaveCount(3);
  await enterDoesNothing();
  await search.fill("nothing like it");
  await expect(panel.getByText("No files found.")).toBeVisible();
  await search.fill("");

  // An arrow key chooses the first file, not the second.
  await expect(panel.getByRole("option")).toHaveCount(3);
  await page.keyboard.press("ArrowDown");
  const first = (await panel
    .getByRole("option")
    .first()
    .locator("span.block")
    .textContent())!;
  await expect(chosen).toContainText(first);
  await page.keyboard.press("Enter");
  await expect(panel).toHaveCount(0);
  await expect(links).toHaveText([first]);

  // So does typing.
  await open();
  await page.keyboard.type("Beta");
  await expect(chosen).toContainText("Beta");
  await page.keyboard.press("Enter");
  await expect(panel).toHaveCount(0);
  await expect(links.filter({ hasText: "Beta" })).toHaveAttribute(
    "href",
    "Beta.md",
  );

  // Open a file only goes somewhere, so Enter opens the first one at once.
  await page.keyboard.press("ControlOrMeta+o");
  const files = page.getByRole("dialog", { name: "Open a file" });
  await expect(files.getByRole("option", { selected: true })).toContainText(
    "Untitled",
  );
  await page.keyboard.press("Enter");
  await expect(files).toHaveCount(0);
  await expect(title).toHaveValue("Untitled");
});

test("a web address typed in the link search is linked", async ({ page }) => {
  await openWriter(page);
  const text = page.locator(".tiptap");
  await text.fill("My page");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+k");
  const panel = page.getByRole("dialog", { name: "Insert link" });
  const search = panel.getByRole("combobox");
  await expect(search).toBeFocused();
  // Words that match no file are no address.
  await search.fill("no such file");
  await expect(panel.getByText("No files found.")).toBeVisible();
  await search.fill("example.com");
  await expect(panel.getByRole("option")).toContainText("https://example.com");
  await page.keyboard.press("Enter");
  await expect(panel).toHaveCount(0);
  await expect(text.locator("a")).toHaveText("My page");
  await expect(text.locator("a")).toHaveAttribute(
    "href",
    "https://example.com",
  );
});

for (const phone of [false, true])
  test(`a new file is ready to type in${phone ? " on a phone, with the files panel closed" : ""}`, async ({
    page,
  }) => {
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    await openWriter(page);
    await followDialogs(page);
    if (phone) await page.getByRole("button", { name: "Show files" }).click();
    await page.getByRole("button", { name: "New file", exact: true }).click();
    await page.getByRole("textbox", { name: "File name" }).fill("Second");
    await page.keyboard.press("Enter");
    await dialogClosed(page);
    await expect(
      page.getByRole("textbox", { name: "Document title" }),
    ).toHaveValue("Second");
    const text = page.locator(".tiptap");
    await expect(text).toBeFocused();
    await page.keyboard.type("Typed at once.");
    await expect(text).toHaveText("Typed at once.");
  });

test("every dialog has the same frame, and its buttons stay above a keyboard", async ({
  page,
}) => {
  test.slow();
  await openWriter(page);
  await followDialogs(page);
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await page.getByRole("textbox", { name: "Folder name" }).fill("Drafts");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialogClosed(page);
  const fromMenu = (menu: string, item: string) => async () => {
    await page.getByRole("button", { name: menu, exact: true }).click();
    await page.getByRole("menuitem", { name: item, exact: true }).click();
  };
  const folder = "Folder actions: Drafts";
  const file = "File actions: Untitled";
  const dialogs: [string, () => Promise<void>, string[]][] = [
    ["New file", fromMenu(folder, "New file"), ["Cancel", "Create"]],
    ["New folder", fromMenu(folder, "New folder"), ["Cancel", "Create"]],
    ["Rename folder", fromMenu(folder, "Rename"), ["Cancel", "Rename"]],
    ["Delete folder", fromMenu(folder, "Delete"), ["Cancel", "Delete"]],
    ["Rename file", fromMenu(file, "Rename"), ["Cancel", "Rename"]],
    ["Move file", fromMenu(file, "Move"), []],
    ["Delete file", fromMenu(file, "Delete"), ["Cancel", "Delete"]],
    ["Export", fromMenu("File menu", "Export"), ["Cancel", "Export"]],
  ];
  const frame = () =>
    dialog.evaluate((el) => {
      const { borderRadius, backgroundColor, width } = getComputedStyle(el);
      return {
        borderRadius,
        backgroundColor,
        width,
        top: Math.round(el.getBoundingClientRect().top),
      };
    });
  const frames = new Set<string>();
  for (const [name, open, buttons] of dialogs) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open();
    await expect(page.getByRole("dialog", { name, exact: true })).toBeVisible();
    await animationsDone(page);
    frames.add(JSON.stringify(await frame()));
    await expect(dialog.locator("kbd")).toHaveCount(0);
    // Deleting starts on Cancel; a name, in its field.
    if (name.startsWith("Delete"))
      await expect(
        dialog.getByRole("button", { name: "Cancel" }),
      ).toBeFocused();
    if (/^(New|Rename)/.test(name))
      await expect(dialog.getByRole("textbox")).toBeFocused();
    // As on a phone on its side with the keyboard up, but wide enough to
    // keep the file list open.
    await page.setViewportSize({ width: 800, height: 375 });
    await visibleHeight(page, 145);
    const box = (await dialog.boundingBox())!;
    expect(box.y + box.height, name).toBeLessThanOrEqual(145);
    for (const label of [...buttons, "Close dialog"]) {
      const button = (await dialog
        .getByRole("button", { name: label, exact: true })
        .boundingBox())!;
      expect(button.y, `${name}: ${label}`).toBeGreaterThanOrEqual(box.y);
      expect(button.y + button.height, `${name}: ${label}`).toBeLessThanOrEqual(
        box.y + box.height,
      );
    }
    await visibleHeight(page, 375);
    await page.setViewportSize({ width: 1280, height: 800 });
    await visibleHeight(page, 800);
    await page.keyboard.press("Escape");
    await dialogClosed(page);
  }
  expect([...frames]).toHaveLength(1);
  // Settings keeps its own layout, in the same rounded frame.
  await page.keyboard.press("ControlOrMeta+,");
  await expect(dialog).toBeVisible();
  expect((await frame()).borderRadius).toBe(
    JSON.parse([...frames][0]).borderRadius,
  );
});

test("the second click of a double-click never confirms", async ({ page }) => {
  await openWriter(page);
  const dialog = page.getByRole("dialog", { name: "Delete file" });
  await page
    .getByRole("button", { name: "File actions: Untitled", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const remove = dialog.getByRole("button", { name: "Delete", exact: true });
  await expect(remove).toBeVisible();
  await animationsDone(page);
  // A menu item's double-click, whose second click lands on Delete.
  const box = (await remove.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await settle(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  // Clicked by itself, it deletes.
  await page.locator(".tiptap").evaluate((el) => {
    el.setAttribute("data-old", "");
  });
  await remove.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".tiptap[data-old]")).toHaveCount(0);

  // On a phone, Reset in Settings.
  await page.setViewportSize({ width: 375, height: 740 });
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  const dark = settings.getByRole("radio", { name: "Dark" });
  await dark.check({ force: true });
  const ask = settings.getByRole("button", { name: "Reset" });
  await ask.scrollIntoViewIfNeeded();
  await ask.dblclick();
  await expect(
    settings.getByRole("button", { name: "Reset", exact: true }),
  ).toBeVisible();
  await settle(page);
  await expect(dark).toBeChecked();
});

/** Tabs away from a button and back to it, however it got its focus. */
async function tabBackTo(
  page: Page,
  button: import("@playwright/test").Locator,
) {
  await button.focus();
  await pressTab(page, { shift: true });
  await pressTab(page);
  await expect(button).toBeFocused();
}

for (const { name, popup, cancel = popup === "dialog" } of [
  { name: "New file", popup: "dialog" },
  { name: "New folder", popup: "dialog" },
  { name: "File actions: Untitled", popup: "menu" },
  { name: "File menu", popup: "menu" },
  { name: "Writing statistics", popup: "dialog", cancel: false },
] as { name: string; popup: "dialog" | "menu"; cancel?: boolean }[])
  test(`closing what ${name} opens gives focus back without its tooltip; Tab shows it`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openWriter(page);
    const button = page.getByRole("button", { name, exact: true });
    const opened = page.getByRole(popup);
    const tooltip = page.getByRole("tooltip");
    const closings: Record<string, () => Promise<void>> = {
      Escape: () => page.keyboard.press("Escape"),
      "a click outside": () => page.mouse.click(700, 780),
      ...(cancel && {
        "its button": () =>
          opened.getByRole("button", { name: "Cancel", exact: true }).click(),
      }),
    };
    for (const [how, close] of Object.entries(closings)) {
      await button.click();
      await expect(opened).toBeVisible();
      await animationsDone(page);
      // Off the button, so a tooltip can't be there for hovering it.
      await page.mouse.move(700, 780);
      await close();
      await expect(opened).toHaveCount(0);
      // WebKit on macOS doesn't focus a button when it is clicked, so there a
      // dialog gives focus back to what had it before. Menus focus theirs.
      const takesFocus = popup === "menu" || tabReachesButtons(page);
      if (takesFocus && (how !== "a click outside" || cancel))
        await expect(button).toBeFocused();
      // Past the hover delay: nothing opens late either.
      await page.waitForTimeout(600);
      await expect(tooltip, `after ${how}`).toHaveCount(0);
    }
    await tabBackTo(page, button);
    await expect(tooltip).toHaveCount(1);
  });
