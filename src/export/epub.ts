// Manuscript → EPUB 3, with an EPUB 2 table of contents for older readers.
// Each chapter is its own page so readers can jump between them.
import type { WritingDoc } from "../types";
import {
  BOOK_CSS,
  escapeXml,
  renderChapter,
  titleBlock,
  type HtmlContext,
} from "./html";
import { loadImages } from "./images";
import { chapterTitle, imageSources, type Manuscript } from "./manuscript";
import { zip, type ZipEntry } from "./zip";

const EPUB_CSS = `${BOOK_CSS}
body { margin: 0 5%; }
.title-page { text-align: center; padding-top: 25%; }
section.chapter > h1:first-child { margin-top: 2em; text-align: center; }
`;

const page = (m: Manuscript, title: string, body: string) =>
  `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXml(m.language)}" lang="${escapeXml(m.language)}">
<head>
<meta charset="utf-8" />
<title>${escapeXml(title)}</title>
<link rel="stylesheet" type="text/css" href="style.css" />
</head>
<body>
${body}</body>
</html>
`;

export async function buildEpub(
  m: Manuscript,
  docs: WritingDoc[],
  options: { id?: string; now?: Date } = {},
): Promise<Uint8Array> {
  const now = options.now ?? new Date();
  const id = options.id ?? crypto.randomUUID?.() ?? `${now.getTime()}`;
  const images = await loadImages(imageSources(m), !!m.options.remoteImages);
  const files = new Map<string, string>();
  const imageEntries: ZipEntry[] = [];
  for (const [src, image] of images) {
    if (!image) continue;
    const name = `images/image-${imageEntries.length + 1}.${image.extension}`;
    files.set(src, name);
    imageEntries.push({ name: `OEBPS/${name}`, data: image.bytes });
  }
  // Separate chapters only make sense when each starts a new page.
  const split = !m.compiled || m.options.chapters;
  const fileOf = (index: number) =>
    split ? `chapter-${index + 1}.xhtml` : "text.xhtml";
  const ctx: HtmlContext = {
    manuscript: m,
    docs,
    chapterHref: (i) => `${fileOf(i)}#${m.chapters[i].anchor}`,
    image: (src) => files.get(src) ?? null,
  };
  const section = (i: number) =>
    `<section class="chapter" id="${m.chapters[i].anchor}" epub:type="chapter">\n${renderChapter(i, ctx)}</section>\n`;
  const pages: { file: string; title: string; body: string }[] = [
    {
      file: "title.xhtml",
      title: m.title,
      body: `<section class="title-page" epub:type="titlepage">\n${titleBlock({ ...m, compiled: true })}</section>\n`,
    },
  ];
  if (split)
    m.chapters.forEach((c, i) =>
      pages.push({ file: fileOf(i), title: chapterTitle(c), body: section(i) }),
    );
  else
    pages.push({
      file: "text.xhtml",
      title: m.title,
      body: m.chapters.map((_, i) => section(i)).join("<hr />\n"),
    });
  const toc = m.chapters.map((c, i) => ({
    title: chapterTitle(c),
    href: ctx.chapterHref(i),
  }));
  const nav = page(
    m,
    "Contents",
    `<nav epub:type="toc" id="toc">\n<h1>Contents</h1>\n<ol>\n${toc
      .map(
        (t) =>
          `<li><a href="${escapeXml(t.href)}">${escapeXml(t.title)}</a></li>`,
      )
      .join("\n")}\n</ol>\n</nav>\n`,
  );
  const ncx = `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="urn:uuid:${id}" /></head>
<docTitle><text>${escapeXml(m.title)}</text></docTitle>
<navMap>
${toc
  .map(
    (t, i) =>
      `<navPoint id="nav-${i + 1}" playOrder="${i + 1}"><navLabel><text>${escapeXml(t.title)}</text></navLabel><content src="${escapeXml(t.href)}" /></navPoint>`,
  )
  .join("\n")}
</navMap>
</ncx>
`;
  const modified = now.toISOString().replace(/\.\d+Z$/, "Z");
  const manifest = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />`,
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />`,
    `<item id="css" href="style.css" media-type="text/css" />`,
    ...pages.map(
      (p, i) =>
        `<item id="page-${i}" href="${p.file}" media-type="application/xhtml+xml" />`,
    ),
    ...[...images.values()]
      .filter((image) => image)
      .map(
        (image, i) =>
          `<item id="image-${i + 1}" href="images/image-${i + 1}.${image!.extension}" media-type="${image!.mime}" />`,
      ),
  ];
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${escapeXml(m.language)}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="book-id">urn:uuid:${id}</dc:identifier>
<dc:title>${escapeXml(m.title)}</dc:title>
${m.author ? `<dc:creator>${escapeXml(m.author)}</dc:creator>\n` : ""}<dc:language>${escapeXml(m.language)}</dc:language>
<meta property="dcterms:modified">${modified}</meta>
</metadata>
<manifest>
${manifest.join("\n")}
</manifest>
<spine toc="ncx">
${pages.map((_, i) => `<itemref idref="page-${i}" />`).join("\n")}
</spine>
</package>
`;
  return zip(
    [
      { name: "mimetype", data: "application/epub+zip", store: true },
      {
        name: "META-INF/container.xml",
        data: `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" /></rootfiles>
</container>
`,
      },
      { name: "OEBPS/content.opf", data: opf },
      { name: "OEBPS/nav.xhtml", data: nav },
      { name: "OEBPS/toc.ncx", data: ncx },
      { name: "OEBPS/style.css", data: EPUB_CSS },
      ...pages.map((p) => ({
        name: `OEBPS/${p.file}`,
        data: page(m, p.title, p.body),
      })),
      ...imageEntries,
    ],
    now,
  );
}
