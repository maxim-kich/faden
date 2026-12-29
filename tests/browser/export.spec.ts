import { test, expect, type Page, type Download } from "./test";
import { settle } from "./helpers";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import os from "node:os";
import path from "node:path";

async function bytes(download: Download) {
  const chunks: Buffer[] = [];
  for await (const chunk of (await download.createReadStream())!)
    chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}
function unzip(buffer: Buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const files = new Map<string, string>();
  let at = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < buffer.readUInt16LE(end + 10); i++) {
    const method = buffer.readUInt16LE(at + 10);
    const size = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const offset = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    const start =
      offset +
      30 +
      buffer.readUInt16LE(offset + 26) +
      buffer.readUInt16LE(offset + 28);
    const packed = buffer.subarray(start, start + size);
    files.set(
      name,
      (method === 8 ? inflateRawSync(packed) : packed).toString("utf8"),
    );
    at += 46 + nameLength;
  }
  return files;
}

async function importNovel(page: Page) {
  const root = await mkdtemp(path.join(os.tmpdir(), "faden-export-"));
  const folder = path.join(root, "Novel");
  await mkdir(folder);
  await writeFile(
    path.join(folder, "Beginning.md"),
    "It was a **dark** night. See [[Ending]].\n",
  );
  await writeFile(path.join(folder, "Ending.md"), "# The End\n\nDawn came.\n");
  await page.locator("input[webkitdirectory]").setInputFiles(folder);
  await expect(
    page.getByRole("button", { name: "Ending", exact: true }),
  ).toBeVisible();
  await rm(root, { recursive: true, force: true });
}

async function openExport(page: Page) {
  await page.getByRole("button", { name: "File menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Export" }).click();
  return page.getByRole("dialog", { name: "Export" });
}

test("the export code loads only when the writer exports", async ({ page }) => {
  const scripts: string[] = [];
  page.on("request", (r) => {
    if (r.resourceType() === "script") scripts.push(r.url());
  });
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await page.locator(".tiptap").fill("A short piece.");
  expect(scripts.filter((s) => /export|docx|epub/i.test(s))).toEqual([]);
  const dialog = await openExport(page);
  await expect(dialog.getByRole("radio", { name: /Word/ })).toBeChecked();
  expect(scripts.filter((s) => /docx/i.test(s))).toEqual([]);
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe("Untitled.docx");
  expect(scripts.filter((s) => /docx/i.test(s)).length).toBeGreaterThan(0);
  const docx = unzip(await bytes(download));
  expect(docx.get("word/document.xml")).toContain("A short piece.");
  await expect(dialog).toHaveCount(0);
});

test("an export that ends after its dialog was closed leaves the focus alone", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator(".tiptap").fill("A short piece.");
  // The export waits for its code, held back here.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/export\/run/, async (route) => {
    await held;
    await route.continue();
  });
  const dialog = await openExport(page);
  const asked = page.waitForRequest(/export\/run/);
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  await asked;
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".tiptap")).toBeFocused();
  const title = page.getByRole("textbox", { name: "Document title" });
  await title.focus();
  const download = page.waitForEvent("download");
  release();
  await download;
  await settle(page);
  await expect(title).toBeFocused();
});

test("a folder exports as one Word manuscript and one EPUB, in tree order", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await importNovel(page);
  await page
    .getByRole("button", { name: "Folder actions: Novel", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Export" }).click();
  const dialog = page.getByRole("dialog", { name: "Export" });
  await expect(dialog.getByText("2 files compiled into one")).toBeVisible();
  await expect(dialog.getByLabel("Title")).toHaveValue("Novel");
  await dialog.getByLabel("Author").fill("Ada Writer");
  await dialog
    .getByRole("switch", { name: "Standard manuscript format" })
    .click();
  let pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  let download = await pending;
  expect(download.suggestedFilename()).toBe("Novel.docx");
  const docx = unzip(await bytes(download));
  const xml = docx.get("word/document.xml")!;
  expect(xml.indexOf("dark")).toBeLessThan(xml.indexOf("Dawn came."));
  expect(xml).toContain('<w:hyperlink w:anchor="chapter_2">');
  expect(xml).not.toContain("[[");
  expect(docx.get("word/styles.xml")).toContain("Times New Roman");
  expect(docx.get("word/header1.xml")).toContain("Writer / NOVEL /");

  // The author, format and options are remembered for the next export.
  await page
    .getByRole("button", { name: "Folder actions: Novel", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Export" }).click();
  await expect(dialog.getByLabel("Author")).toHaveValue("Ada Writer");
  await dialog.getByText("EPUB", { exact: true }).click();
  await expect(
    dialog.getByRole("switch", { name: "Standard manuscript format" }),
  ).toHaveCount(0);
  pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  download = await pending;
  expect(download.suggestedFilename()).toBe("Novel.epub");
  const epub = unzip(await bytes(download));
  expect(epub.get("mimetype")).toBe("application/epub+zip");
  expect(epub.get("OEBPS/content.opf")).toContain(
    "<dc:creator>Ada Writer</dc:creator>",
  );
  expect(epub.get("OEBPS/chapter-1.xhtml")).toContain(
    '<a href="chapter-2.xhtml#chapter_2">Ending</a>',
  );
  expect(epub.get("OEBPS/nav.xhtml")).toContain(">The End</a>");
});

test("PDF uses the browser's print dialog with a print stylesheet", async ({
  page,
}) => {
  // Every frame reports what it was asked to print instead of printing.
  await page.addInitScript(() => {
    window.print = () => {
      (window.top as any).__printed = document.documentElement.outerHTML;
    };
  });
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await page.locator(".tiptap").fill("Words to print.");
  const dialog = await openExport(page);
  await dialog.getByText("PDF", { exact: true }).click();
  await expect(dialog.getByText("Choose “Save as PDF”")).toBeVisible();
  await dialog.getByRole("button", { name: "Print…" }).click();
  await expect(dialog).toHaveCount(0);
  const printed = await page.evaluate(() => (window as any).__printed);
  expect(printed).toContain("Words to print.");
  expect(printed).toContain("@media print");
  // Printing leaves the app's own title as it was.
  await expect(page).toHaveTitle(/Faden/);
});

test("a PDF ready after its dialog was closed prints without taking the focus", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.print = () => {
      (window.top as any).__printed = document.documentElement.outerHTML;
    };
  });
  await page.goto("/");
  await page.locator(".tiptap").fill("Words to print.");
  // Making the pages waits for its code, held back here.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/export\/html/, async (route) => {
    await held;
    await route.continue();
  });
  const dialog = await openExport(page);
  await dialog.getByText("PDF", { exact: true }).click();
  const asked = page.waitForRequest(/export\/html/);
  await dialog.getByRole("button", { name: "Print…" }).click();
  await asked;
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  const title = page.getByRole("textbox", { name: "Document title" });
  await title.fill("Draft");
  release();
  await expect
    .poll(() => page.evaluate(() => (window as any).__printed))
    .toContain("Words to print.");
  await settle(page);
  await expect(title).toBeFocused();
  await page.keyboard.type("s");
  await expect(title).toHaveValue("Drafts");
});

test("the export dialog fits a phone screen", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 700 });
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  const dialog = await openExport(page);
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  const button = (await dialog
    .getByRole("button", { name: "Export", exact: true })
    .boundingBox())!;
  expect(button.x + button.width).toBeLessThanOrEqual(360);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360);
});

test("web images stay out unless the writer asks; left-out pictures are named", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().startsWith("https://images.example/")) requests.push(r.url());
  });
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "Pictures.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(
        "![From the web](https://images.example/a.png)\n\n![Beside the file](images/b.png)\n",
      ),
    });
  await expect(
    page.getByRole("textbox", { name: "Document title", exact: true }),
  ).toHaveValue("Pictures");
  const dialog = await openExport(page);
  const web = dialog.getByRole("switch", { name: "Include web images" });
  await expect(web).not.toBeChecked();
  await expect(dialog.getByText("1 picture from the web.")).toBeVisible();
  await expect(dialog.getByText("1 picture can’t be included")).toBeVisible();
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const docx = unzip(await bytes(await pending));
  expect(docx.get("word/document.xml")).toContain("From the web");
  expect(docx.get("word/document.xml")).not.toContain("<w:drawing>");
  expect(requests).toEqual([]);
  // The HTML file keeps addresses as written, so the switch isn't offered.
  await openExport(page);
  await dialog.getByText("HTML", { exact: true }).click();
  await expect(web).toHaveCount(0);
});

test("a compiled export follows the order the writer gave the chapters", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  const root = await mkdtemp(path.join(os.tmpdir(), "faden-export-order-"));
  const book = path.join(root, "The Lighthouse Keeper");
  await mkdir(path.join(book, "Chapters"), { recursive: true });
  await mkdir(path.join(book, "Notes"));
  for (const [name, text] of [
    ["Arrival", "The boat left her at the rocks."],
    ["Storm", "The lamp went out at midnight."],
    ["Morning", "Nobody had noticed."],
  ])
    await writeFile(path.join(book, "Chapters", `${name}.md`), `${text}\n`);
  await writeFile(path.join(book, "Notes", "People.md"), "Keeper, sister.\n");
  await page.locator("input[webkitdirectory]").setInputFiles(book);
  const storm = page.getByRole("button", { name: "Storm", exact: true });
  await expect(storm).toBeVisible();
  // Only now: the browser reads the files after the input changes.
  await expect(
    page.getByRole("button", { name: "People", exact: true }),
  ).toBeVisible();
  await rm(root, { recursive: true, force: true });
  // A–Z would be Arrival, Morning, Storm. Put Storm first.
  for (let i = 0; i < 2; i++) {
    await page
      .getByRole("button", { name: "File actions: Storm", exact: true })
      .click();
    await page.getByRole("menuitem", { name: /^Move up/ }).click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(page.getByText(`Storm moved to ${2 - i} of 3`)).toBeVisible();
  }
  const names = page.locator(
    ".tree-row .tree-name:has(svg.lucide-file) > span",
  );
  await expect(names).toHaveText([
    "Untitled",
    "Storm",
    "Arrival",
    "Morning",
    "People",
  ]);

  await page
    .getByRole("button", {
      name: "Folder actions: The Lighthouse Keeper/Chapters",
      exact: true,
    })
    .click();
  await page.getByRole("menuitem", { name: "Export" }).click();
  const dialog = page.getByRole("dialog", { name: "Export" });
  await expect(dialog.getByText("3 files compiled into one")).toBeVisible();
  await expect(dialog.getByLabel("Title")).toHaveValue("Chapters");
  await dialog.getByText("Markdown", { exact: true }).click();
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe("Chapters.md");
  const markdown = (await bytes(download)).toString("utf8");
  expect([...markdown.matchAll(/^# (.+)$/gm)].map((m) => m[1])).toEqual([
    "Chapters",
    "Storm",
    "Arrival",
    "Morning",
  ]);
  expect(markdown).not.toContain("Keeper, sister.");
});

test("Markdown from Export is the file exactly as kept, with its own name", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  // A byte-exact file: BOM and CRLF. (Firefox and WebKit change spaces in
  // download names themselves, so the name rules live in the unit tests.)
  const original = "﻿# Draft\r\n\r\nFirst  line.\r\n";
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "Draft-2.v2.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(original),
    });
  await expect(
    page.getByRole("textbox", { name: "Document title", exact: true }),
  ).toHaveValue("Draft-2.v2");
  await page.getByRole("button", { name: "File menu", exact: true }).click();
  // In the browser the File menu has one way to export: Export.
  await expect(page.getByRole("menuitem", { name: /Markdown/ })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Export" }).click();
  const dialog = page.getByRole("dialog", { name: "Export" });
  await dialog.getByText("Markdown", { exact: true }).click();
  // One file in Markdown needs no title or author.
  await expect(dialog.getByLabel("Title")).toHaveCount(0);
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe("Draft-2.v2.md");
  expect((await bytes(download)).toString("utf8")).toBe(original);
});
