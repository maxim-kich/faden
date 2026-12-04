import test from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { JSDOM } from "jsdom";
import { loadTs } from "./load-ts.js";

const {
  buildManuscript,
  compileMarkdown,
  exportFileName,
  imageCounts,
  scopeDocs,
} = await loadTs("export/manuscript.ts");
const { buildDocx } = await loadTs("export/docx.ts");
const { buildEpub } = await loadTs("export/epub.ts");
const { htmlDocument } = await loadTs("export/html.ts");
const { crc32, zip } = await loadTs("export/zip.ts");

/** Reads every entry of a ZIP file, checking each CRC on the way. */
function unzip(bytes) {
  const buffer = Buffer.from(bytes);
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end > 0, "has an end of central directory");
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const entries = new Map();
  const order = [];
  for (let i = 0; i < count; i++) {
    assert.equal(buffer.readUInt32LE(at), 0x02014b50);
    const method = buffer.readUInt16LE(at + 10);
    const crc = buffer.readUInt32LE(at + 16);
    const size = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const offset = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    const localName = buffer.readUInt16LE(offset + 26);
    const start = offset + 30 + localName + buffer.readUInt16LE(offset + 28);
    const packed = buffer.subarray(start, start + size);
    const data = method === 8 ? inflateRawSync(packed) : packed;
    assert.equal(crc32(new Uint8Array(data)), crc, `CRC of ${name}`);
    entries.set(name, { data, method, offset });
    order.push(name);
    at += 46 + nameLength;
  }
  return { entries, order, text: (n) => entries.get(n)?.data.toString("utf8") };
}

const { window } = new JSDOM("");
function wellFormed(xml, name) {
  const doc = new window.DOMParser().parseFromString(xml, "application/xml");
  assert.equal(
    doc.getElementsByTagName("parsererror").length,
    0,
    `${name} is well-formed XML`,
  );
  return doc;
}

// A 2×1 PNG, enough for the header to give a size.
const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGM4URFgE9UDAApDArNESMURAAAAAElFTkSuQmCC";

const doc = (title, folder, markdown) => ({
  id: `${folder}/${title}`,
  title,
  folder,
  markdown,
  updated: "2026-01-01T00:00:00.000Z",
  comments: [],
  proposals: [],
  translations: {},
  chat: [],
});
const docs = [
  doc(
    "Beginning",
    "Novel",
    [
      "It was **bold** and *quiet* & ~~gone~~.",
      "",
      "- one",
      "- two",
      "  1. nested",
      "",
      "3. three",
      "4. four",
      "",
      "> A quote.",
      "",
      "See [[Ending]], [[Notes|my notes]] and [the web](https://example.com).",
      "",
      "| Name | Count |",
      "|:-----|------:|",
      "| Ann  | 2     |",
      "",
      `![A picture](${png})`,
      "",
      "<script>alert(1)</script>",
      "",
      "***",
      "",
      "Line `code` end.",
    ].join("\n"),
  ),
  doc("Ending", "Novel", "# The End\n\nBack to [the start](Beginning.md)."),
  doc("Prologue", "Novel/Part One", "Before it all."),
  doc("Notes", "", "Not in the novel."),
];
const options = {
  title: "",
  author: "Ada Writer",
  chapters: true,
  manuscriptFormat: false,
};
const folderScope = { kind: "folder", folder: "Novel" };
const novel = (extra = {}) =>
  buildManuscript(
    docs,
    { folders: [] },
    folderScope,
    { ...options, ...extra },
    "en-US",
  );

test("compile order follows the tree: subfolders first, then files by name", () => {
  assert.deepEqual(
    scopeDocs(docs, { folders: ["Novel/Empty"] }, folderScope).map(
      (d) => d.title,
    ),
    ["Prologue", "Beginning", "Ending"],
  );
  assert.deepEqual(
    scopeDocs(docs, { folders: [] }, { kind: "folder", folder: "" }).map(
      (d) => d.title,
    ),
    ["Prologue", "Beginning", "Ending", "Notes"],
  );
  const m = novel();
  assert.deepEqual(
    m.chapters.map((c) => c.doc.title),
    ["Prologue", "Beginning", "Ending"],
  );
  assert.equal(m.title, "Novel");
  // A file that starts with a heading keeps it; the others get their name.
  assert.deepEqual(
    m.chapters.map((c) => c.heading),
    ["Prologue", "Beginning", null],
  );
});

test("a compiled export follows the writer's own order of the tree", async () => {
  // Ending first, then the Part One folder, then Beginning; Notes (outside
  // the folder) stays out.
  const layout = {
    folders: [],
    order: { Novel: ["Novel/Ending", "/Part One", "Novel/Beginning"] },
  };
  const m = buildManuscript(docs, layout, folderScope, options, "en-US");
  assert.deepEqual(
    m.chapters.map((c) => c.doc.title),
    ["Ending", "Prologue", "Beginning"],
  );
  const text = unzip(await buildDocx(m, docs)).text("word/document.xml");
  assert.ok(text.indexOf("The End") < text.indexOf("Before it all."));
  assert.ok(text.indexOf("Before it all.") < text.indexOf("It was"));
  assert.match(
    compileMarkdown(m),
    /# The End[\s\S]*# Prologue[\s\S]*# Beginning/,
  );
});

test("Word export opens as a valid document with the manuscript's structure", async () => {
  const bytes = await buildDocx(novel(), docs, { paper: "letter" });
  const file = unzip(bytes);
  for (const name of [
    "[Content_Types].xml",
    "_rels/.rels",
    "word/document.xml",
    "word/_rels/document.xml.rels",
    "word/styles.xml",
    "word/numbering.xml",
    "word/footer1.xml",
    "docProps/core.xml",
    "word/media/image1.png",
  ]) {
    assert.ok(file.entries.has(name), `has ${name}`);
    if (!name.endsWith(".png")) wellFormed(file.text(name), name);
  }
  const xml = file.text("word/document.xml");
  const body = wellFormed(xml, "document");
  const text = [...body.getElementsByTagName("w:t")]
    .map((t) => t.textContent)
    .join("");
  // Title page, then chapters headed by file names where needed.
  assert.match(text, /^NovelAda WriterPrologueBefore it all\.Beginning/);
  assert.match(xml, /<w:pStyle w:val="Title"\/>/);
  assert.match(xml, /<w:pStyle w:val="Heading1"\/>/);
  assert.equal((xml.match(/<w:pageBreakBefore\/>/g) || []).length, 3);
  assert.match(xml, /<w:b\/><\/w:rPr><w:t xml:space="preserve">bold/);
  assert.match(xml, /<w:i\/><\/w:rPr><w:t xml:space="preserve">quiet/);
  assert.match(xml, /<w:strike\/>/);
  assert.match(text, /quiet & gone\./);
  // Lists use Word numbering; the numbered list starts at 3.
  assert.match(xml, /<w:numPr><w:ilvl w:val="1"\/>/);
  assert.match(
    file.text("word/numbering.xml"),
    /<w:startOverride w:val="3"\/>/,
  );
  assert.match(xml, /<w:pStyle w:val="Quote"\/>/);
  assert.match(xml, /<w:tbl>/);
  assert.match(
    xml,
    /<w:jc w:val="right"\/><\/w:pPr><w:r><w:t xml:space="preserve">2/,
  );
  // Links: the web stays a link, a file in the export points at its chapter,
  // any other file is plain text. No brackets survive.
  assert.match(
    file.text("word/_rels/document.xml.rels"),
    /Target="https:\/\/example.com" TargetMode="External"/,
  );
  assert.match(xml, /<w:hyperlink w:anchor="chapter_3">.*?Ending/);
  assert.match(xml, /<w:hyperlink w:anchor="chapter_2">.*?the start/);
  assert.match(xml, /<w:bookmarkStart w:id="\d+" w:name="chapter_3"\/>/);
  assert.match(text, /my notes/);
  assert.doesNotMatch(text, /\[\[|\]\]/);
  // The picture is embedded at its size; raw HTML is shown as text.
  assert.match(xml, /<wp:extent cx="19050" cy="9525"\/>/);
  assert.match(xml, /descr="A picture"/);
  assert.match(text, /<script>alert\(1\)<\/script>/);
  assert.match(xml, /CodeChar/);
  assert.match(file.text("word/footer1.xml"), / PAGE /);
  assert.match(xml, /<w:pgSz w:w="12240" w:h="15840"\/>/);
  assert.match(file.text("docProps/core.xml"), /<dc:creator>Ada Writer</);
});

test("standard manuscript format: Times 12 pt, double spaced, 1-inch margins, page numbers", async () => {
  const single = buildManuscript(
    docs,
    [],
    { kind: "doc", id: "Novel/Ending" },
    { ...options, title: "The End", manuscriptFormat: true },
    "en-GB",
  );
  const file = unzip(await buildDocx(single, docs));
  const styles = file.text("word/styles.xml");
  assert.match(styles, /w:ascii="Times New Roman"/);
  assert.match(styles, /<w:sz w:val="24"\/>/);
  assert.match(styles, /<w:spacing w:after="0" w:line="480"/);
  const xml = file.text("word/document.xml");
  assert.match(
    xml,
    /<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/,
  );
  assert.match(xml, /<w:pgSz w:w="11906" w:h="16838"\/>/);
  assert.match(xml, /<w:titlePg\/>/);
  assert.match(xml, /About 100 words/);
  // The file's own heading is the title, so it isn't repeated.
  assert.doesNotMatch(xml, /w:val="Title"/);
  assert.match(xml, /by Ada Writer/);
  assert.match(file.text("word/header1.xml"), /Writer \/ THE END \/ .* PAGE /);
});

test("files that run on are joined with scene breaks, not new pages", async () => {
  const file = unzip(await buildDocx(novel({ chapters: false }), docs));
  const xml = file.text("word/document.xml");
  // Only the title page ends with a page break.
  assert.equal((xml.match(/<w:pageBreakBefore\/>/g) || []).length, 1);
  assert.ok((xml.match(/w:val="SceneBreak"/g) || []).length >= 3);
});

test("EPUB export is a valid e-book with a chapter per file", async () => {
  const bytes = await buildEpub(novel(), docs, {
    id: "test-id",
    now: new Date("2026-02-03T04:05:06Z"),
  });
  const file = unzip(bytes);
  // The mimetype comes first and uncompressed, as readers require.
  assert.equal(file.order[0], "mimetype");
  assert.equal(file.entries.get("mimetype").method, 0);
  assert.equal(file.text("mimetype"), "application/epub+zip");
  wellFormed(file.text("META-INF/container.xml"), "container");
  const opf = file.text("OEBPS/content.opf");
  wellFormed(opf, "content.opf");
  assert.match(opf, /<dc:title>Novel<\/dc:title>/);
  assert.match(opf, /<dc:creator>Ada Writer<\/dc:creator>/);
  assert.match(opf, /<dc:language>en-US<\/dc:language>/);
  assert.match(opf, /dcterms:modified">2026-02-03T04:05:06Z</);
  assert.match(opf, /href="images\/image-1.png" media-type="image\/png"/);
  const spine = [...opf.matchAll(/<itemref idref="([^"]+)"/g)].length;
  assert.equal(spine, 4); // title page and three chapters
  const nav = file.text("OEBPS/nav.xhtml");
  wellFormed(nav, "nav");
  assert.match(nav, /href="chapter-1.xhtml#chapter_1">Prologue</);
  assert.match(nav, /href="chapter-3.xhtml#chapter_3">The End</);
  wellFormed(file.text("OEBPS/toc.ncx"), "toc.ncx");
  for (const name of file.order.filter((n) => n.endsWith(".xhtml")))
    wellFormed(file.text(name), name);
  const chapter = file.text("OEBPS/chapter-2.xhtml");
  assert.match(chapter, /<h1>Beginning<\/h1>/);
  assert.match(chapter, /<strong>bold<\/strong> and <em>quiet<\/em> &amp;/);
  assert.match(chapter, /<a href="chapter-3.xhtml#chapter_3">Ending<\/a>/);
  assert.match(chapter, /, my notes and <a href="https:\/\/example.com">/);
  assert.doesNotMatch(chapter, /\[\[/);
  assert.match(chapter, /<ol start="3">/);
  assert.match(chapter, /<blockquote>/);
  assert.match(chapter, /<th style="text-align: left">Name<\/th>/);
  assert.match(chapter, /<img src="images\/image-1.png" alt="A picture" \/>/);
  assert.match(chapter, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.ok(file.entries.has("OEBPS/images/image-1.png"));
  assert.match(file.text("OEBPS/title.xhtml"), /Ada Writer/);
});

test("HTML export is one page with internal links and escaped HTML", () => {
  const m = novel();
  const html = htmlDocument({
    manuscript: m,
    docs,
    chapterHref: (i) => `#${m.chapters[i].anchor}`,
    image: (src) => src,
  });
  assert.match(html, /<title>Novel<\/title>/);
  assert.match(html, /<meta name="author" content="Ada Writer" \/>/);
  assert.match(html, /<section class="chapter new-page" id="chapter_3">/);
  assert.match(html, /<a href="#chapter_3">Ending<\/a>/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /\[\[/);
  assert.match(html, /@media print/);
  assert.match(html, /break-before: page/);
});

test("Markdown export joins a folder and keeps one file as it is", () => {
  assert.equal(
    compileMarkdown(
      buildManuscript(
        docs,
        { folders: [] },
        { kind: "doc", id: "/Notes" },
        options,
      ),
    ),
    "Not in the novel.",
  );
  const md = compileMarkdown(novel());
  assert.match(md, /^# Novel\n\nAda Writer\n\n# Prologue\n\nBefore it all\./);
  assert.match(md, /# The End/);
  assert.match(compileMarkdown(novel({ chapters: false })), /\n\* \* \*\n/);
  assert.equal(exportFileName('My: "Book"', "docx"), "My Book.docx");
  // A file's own name is already valid and is kept exactly.
  assert.equal(exportFileName("Two  spaces", "md"), "Two  spaces.md");
  assert.equal(exportFileName(".hidden", "md"), ".hidden.md");
  assert.equal(exportFileName("..", "md"), "Untitled.md");
});

test("zip entries are compressed and readable", async () => {
  const text = "Faden ".repeat(500);
  const file = unzip(
    await zip([
      { name: "a.txt", data: text },
      { name: "ü/b.bin", data: new Uint8Array([1, 2, 3]) },
    ]),
  );
  assert.equal(file.entries.get("a.txt").method, 8);
  assert.equal(file.text("a.txt"), text);
  assert.deepEqual([...file.entries.get("ü/b.bin").data], [1, 2, 3]);
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("web images are fetched only when the writer asks; others use their description", async () => {
  const pictures = [
    doc(
      "Pictures",
      "",
      `![Pasted](${png})\n\n![From the web](https://images.example/a.png)\n\n![Next to the file](images/b.png)`,
    ),
  ];
  const scope = { kind: "doc", id: "/Pictures" };
  const m = (remoteImages) =>
    buildManuscript(pictures, { folders: [] }, scope, {
      ...options,
      remoteImages,
    });
  assert.deepEqual(imageCounts(m(false)), {
    embedded: 1,
    web: 1,
    unsupported: 1,
  });
  const realFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = async (url) => {
    fetched.push(String(url));
    return new Response(Buffer.from(png.split(",")[1], "base64"));
  };
  try {
    let xml = unzip(await buildDocx(m(false), pictures)).text(
      "word/document.xml",
    );
    assert.deepEqual(fetched, []);
    assert.equal((xml.match(/<w:drawing>/g) || []).length, 1);
    assert.match(xml, /From the web/);
    assert.match(xml, /Next to the file/);
    const epub = unzip(await buildEpub(m(false), pictures));
    assert.deepEqual(fetched, []);
    assert.match(
      epub.text("OEBPS/chapter-1.xhtml"),
      /<span class="image-missing">From the web<\/span>/,
    );
    xml = unzip(await buildDocx(m(true), pictures)).text("word/document.xml");
    assert.deepEqual(fetched, ["https://images.example/a.png"]);
    assert.equal((xml.match(/<w:drawing>/g) || []).length, 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});
