import { test, expect, type Page, type Download, type Locator } from "./test";
import {
  animationsDone,
  holdFrames,
  keys,
  pressTab,
  replaceKeys,
  settle,
  tabReachesButtons,
  inViewsCard,
  viewButton,
  viewsCard,
} from "./helpers";

async function start(page: Page) {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
}
/** Holds back the page's timers without a delay, as a busy page runs them
 *  late, until the returned function runs them. */
async function holdTimers(page: Page) {
  await page.evaluate(() => {
    const set = window.setTimeout;
    const clear = window.clearTimeout;
    const held = new Map<number, () => void>();
    let next = -1;
    window.setTimeout = ((run: () => void, ms = 0, ...args: unknown[]) => {
      if (ms > 0) return set(run, ms, ...args);
      held.set(next, () => run(...(args as [])));
      return next--;
    }) as typeof set;
    window.clearTimeout = (id) => {
      if (!held.delete(id as number)) clear(id);
    };
    (window as unknown as { releaseTimers(): void }).releaseTimers = () => {
      window.setTimeout = set;
      window.clearTimeout = clear;
      for (const run of held.values()) run();
    };
  });
  return () =>
    page.evaluate(() =>
      (window as unknown as { releaseTimers(): void }).releaseTimers(),
    );
}
async function upload(page: Page, name: string, markdown: string) {
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name,
      mimeType: "text/markdown",
      buffer: Buffer.from(markdown),
    });
  await expect(
    page.getByRole("textbox", { name: "Document title", exact: true }),
  ).toHaveValue(name.replace(/\.md$/, ""));
}
async function downloaded(download: Download) {
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString();
}
async function fromFileMenu(page: Page, item: RegExp) {
  const name = item.source.replace(/^\^|\$$/g, "");
  if (inViewsCard(page, name)) return viewButton(page, name);
  const menu = page.locator(
    '[data-slot="dropdown-menu-content"][data-state="open"]',
  );
  await expect(async () => {
    if (!(await menu.isVisible()))
      await page
        .getByRole("button", { name: "File menu", exact: true })
        .click();
    await menu
      .getByRole("menuitem", { name: item })
      .press("Enter", { timeout: 2000 });
    await expect(menu).toHaveCount(0, { timeout: 2000 });
  }).toPass({ timeout: 15000 });
}
async function exportMarkdown(page: Page) {
  await fromFileMenu(page, /^Export/);
  const dialog = page.getByRole("dialog", { name: "Export" });
  await dialog.getByText("Markdown", { exact: true }).click();
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  return downloaded(await pending);
}
async function openFile(page: Page, title: string) {
  await page
    .getByRole("navigation", { name: "Documents" })
    .getByRole("button", { name: title, exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Document title", exact: true }),
  ).toHaveValue(title);
}
const find = (page: Page) =>
  page.getByRole("textbox", { name: "Find in document", exact: true });
const replaceWith = (page: Page) =>
  page.getByRole("textbox", { name: "Replace with", exact: true });
const bar = (page: Page) =>
  page.getByRole("form", { name: "Find and replace" });

test("replace in the visual editor keeps link and image addresses, and Replace all is one undo step", async ({
  page,
}) => {
  await start(page);
  await upload(
    page,
    "Chapter.md",
    "Anna met [Anna](Anna.md) at the door.\n\n![Anna](Anna.png)\n\nanna laughed, said Annabel.\n",
  );
  await page.keyboard.press(await replaceKeys(page));
  await expect(find(page)).toBeFocused();
  await expect(replaceWith(page)).toBeVisible();
  await find(page).fill("Anna");
  await expect(bar(page).getByRole("status")).toHaveText("1 of 4");
  // Every match is marked softly while the bar is open.
  await expect(page.locator(".tiptap .find-match")).toHaveCount(4);
  // Whole words and match case narrow the search.
  await bar(page).getByRole("button", { name: "Whole words" }).click();
  await expect(bar(page).getByRole("status")).toHaveText("1 of 3");
  await bar(page).getByRole("button", { name: "Match case" }).click();
  await expect(bar(page).getByRole("status")).toHaveText("1 of 2");
  await replaceWith(page).fill("Mira");
  // Replace changes the selected match and moves to the next one.
  await bar(page).getByRole("button", { name: "Replace", exact: true }).click();
  await expect(page.locator(".tiptap")).toContainText("Mira met Anna");
  await expect(bar(page).getByRole("status")).toHaveText("1 of 1");
  await bar(page).getByRole("button", { name: "Replace all" }).click();
  await expect(bar(page).getByRole("status")).toHaveText("Replaced 1 match");
  await expect(page.locator(".tiptap a")).toHaveText("Mira");
  const markdown = await exportMarkdown(page);
  expect(markdown).toContain("Mira met [Mira](Anna.md) at the door.");
  expect(markdown).toContain("![Anna](Anna.png)");
  expect(markdown).toContain("anna laughed, said Annabel.");

  // Replace all of several matches, then one undo brings them all back.
  await page.keyboard.press(await replaceKeys(page));
  await bar(page).getByRole("button", { name: "Match case" }).click();
  await find(page).fill("mira");
  await replaceWith(page).fill("Nell");
  await expect(bar(page).getByRole("status")).toHaveText("1 of 2");
  await replaceWith(page).press("ControlOrMeta+Enter");
  await expect(page.locator(".tiptap")).toContainText("Nell met Nell");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".tiptap")).toContainText("Mira met Mira");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".tiptap")).toContainText("Mira met Anna");
});

test("replace in the Markdown source view leaves wikilink targets alone", async ({
  page,
}) => {
  await start(page);
  // Wikilinks open in the source view.
  await upload(
    page,
    "Notes.md",
    "Anna and [[Anna]] and [[Anna|Anna's room]].\n\n[Anna](people/Anna.md)\n",
  );
  const source = page.locator(".cm-content");
  await expect(source).toBeVisible();
  await page.keyboard.press("ControlOrMeta+f");
  await find(page).fill("Anna");
  await expect(bar(page).getByRole("status")).toHaveText(/of 3$/);
  await expect(page.locator(".cm-content .find-match")).toHaveCount(3);
  // The replace row opens from the find bar too.
  await bar(page)
    .getByRole("button", { name: /^Replace \(/ })
    .click();
  await replaceWith(page).fill("Mira");
  await bar(page).getByRole("button", { name: "Replace all" }).click();
  await expect(source).toContainText(
    "Mira and [[Anna]] and [[Anna|Mira's room]].",
  );
  await expect(source).toContainText("[Mira](people/Anna.md)");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(source).toContainText(
    "Anna and [[Anna]] and [[Anna|Anna's room]].",
  );
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  await expect(page.locator(".find-match")).toHaveCount(0);
});

test("replace in all files: review, untick, confirm, then undo a file from its history", async ({
  page,
}) => {
  test.slow();
  await start(page);
  const one =
    "# One\n\nAnna walked to [the shop](Anna.md).\n\nAnna sat down.\n";
  await upload(page, "One.md", one);
  await upload(page, "Two.md", "Anna's sister.\n\n![Anna](img/Anna.png)\n");
  await upload(page, "Three.md", "Nobody here.\n");

  await page.keyboard.press("ControlOrMeta+Shift+h");
  const dialog = page.getByRole("dialog", { name: "Replace in all files" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: "Find in all files" }).fill("Anna");
  await dialog
    .getByRole("textbox", { name: "Replace in all files with" })
    .fill("Mira");
  await expect(dialog.getByRole("status")).toHaveText("3 matches in 2 files");
  await expect(
    dialog.getByRole("group", { name: "Matches by file" }),
  ).toContainText("AnnaMira walked to the shop");
  // Leave the second match in One as it is.
  await dialog
    .getByRole("checkbox", { name: "Replace match 2 in One" })
    .uncheck();
  await expect(dialog.getByRole("status")).toHaveText(
    "2 of 3 matches in 2 files chosen",
  );
  await dialog.getByRole("button", { name: "Replace", exact: true }).click();
  const confirm = dialog.getByRole("alert");
  await expect(confirm).toContainText("2 matches in 2 files will change.");
  await expect(confirm).toContainText("version history");
  await dialog.getByRole("button", { name: "Replace 2 matches" }).click();
  await expect(dialog.getByRole("status")).toContainText(
    "Replaced 2 matches in 2 files.",
  );
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toHaveCount(0);

  // Three, the open file, had no match and is untouched.
  await expect(page.locator(".tiptap")).toHaveText("Nobody here.");
  await openFile(page, "One");
  await expect(page.locator(".tiptap")).toContainText(
    "Mira walked to the shop",
  );
  await expect(page.locator(".tiptap")).toContainText("Anna sat down.");
  await expect(page.locator(".tiptap a")).toHaveAttribute("href", "Anna.md");
  await openFile(page, "Two");
  expect(await exportMarkdown(page)).toBe(
    "Mira's sister.\n\n![Anna](img/Anna.png)\n",
  );

  // Undo the replace in One from its version history.
  await openFile(page, "One");
  await fromFileMenu(page, /^Version history/);
  const panel = page.getByRole("dialog", { name: "Version history" });
  await panel.getByRole("button", { name: /^Before replace/ }).click();
  await page
    .getByRole("region", { name: "Version preview" })
    .getByRole("button", { name: "Restore", exact: true })
    .click();
  await expect(page.locator(".tiptap")).toContainText(
    "Anna walked to the shop",
  );
  expect(await exportMarkdown(page)).toBe(one);
});

test("replacing in all files keeps keyboard focus on a safe button, and a double-click never confirms", async ({
  page,
}) => {
  // A phone on its side: the panel is at its full height, so the final
  // button takes the place of Replace.
  await page.setViewportSize({ width: 740, height: 375 });
  await start(page);
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles(
      Array.from({ length: 12 }, (_, i) => ({
        name: `Part ${i + 1}.md`,
        mimeType: "text/markdown",
        buffer: Buffer.from("Anna."),
      })),
    );
  await expect(page.locator(".tiptap")).toHaveText("Anna.");
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+Shift+h");
  const dialog = page.getByRole("dialog", { name: "Replace in all files" });
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  await dialog.getByRole("textbox", { name: "Find in all files" }).fill("Anna");
  const replacement = dialog.getByRole("textbox", {
    name: "Replace in all files with",
  });
  await replacement.fill("Mira");
  await expect(dialog.getByRole("status")).toHaveText("12 matches in 12 files");
  await animationsDone(page);

  // A double-click on Replace asks, and nothing more.
  const at = (await button("Replace").boundingBox())!;
  await button("Replace").dblclick();
  await expect(button("Replace 12 matches")).toBeVisible();
  const now = (await button("Replace 12 matches").boundingBox())!;
  const x = at.x + at.width / 2;
  const y = at.y + at.height / 2;
  expect(x > now.x && x < now.x + now.width).toBe(true);
  expect(y > now.y && y < now.y + now.height).toBe(true);
  await expect(button("Back")).toBeFocused();
  await settle(page);
  await expect(button("Replace 12 matches")).toBeEnabled();
  await expect(page.locator(".tiptap")).toHaveText("Anna.");

  // Back, and to the question again, by keyboard alone.
  await page.keyboard.press("Enter");
  await expect(button("Replace")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(button("Back")).toBeFocused();
  // Typing a new replacement withdraws the question without moving focus.
  await replacement.fill("Maria");
  await expect(button("Replace")).toBeVisible();
  await expect(replacement).toBeFocused();

  await button("Replace").press("Enter");
  await expect(button("Back")).toBeFocused();
  // Tab reaches the final button next, not the search.
  if (tabReachesButtons(page)) {
    await page.keyboard.press("Tab");
    await expect(button("Replace 12 matches")).toBeFocused();
  }
  await button("Replace 12 matches").press("Enter");
  await expect(dialog.getByRole("status")).toContainText("Replaced 12 matches");
  await expect(button("Done")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".tiptap")).toHaveText("Maria.");
});

for (const [view, text] of [
  ["visual editor", "Anna and Anna.\n"],
  ["source view", "Anna and Anna. [[Notes]]\n"],
] as const)
  test(`Find opens with only the find field, and Replace is turned on and off inside it (${view})`, async ({
    page,
  }) => {
    await start(page);
    await upload(page, "Find.md", text);
    if (view === "source view")
      await expect(page.locator(".cm-content")).toBeVisible();
    const toggle = bar(page).getByRole("button", { name: /^Replace \(/ });
    const inAllFiles = bar(page).getByRole("button", {
      name: "In all files",
    });
    await fromFileMenu(page, /^Find$/);
    await expect(find(page)).toBeFocused();
    await expect(replaceWith(page)).toHaveCount(0);
    await expect(inAllFiles).toHaveCount(0);
    await find(page).fill("Anna");
    await expect(bar(page).getByRole("status")).toHaveText("1 of 2");
    // A button that says what it does.
    await expect(toggle).toHaveText("Replace");
    await toggle.click();
    await expect(replaceWith(page)).toBeFocused();
    await expect(inAllFiles).toBeVisible();
    await bar(page).getByRole("button", { name: "Hide replace" }).click();
    await expect(replaceWith(page)).toHaveCount(0);
    await expect(bar(page).getByRole("status")).toHaveText("1 of 2");
    // Opened again at once, it is only Find, even after Replace was shown.
    await toggle.click();
    await expect(replaceWith(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+f");
    await expect(find(page)).toBeFocused();
    await expect(replaceWith(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(bar(page)).toHaveCount(0);
    // Its own shortcut still shows Replace at once. Find's shortcut is only
    // Find even then, and keeps what was typed.
    await page.keyboard.press(await replaceKeys(page));
    await expect(replaceWith(page)).toBeVisible();
    await replaceWith(page).fill("Mira");
    await page.keyboard.press("ControlOrMeta+f");
    await expect(replaceWith(page)).toHaveCount(0);
    await expect(find(page)).toBeFocused();
    await expect(find(page)).toHaveValue("Anna");
    // "In all files" takes the search along.
    await page.keyboard.press(await replaceKeys(page));
    await expect(replaceWith(page)).toHaveValue("Mira");
    await inAllFiles.click();
    await expect(
      page
        .getByRole("dialog", { name: "Replace in all files" })
        .getByRole("textbox", { name: "Find in all files" }),
    ).toHaveValue("Anna");
  });

// Closing Find puts the focus back in the text in the same step, not at the
// page's next frame, which is held back here as on a busy page.
test("after Find closes, focus moved by assistive technology stays there, and typing goes there", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Draft");
  await page.keyboard.press("ControlOrMeta+f");
  await expect(find(page)).toBeFocused();
  const release = await holdFrames(page);
  await page.keyboard.press("Escape");
  // Focus set directly, with no key or press before it.
  const title = page.getByRole("textbox", { name: "Document title" });
  await title.evaluate((el: HTMLInputElement) => {
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });
  await page.keyboard.type("x");
  await expect(title).toHaveValue("Untitledx");
  await release();
  await settle(page);
  await expect(title).toBeFocused();
  await expect(page.locator(".tiptap")).toHaveText("Draft");
});

test("the first key after Find closes is the source editor's own", async ({
  page,
}) => {
  await start(page);
  await upload(page, "Indent.md", "[[Notes]]\n\n    four");
  const source = page.locator(".cm-content");
  await source.click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.press("ControlOrMeta+f");
  await expect(find(page)).toBeFocused();
  const release = await holdFrames(page);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await page.keyboard.type("x");
  await release();
  // The editor's Enter keeps the indent.
  await expect
    .poll(() =>
      source
        .locator(".cm-line")
        .evaluateAll((l) => l.map((e) => e.textContent)),
    )
    .toEqual(["[[Notes]]", "", "    four", "    x"]);
});

// A dialog moves the focus once more in a timer after it has closed. On a
// busy page that is late: here, after the writer has typed and moved on.
for (const { name, title, open } of [
  {
    name: "Replace in all files, opened by its shortcut,",
    title: "Replace in all files",
    open: (page: Page) => page.keyboard.press("ControlOrMeta+Shift+h"),
  },
  {
    name: "Replace in all files, opened from Find,",
    title: "Replace in all files",
    open: async (page: Page) => {
      await page.keyboard.press(await replaceKeys(page));
      await bar(page).getByRole("button", { name: "In all files" }).click();
    },
  },
  {
    name: "Export",
    title: "Export",
    open: (page: Page) => fromFileMenu(page, /^Export/),
  },
])
  test(`closing ${name} focuses the text at once, and never takes the focus back later`, async ({
    page,
  }) => {
    await start(page);
    await page.locator(".tiptap").fill("Draft");
    await page.locator(".tiptap").press(keys.documentEnd);
    await open(page);
    const dialog = page.getByRole("dialog", { name: title });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(":focus")).toHaveCount(1);
    const release = await holdTimers(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.keyboard.type("ed");
    await expect(page.locator(".tiptap")).toHaveText("Drafted");
    const field = page.getByRole("textbox", { name: "Document title" });
    await field.evaluate((el: HTMLInputElement) => {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
    await release();
    await settle(page);
    await expect(field).toBeFocused();
    await page.keyboard.type("x");
    await expect(field).toHaveValue("Untitledx");
    await expect(page.locator(".tiptap")).toHaveText("Drafted");
  });

/** Opens Replace in all files with its shortcut and searches for `query`. */
async function replaceInAllFiles(page: Page, query: string) {
  await page.keyboard.press("ControlOrMeta+Shift+h");
  const dialog = page.getByRole("dialog", { name: "Replace in all files" });
  const field = dialog.getByRole("textbox", { name: "Find in all files" });
  await expect(field).toBeFocused();
  await field.fill(query);
  return dialog;
}

test("closed over Export, Replace in all files gives the focus back to Export", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Draft");
  await fromFileMenu(page, /^Export/);
  const exporting = page.getByRole("dialog", { name: "Export" });
  const author = exporting.getByRole("textbox", { name: "Author" });
  await author.click();
  const replacing = await replaceInAllFiles(page, "Draft");
  await page.keyboard.press("Escape");
  await expect(replacing).toHaveCount(0);
  // At once, with no wait between the two keys.
  await page.keyboard.type("Pen");
  await expect(author).toBeFocused();
  await expect(author).toHaveValue("Pen");
  await settle(page);
  await expect(author).toBeFocused();
  await expect(page.locator(".tiptap")).toHaveText("Draft");
  await page.keyboard.press("Escape");
  await expect(exporting).toHaveCount(0);
  await expect(page.locator(".tiptap")).toBeFocused();
});

/** Replaces everything with one file, as restoring a backup does. */
async function restore(
  page: Page,
  id: string,
  title: string,
  markdown: string,
) {
  const doc = {
    id,
    title,
    folder: "",
    markdown,
    updated: new Date().toISOString(),
    revisions: [],
    comments: [],
    proposals: [],
    translations: {},
    chat: [],
  };
  const settings = {
    context: "",
    style: "",
    instructions: "",
    language: "",
    openToLibrary: false,
    fontSize: 20,
  };
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 1,
        docs: [doc],
        folders: [],
        sources: [],
        settings,
        activeId: id,
        chat: [],
      }),
    ),
  });
  // Behind a dialog, the title has no role.
  await expect(page.locator('input[aria-label="Document title"]')).toHaveValue(
    title,
  );
}

test("a result of Replace in all files whose file is gone opens nothing", async ({
  page,
}) => {
  await start(page);
  const text = page.locator(".tiptap");
  await restore(page, "draft", "Before", "First word.\n");
  const dialog = await replaceInAllFiles(page, "word");
  const result = dialog.getByTitle("Open at this match");
  await expect(result).toBeVisible();
  await restore(page, "other", "Elsewhere", "Other text.\n");
  await result.click();
  await settle(page);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(text).toBeFocused();
  await expect(text).toHaveText("Other text.");
});

test("closed over the file list on a phone, Replace in all files gives the focus back to its search", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await start(page);
  await page.locator(".tiptap").fill("Draft");
  await page.getByRole("button", { name: "Show files" }).click();
  const search = page.getByLabel("Search files");
  await search.click();
  const dialog = await replaceInAllFiles(page, "Draft");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.type("x");
  await expect(search).toHaveValue("x");
  await settle(page);
  await expect(search).toBeFocused();
  await expect(page.locator(".tiptap")).toHaveText("Draft");
});

test("closed over the Text style list, Replace in all files never sends typing to the text", async ({
  page,
}) => {
  await start(page);
  const text = page.locator(".tiptap");
  await text.fill("Draft");
  await page.getByRole("combobox", { name: "Text style" }).click();
  const list = page.getByRole("listbox");
  await expect(list).toBeVisible();
  const dialog = await replaceInAllFiles(page, "Draft");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await settle(page);
  await page.keyboard.type("x");
  await expect(text).toHaveText("Draft");
});

test("Enter on a button that closes a panel adds nothing to the text", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Draft");
  const closeFind = bar(page).getByRole("button", { name: /^Close/ });
  await page.keyboard.press("ControlOrMeta+f");
  await closeFind.press("Enter");
  await expect(page.locator(".tiptap")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Alt+Shift+KeyH");
  await page
    .getByRole("dialog", { name: "Version history" })
    .getByRole("button", { name: /^Close/ })
    .press("Enter");
  await expect(page.locator(".tiptap")).toBeFocused();
  await settle(page);
  await expect(page.locator(".tiptap p")).toHaveText(["Draft"]);
});

test("on a phone, chosen in the File menu on a busy page, Find keeps the focus", async ({
  page,
}) => {
  // Wider, the views card holds Find.
  await page.setViewportSize({ width: 390, height: 844 });
  await start(page);
  await upload(page, "Find.md", "one and one.\n");
  await page.keyboard.press("ControlOrMeta+f");
  await expect(find(page)).toBeFocused();
  // A busy page runs its timers late: here, only once the closed menu has
  // gone. Find takes the focus in one, the menu hands it back in a later one.
  const release = await holdTimers(page);
  await fromFileMenu(page, /^Find$/);
  await expect(page.locator('[data-slot="dropdown-menu-content"]')).toHaveCount(
    0,
  );
  await release();
  await expect(find(page)).toBeFocused();
  await page.keyboard.type("one");
  await expect(find(page)).toHaveValue("one");
  // Closed with nothing chosen, the menu still gives its button the focus.
  const button = page.getByRole("button", { name: "File menu", exact: true });
  await button.press("Enter");
  await expect(page.getByRole("menuitem", { name: /^Find$/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
});

for (const [view, extra] of [
  ["visual editor", ""],
  ["source view", " [[Notes]]"],
] as const)
  test(`Replace uses the text as it is now, not as it was last counted (${view})`, async ({
    page,
  }) => {
    await start(page);
    await upload(page, "Cats.md", `cat cat${extra}\n`);
    const text =
      view === "source view"
        ? page.locator(".cm-content")
        : page.locator(".tiptap");
    const button = (name: string) =>
      bar(page).getByRole("button", { name, exact: true });
    const status = bar(page).getByRole("status");
    await page.keyboard.press(await replaceKeys(page));
    await find(page).fill("cat");
    await replaceWith(page).fill("fox");
    await expect(status).toHaveText("1 of 2");
    // Hold back the recount that follows typing, so that each button is
    // always pressed before it, however slow the machine.
    await page.evaluate(() => {
      const set = window.setTimeout;
      window.setTimeout = ((run: () => void, ms?: number, ...rest: []) =>
        set(run, ms === 150 ? 60_000 : ms, ...rest)) as typeof setTimeout;
    });
    const typeAtStart = async (typed: string) => {
      await text.click();
      await page.keyboard.press(keys.documentStart);
      await page.keyboard.type(typed);
    };
    await typeAtStart("x");
    await button("Replace all").click();
    await expect(text).toHaveText(`xfox fox${extra}`);

    // One at a time: the first press only shows the match, the next one
    // replaces it and nothing beside it.
    await find(page).fill("fox");
    await replaceWith(page).fill("dog");
    await expect(status).toHaveText(/ of 2$/);
    await typeAtStart("a fox y");
    await button("Replace").click();
    await expect(status).toHaveText(/ of 3$/);
    await expect(text).toHaveText(`a fox yxfox fox${extra}`);
    await expect(page.locator(".find-match.current")).toHaveText("fox");
    await button("Replace").click();
    await expect(status).toHaveText(/ of 2$/);
    const replaced = (await text.textContent())!;
    expect([
      `a dog yxfox fox${extra}`,
      `a fox yxdog fox${extra}`,
      `a fox yxfox dog${extra}`,
    ]).toContain(replaced);

    // The arrows choose a whole match too.
    await typeAtStart("bb");
    await button("Next match").click();
    await expect(page.locator(".find-match.current")).toHaveText("fox");
  });

test("with version history open, find sits above it in the same column, and Escape closes find first", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await start(page);
  await upload(page, "Column.md", "Anna and Anna.\n");
  const history = page.getByRole("dialog", { name: "Version history" });
  await fromFileMenu(page, /^Version history/);
  await expect(history).toBeVisible();

  await page.keyboard.press("ControlOrMeta+f");
  await expect(find(page)).toBeFocused();
  // No magnifier in front of the field.
  await expect(bar(page).locator("svg.lucide-search")).toHaveCount(0);
  // Every control is on screen, none under the panel.
  for (const name of ["Previous match", "Next match", "Close find"])
    await expect(
      bar(page).getByRole("button", { name, exact: true }),
    ).toBeInViewport({ ratio: 1 });
  // Find slides in; measure once it has arrived.
  await animationsDone(page);
  const findBox = (await bar(page).boundingBox())!;
  const panelBox = (await history.boundingBox())!;
  expect(findBox.x + findBox.width).toBeLessThanOrEqual(1280);
  expect(Math.abs(findBox.x - panelBox.x)).toBeLessThan(2);
  expect(Math.abs(findBox.width - panelBox.width)).toBeLessThan(2);
  expect(panelBox.y).toBeGreaterThanOrEqual(findBox.y + findBox.height);
  // Showing Replace grows the bar; the panel moves down with it.
  await bar(page)
    .getByRole("button", { name: /^Replace \(/ })
    .click();
  await expect(replaceWith(page)).toBeVisible();
  const taller = (await bar(page).boundingBox())!;
  expect(taller.height).toBeGreaterThan(findBox.height);
  await expect
    .poll(async () => (await history.boundingBox())!.y)
    .toBeGreaterThanOrEqual(taller.y + taller.height);

  // Escape closes find first, then version history.
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  await expect(history).toBeVisible();
  await expect
    .poll(async () => Math.round((await history.boundingBox())!.y))
    .toBe(Math.round(findBox.y));
  await page.keyboard.press("Escape");
  await expect(history).toHaveCount(0);

  // Opening history while find is open keeps find open, above it.
  await page.keyboard.press("ControlOrMeta+f");
  await expect(bar(page)).toBeVisible();
  await fromFileMenu(page, /^Version history/);
  await expect(history).toBeVisible();
  await expect(bar(page)).toBeVisible();
  await expect(
    bar(page).getByRole("button", { name: "Close find", exact: true }),
  ).toBeInViewport({ ratio: 1 });
});

for (const [kind, markdown] of [
  ["visual editor", "Anna met Bo.\n"],
  ["source view", "Anna met [[Bo]].\n"],
] as const)
  test(`find searches a version from version history, and nothing in the current text changes (${kind})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await start(page);
    await upload(page, "Preview.md", markdown);
    const surface = page.locator(
      kind === "source view" ? ".cm-content" : ".tiptap",
    );
    await surface.click();
    await page.keyboard.press(keys.documentEnd);
    await page.keyboard.type(" Later Anna.");
    const current = await surface.innerText();
    expect(current).toContain("Later Anna.");

    await page.keyboard.press(await replaceKeys(page));
    await find(page).fill("Anna");
    await replaceWith(page).fill("Mira");
    await expect(bar(page).getByRole("status")).toHaveText("1 of 2");
    await fromFileMenu(page, /^Version history/);
    const history = page.getByRole("dialog", { name: "Version history" });
    // Opening history alone keeps find open.
    await expect(bar(page)).toBeVisible();

    await history.getByRole("button", { name: /^Original/ }).click();
    const preview = page.getByRole("region", { name: "Version preview" });
    await expect(preview).toBeVisible();
    // Find searches the version, where the later Anna isn't.
    await expect(bar(page).getByRole("status")).toHaveText("1 of 1");
    // A version can't be changed: no Replace, also when asked for.
    await page.keyboard.press(await replaceKeys(page));
    await expect(replaceWith(page)).toHaveCount(0);
    await expect(
      bar(page).getByRole("button", { name: /replace/i }),
    ).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+f");
    await expect(find(page)).toBeFocused();
    await find(page).fill("met");
    await expect(bar(page).getByRole("status")).toHaveText("1 of 1");
    await find(page).fill("Later");
    await expect(bar(page).getByRole("status")).toHaveText("0 of 0");

    // With its changes shown, what was added since is found too.
    await history.getByRole("switch", { name: "Show changes" }).click();
    await expect(bar(page).getByRole("status")).toHaveText("1 of 1");
    // A new search goes on from the last match, once it was gone to: in the
    // frame after the version shows.
    await settle(page);
    await find(page).fill("Anna");
    await expect(bar(page).getByRole("status")).toHaveText("2 of 2");
    await find(page).press("Enter");
    await expect(bar(page).getByRole("status")).toHaveText("1 of 2");
    expect(
      await page.evaluate(() =>
        ["find-match", "find-match-current"].map((name) =>
          [...CSS.highlights.get(name)!].map(String),
        ),
      ),
    ).toEqual([["Anna"], ["Anna"]]);

    // Esc closes find first, and then the version.
    await page.keyboard.press("Escape");
    await expect(bar(page)).toHaveCount(0);
    await expect(preview).toBeVisible();
    expect(await page.evaluate(() => CSS.highlights.size)).toBe(0);

    await preview.getByRole("button", { name: "Back to current" }).click();
    await expect(preview).toHaveCount(0);
    await expect(surface).toHaveText(current);
  });

test("a long version opens at its first match, and Next goes through the rest under the banner", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await start(page);
  const filler = "Nothing to see here.\n\n".repeat(60);
  await upload(
    page,
    "Long.md",
    `${filler}Mira one.\n\n${filler}**Mi**ra two.\n\n${filler}`,
  );
  await page.keyboard.press("ControlOrMeta+f");
  await find(page).fill("Mira");
  await fromFileMenu(page, /^Version history/);
  await page
    .getByRole("dialog", { name: "Version history" })
    .getByRole("button", { name: /^Original/ })
    .click();
  const version = page.locator(".version-document");
  const current = version.locator(".find-match.current").first();
  await expect(bar(page).getByRole("status")).toHaveText("1 of 2");
  await expect(version.getByText("Mira one.")).toBeInViewport();
  await expect(current).toHaveText("Mira");
  await find(page).press("Enter");
  await expect(bar(page).getByRole("status")).toHaveText("2 of 2");
  await expect(version.getByText("ra two.")).toBeInViewport();
  await find(page).press("Shift+Enter");
  await expect(version.getByText("Mira one.")).toBeInViewport();
});

test("find is a panel in the right column: close at the top right, arrows by the count, the replace toggle on the bottom row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await start(page);
  await upload(page, "Panel.md", "Anna and Anna.\n");
  await page.keyboard.press("ControlOrMeta+f");
  // Measured once it has arrived.
  await bar(page).evaluate((el) =>
    Promise.all(el.getAnimations().map((a) => a.finished)),
  );
  const panel = (await bar(page).boundingBox())!;
  // The right column, where version history sits, beside the views card.
  const card = (await viewsCard(page).boundingBox())!;
  expect(Math.round(card.x - (panel.x + panel.width))).toBe(4);
  expect(Math.round(panel.width)).toBe(300);
  // A little room between the top bar and the column.
  const topbar = (await page.locator(".topbar").boundingBox())!;
  expect(panel.y - (topbar.y + topbar.height)).toBeGreaterThanOrEqual(8);
  // Up and down arrows step through the matches.
  await expect(
    bar(page)
      .getByRole("button", { name: "Previous match" })
      .locator("svg.lucide-chevron-up"),
  ).toHaveCount(1);
  await expect(
    bar(page)
      .getByRole("button", { name: "Next match" })
      .locator("svg.lucide-chevron-down"),
  ).toHaveCount(1);
  // The text and the formatting bar glide aside to centre between the
  // sidebar and the column, as they do for version history, without
  // re-wrapping: nothing is left under the panel.
  const sidebar = (await page.locator(".sidebar").boundingBox())!;
  const middle = (sidebar.x + sidebar.width + panel.x) / 2;
  const centre = async (selector: string) => {
    const at = (await page.locator(selector).first().boundingBox())!;
    // + 0 turns -0 (a fraction of a pixel to the left) into 0.
    return Math.round(at.x + at.width / 2 - middle) + 0;
  };
  await expect.poll(() => centre(".tiptap p")).toBe(0);
  await expect.poll(() => centre(".formatbar")).toBe(0);
  const text = (await page.locator(".tiptap p").first().boundingBox())!;
  expect(text.x + text.width).toBeLessThanOrEqual(panel.x);

  const box = async (name: string | RegExp) =>
    (await bar(page)
      .getByRole("button", { name, exact: typeof name === "string" })
      .boundingBox())!;
  const close = await box("Close find");
  const previous = await box("Previous match");
  const next = await box("Next match");
  const toggle = await box(/^Replace \(/);
  const status = (await bar(page).getByRole("status").boundingBox())!;
  // Close is the top-right control.
  expect(close.y - panel.y).toBeLessThan(12);
  expect(panel.x + panel.width - (close.x + close.width)).toBeLessThan(12);
  // The arrows sit right after the count, on the same line.
  expect(
    Math.abs(previous.y + previous.height / 2 - (status.y + status.height / 2)),
  ).toBeLessThan(4);
  expect(previous.x - (status.x + status.width)).toBeLessThan(8);
  // The arrows are one tight pair; close stands apart from them.
  expect(next.x - (previous.x + previous.width)).toBeLessThan(1);
  expect(Math.round(previous.width)).toBe(21);
  expect(close.x - (next.x + next.width)).toBeGreaterThanOrEqual(8);
  // The replace toggle is on the bottom row, below the field.
  expect(toggle.y).toBeGreaterThan(close.y + close.height);
  await bar(page)
    .getByRole("button", { name: /^Replace \(/ })
    .click();
  await expect(replaceWith(page)).toBeVisible();
  const field = (await replaceWith(page).boundingBox())!;
  const moved = await box("Hide replace");
  expect(moved.y).toBeGreaterThan(field.y + field.height);
  await expect(
    bar(page).getByRole("button", { name: "Hide replace" }),
  ).toHaveAttribute("aria-expanded", "true");
});

for (const [kind, extra] of [
  ["visual editor", ""],
  ["source view", "\n\n[[Notes]]"],
] as const)
  test(`the arrows scroll the page to the chosen match (${kind})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await start(page);
    const lines = Array.from(
      { length: 120 },
      (_, i) =>
        `Paragraph ${i} of a long chapter, with enough words to wrap onto a second line here.`,
    );
    lines[3] = "Anna arrives early.";
    lines[60] = "Anna again, in the middle.";
    lines[118] = "Anna at the very end.";
    await upload(page, "Long.md", lines.join("\n\n") + extra + "\n");
    await page.keyboard.press("ControlOrMeta+f");
    await find(page).fill("Anna");
    await expect(bar(page).getByRole("status")).toHaveText("1 of 3");
    const current = page.locator(".find-match.current");
    const formatbar = (await page.locator(".formatbar").boundingBox())!;
    for (const [step, words] of [
      ["2 of 3", "again"],
      ["3 of 3", "very end"],
      ["1 of 3", "arrives"],
    ] as const) {
      await bar(page).getByRole("button", { name: "Next match" }).click();
      await expect(bar(page).getByRole("status")).toHaveText(step);
      await expect(current).toHaveCount(1);
      // The current match is on screen, and not under the formatting bar.
      await expect(current).toBeInViewport({ ratio: 1 });
      await expect
        .poll(async () => {
          const at = (await current.boundingBox())!;
          return at.y + at.height <= formatbar.y && at.y >= 58;
        })
        .toBe(true);
      await expect(
        page.locator(":is(.tiptap p, .cm-line)", { has: current }),
      ).toContainText(words);
    }
  });

test("on a phone, find is a bar at the top of the writing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await start(page);
  await upload(page, "Phone.md", "Anna and Anna.\n");
  await page.keyboard.press("ControlOrMeta+f");
  const panel = (await bar(page).boundingBox())!;
  expect(panel.width).toBeGreaterThan(375 - 30);
  expect(panel.x).toBeGreaterThanOrEqual(0);
  await expect(
    bar(page).getByRole("button", { name: "Close find", exact: true }),
  ).toBeInViewport({ ratio: 1 });
  // It sits above the text, not over it.
  const text = (await page.locator(".tiptap p").first().boundingBox())!;
  expect(text.y).toBeGreaterThanOrEqual(panel.y + panel.height);
});

for (const scheme of ["light", "dark"] as const)
  test(`Replace and Hide replace are plain text buttons with a hover and a focus ring (${scheme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await start(page);
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle("dark", dark),
      scheme === "dark",
    );
    await page.locator(".tiptap").click();
    await page.keyboard.press("ControlOrMeta+f");
    const button = page.locator(".find-show-replace");
    for (const label of ["Replace", "Hide replace"]) {
      await expect(button).toHaveText(label);
      await page.mouse.move(400, 700);
      await animationsDone(page);
      await expect(button).toHaveCSS("border-top-width", "0px");
      await expect(button).toHaveCSS("box-shadow", "none");
      await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await button.hover();
      await animationsDone(page);
      await expect(button).not.toHaveCSS(
        "background-color",
        "rgba(0, 0, 0, 0)",
      );
      // Keyboard focus draws the ring.
      await button.focus();
      await pressTab(page, { shift: true });
      await pressTab(page);
      await expect(button).toBeFocused();
      await expect(button).toHaveCSS("outline-style", "solid");
      await expect(button).toHaveCSS("outline-width", "2px");
      await button.click();
    }
  });

test("Replace in all files underlines its Replace field in line with the search, and its toggles take find's colors", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();

  // Find's Match case, turned on: the colors to match.
  await page
    .getByRole("complementary", { name: "Views" })
    .getByRole("button", { name: /^Find/ })
    .click();
  const findCase = bar(page).getByRole("button", { name: "Match case" });
  await findCase.click();
  await expect(findCase).toHaveAttribute("aria-pressed", "true");
  const colors = (button: Locator) =>
    button.evaluate((el) => {
      const style = getComputedStyle(el);
      return { background: style.backgroundColor, color: style.color };
    });
  // Away from the pointer, so it shows its on fill, not the hover one.
  await page.mouse.move(0, 0);
  await animationsDone(page);
  const on = await colors(findCase);
  await page.keyboard.press("Escape");

  const dialog = await replaceInAllFiles(page, "Anna");
  const caseToggle = dialog.getByRole("button", { name: "Match case" });
  await caseToggle.click();
  await expect(caseToggle).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(0, 0);
  await animationsDone(page);
  expect(await colors(caseToggle)).toEqual(on);
  const off = dialog.getByRole("button", { name: "Whole words" });
  await expect(off).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

  // The Replace field: an underline, no box, its icon and words under the
  // search's.
  const field = dialog.locator(".project-replace-field");
  await expect(field).toHaveCSS("border-top-width", "0px");
  await expect(field).toHaveCSS("border-bottom-width", "1px");
  await expect(field).toHaveCSS("border-top-left-radius", "0px");
  const search = dialog.locator(".panel-search");
  const [searchIcon, replaceIcon] = await Promise.all([
    search.locator("svg").first().boundingBox(),
    field.locator("svg").boundingBox(),
  ]);
  expect(Math.round(replaceIcon!.x)).toBe(Math.round(searchIcon!.x));
  expect(Math.round(replaceIcon!.width)).toBe(Math.round(searchIcon!.width));
  const [findBox, replaceBox] = await Promise.all([
    dialog.getByRole("textbox", { name: "Find in all files" }).boundingBox(),
    dialog
      .getByRole("textbox", { name: "Replace in all files with" })
      .boundingBox(),
  ]);
  expect(Math.round(replaceBox!.x)).toBe(Math.round(findBox!.x));
  await expect(
    dialog.getByRole("textbox", { name: "Replace in all files with" }),
  ).toHaveCSS("font-size", "16px");
});
