import { test, expect, type Page, type Download } from "./test";
import { backUp, dialogClosed, followDialogs, keys } from "./helpers";
async function start(page: Page) {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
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
async function exportMarkdown(page: Page) {
  // Rarely in Firefox, a late editor focus change closes the menu while it is
  // still animating open. Reopen it instead of failing on the detached item.
  await expect(async () => {
    const item = page.getByRole("menuitem", { name: "Export" });
    if (!(await item.isVisible()))
      await page
        .getByRole("button", { name: "File menu", exact: true })
        .click();
    await item.click({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
  const dialog = page.getByRole("dialog", { name: "Export" });
  await dialog.getByText("Markdown", { exact: true }).click();
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  return downloaded(await pending);
}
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

test("editor first has no advanced surfaces and writing survives autosave, reload and Markdown export", async ({
  page,
}) => {
  const advancedRequests: string[] = [];
  page.on("request", (r) => {
    if (/\/api\/(ai|account|search|read)/.test(r.url()))
      advancedRequests.push(r.url());
  });
  await page.addInitScript(() =>
    Object.defineProperty(crypto, "randomUUID", {
      configurable: true,
      value: undefined,
    }),
  );
  await start(page);
  await expect(
    page.getByRole("button", {
      // Settings is a writing feature now; the AI surfaces stay hidden.
      name: /^(Research|Writing chat|Comments|Translate)$/,
    }),
  ).toHaveCount(0);
  await expect(
    page.locator(".tool-panel,.library-view,.chat-launcher"),
  ).toHaveCount(0);
  await page.locator(".tiptap").fill("These are the words I want to keep.");
  // The first IndexedDB write can be slow on a cold CI browser and dev server.
  await expect(page.getByRole("status")).toContainText("Saved", {
    timeout: 15000,
  });
  await page.reload();
  await expect(page.locator(".tiptap")).toHaveText(
    "These are the words I want to keep.",
  );
  expect(await exportMarkdown(page)).toBe(
    "These are the words I want to keep.",
  );
  expect(advancedRequests).toEqual([]);
});

test("files and nested folders can be created, renamed and moved without losing writing", async ({
  page,
}) => {
  await start(page);
  await followDialogs(page);
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Folder name", exact: true })
    .fill("Drafts/Essays");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await createFile(page, "A short essay");
  await page.locator(".tiptap").fill("My manuscript stays here.");
  await page
    .getByRole("button", { name: "File actions: A short essay", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Move", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Move file" })
    .getByRole("option", { name: "Essays Drafts" })
    .click();
  await dialogClosed(page);
  await expect(
    page.getByRole("textbox", { name: "Document title", exact: true }),
  ).toHaveAttribute("title", "Drafts/Essays/A short essay.md");
  await page
    .getByRole("button", { name: "Folder actions: Drafts", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Folder name", exact: true })
    .fill("Writing");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await dialogClosed(page);
  await expect(
    page.getByRole("textbox", { name: "Document title", exact: true }),
  ).toHaveAttribute("title", "Writing/Essays/A short essay.md");
  const title = page.getByRole("textbox", {
    name: "Document title",
    exact: true,
  });
  await title.fill("Revised essay");
  await title.press("Tab");
  await expect(
    page.getByRole("textbox", { name: "Document title", exact: true }),
  ).toHaveAttribute("title", "Writing/Essays/Revised essay.md");
  expect(await exportMarkdown(page)).toBe("My manuscript stays here.");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Revised essay");
  await expect(page.locator(".tiptap")).toHaveText("My manuscript stays here.");
});

test("internal link picker opens files and renaming a target updates real Markdown links but leaves code alone", async ({
  page,
}) => {
  await start(page);
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles([
      {
        name: "Draft.md",
        mimeType: "text/markdown",
        buffer: Buffer.from(
          "Read [the notes](Notes.md).\n\n`[example](Notes.md)`",
        ),
      },
      {
        name: "Notes.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("The supporting notes."),
      },
    ]);
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Draft");
  await page.locator(".tiptap a").click({ modifiers: ["ControlOrMeta"] });
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Notes");
  const title = page.getByRole("textbox", { name: "Document title" });
  await title.fill("Evidence");
  await title.press("Tab");
  await page
    .locator(".file-tree .tree-name")
    .filter({ hasText: "Draft" })
    .click();
  await expect(page.locator(".tiptap a")).toHaveAttribute(
    "href",
    "Evidence.md",
  );
  const output = await exportMarkdown(page);
  expect(output).toContain("[the notes](Evidence.md)");
  expect(output).toContain("`[example](Notes.md)`");
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog", { name: "Insert link" })).toBeVisible();
  await page
    .getByRole("textbox", { name: "Link text" })
    .fill("Another reference");
  await page
    .getByRole("combobox", { name: "Find a file to link" })
    .fill("Evidence");
  await page.getByRole("option").filter({ hasText: "Evidence" }).click();
  await expect(
    page.locator(".tiptap a").filter({ hasText: "Another reference" }),
  ).toHaveAttribute("href", "Evidence.md");
  await page
    .locator(".tiptap a")
    .filter({ hasText: "Another reference" })
    .click({ modifiers: ["ControlOrMeta"] });
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Evidence");
});

test("unsupported source imports preserve every BOM and CRLF byte through editing and export", async ({
  page,
}) => {
  await start(page);
  const original =
    "\uFEFF# Manuscript\r\n\r\nA footnote[^a].\r\n\r\n[^a]: Kept exactly.\r\n\r\n<div>Raw content</div>\r\n";
  await upload(page, "Extended.md", original);
  const source = page.getByRole("textbox", {
    name: "Markdown source editor",
    exact: true,
  });
  await expect(source).toContainText("Kept exactly.");
  expect(await exportMarkdown(page)).toBe(original);
  await source.click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type("Human addition.");
  expect(await exportMarkdown(page)).toBe(original + "Human addition.");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "Markdown source editor" }),
  ).toContainText("Human addition.");
});

test("old workspace metadata remains in backups while the visible app stays writing-only", async ({
  page,
}) => {
  await start(page);
  const old = {
    version: 1,
    id: "legacy",
    activeId: "doc",
    folders: [],
    sources: [],
    chat: [{ role: "user", content: "Archived parent chat" }],
    docs: [
      {
        id: "doc",
        title: "Recovered",
        folder: "",
        markdown: "Existing writing.",
        updated: "2026-11-16T00:00:00Z",
        comments: [
          {
            id: "c1",
            blockId: "old-block",
            quote: "Existing",
            text: "Archived comment",
            author: "You",
            resolved: false,
            replies: [],
          },
        ],
        proposals: [],
        translations: {
          Spanish: {
            "old-block": {
              text: "Escritura anterior.",
              source: "Existing writing.",
            },
          },
        },
        chat: [],
      },
    ],
    settings: {
      context: "Archived context",
      style: "Archived style",
      instructions: "Archived guidance",
      language: "Spanish",
      fontSize: 20,
      openToLibrary: false,
    },
  };
  await page
    .locator("input[type=file]")
    .nth(2)
    .setInputFiles({
      name: "old.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(old)),
    });
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Recovered");
  await page.locator(".tiptap").fill("Existing writing. My new paragraph.");
  const backup = JSON.parse(await backUp(page));
  // The old comment is kept, now anchored to its passage.
  expect(backup.docs[0].comments).toEqual([
    expect.objectContaining({
      id: "c1",
      quote: "Existing",
      text: "Archived comment",
      resolved: false,
      anchor: expect.objectContaining({ text: "Existing", offset: 0 }),
    }),
  ]);
  expect(backup.docs[0].translations).toEqual(old.docs[0].translations);
  expect(backup.chat).toEqual(old.chat);
  // The archived AI settings survive; appearance defaults are added.
  const { appearance, ...settings } = backup.settings;
  expect(settings).toEqual(old.settings);
  expect(appearance).toMatchObject({
    mode: "system",
    theme: "margin",
    css: "",
  });
  expect(backup.docs[0].markdown).toContain("My new paragraph.");
  await expect(page.locator(".tool-panel,.translation-pane")).toHaveCount(0);
});

test("focus mode and a narrow screen leave the manuscript usable without horizontal overflow", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("A focused paragraph.");
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(page.locator(".sidebar")).toHaveCount(0);
  // The formatting bar waits, unseen, for the mouse.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const bar = document.querySelector(".formatbar");
        return bar ? getComputedStyle(bar).opacity : "gone";
      }),
    )
    .toMatch(/^(0|gone)$/);
  await expect(page.locator(".tiptap")).toBeVisible();
  await page.keyboard.press("Escape");
  // Full screen goes after focus mode's move; then the window can resize.
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("dialog", { name: "Files" })).toHaveCount(0);
  await expect(page.locator(".tiptap")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type(" More writing.");
  await expect(page.locator(".tiptap")).toContainText("More writing.");
});

test("quick-open and in-document find keep navigation within writing", async ({
  page,
}) => {
  await start(page);
  await upload(
    page,
    "Findable.md",
    "A quiet paragraph.\n\nAnother quiet paragraph.",
  );
  await page.keyboard.press("ControlOrMeta+f");
  const find = page.getByRole("textbox", {
    name: "Find in document",
    exact: true,
  });
  await expect(find).toBeFocused();
  await find.fill("quiet");
  await expect(page.locator(".document-find")).toContainText("2");
  await page.keyboard.press("Escape");
  await expect(find).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+o");
  await page
    .getByRole("combobox", { name: "Find file", exact: true })
    .fill("Untitled");
  await page.getByRole("option").filter({ hasText: "Untitled" }).click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Untitled");
});

test("immediate refresh keeps recent source and a failed save warns before leaving", async ({
  page,
}) => {
  await start(page);
  const original = "A footnote[^a].\n\n[^a]: Original footnote.\n";
  await upload(page, "Recent.md", original);
  const source = page.getByRole("textbox", { name: "Markdown source editor" });
  await source.click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type("The newest sentence.");
  expect(await exportMarkdown(page)).toBe(original + "The newest sentence.");
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "Markdown source editor" }),
  ).toContainText("The newest sentence.");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.evaluate(() => {
    (globalThis as any).__originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () {
      throw new DOMException("Save failure fixture", "QuotaExceededError");
    };
  });
  await page.getByRole("textbox", { name: "Markdown source editor" }).click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type(" Still mine.");
  await expect(page.locator(".save-indicator")).toHaveText("Not saved");
  await expect(page.locator(".save-indicator")).toBeVisible();
  const dialogPromise = page.waitForEvent("dialog").then(async (dialog) => {
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
  });
  await Promise.all([
    dialogPromise,
    page.evaluate(() => window.location.reload()),
  ]);
  await expect(
    page.getByRole("textbox", { name: "Markdown source editor" }),
  ).toContainText("Still mine.");
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = (globalThis as any).__originalPut;
  });
  // With room again, the next save may come by itself before Retry save is
  // pressed; either way the writing ends up saved.
  const retry = page.getByRole("button", { name: "Retry save", exact: true });
  const saved = page.locator(".save-indicator", { hasText: /^Saved$/ });
  await expect(retry.or(saved).first()).toBeVisible();
  if (await retry.isVisible())
    await retry.click({ timeout: 2000 }).catch(() => {});
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
});

test("renaming another sidebar file keeps the open manuscript identity unchanged", async ({
  page,
}) => {
  await start(page);
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles([
      {
        name: "Manuscript.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("My open manuscript."),
      },
      {
        name: "Notes.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("Separate notes."),
      },
    ]);
  const title = page.getByRole("textbox", {
    name: "Document title",
    exact: true,
  });
  await expect(title).toHaveValue("Manuscript");
  await page
    .getByRole("button", { name: "File actions: Notes", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Evidence");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(title).toHaveValue("Manuscript");
  await title.focus();
  await title.press("Tab");
  await expect(
    page.getByRole("textbox", { name: "Document title", exact: true }),
  ).toHaveAttribute("title", "Manuscript.md");
  expect(await exportMarkdown(page)).toBe("My open manuscript.");
  await expect(
    page.getByRole("button", { name: "File actions: Evidence", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.reload();
  await expect(title).toHaveValue("Manuscript");
});

test("restoring the open file and deleting another file keep the correct writing editable", async ({
  page,
}) => {
  await start(page);
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles([
      {
        name: "Draft.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("Earlier writing."),
      },
      {
        name: "Notes.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("Other notes."),
      },
    ]);
  const backup = await backUp(page);
  await page.locator(".tiptap").fill("Later writing to replace.");
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "earlier.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  await expect(page.locator(".tiptap")).toHaveText("Earlier writing.");
  await expect(
    page.getByRole("button", { name: "Bold", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "File actions: Notes", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Bold", exact: true }),
  ).toBeEnabled();
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type(" Still editable.");
  expect(await exportMarkdown(page)).toBe("Earlier writing. Still editable.");
});
