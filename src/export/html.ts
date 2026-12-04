// Manuscript → HTML. The same markup serves the HTML file, PDF printing and
// the chapters of an EPUB, so it is written as well-formed XHTML: void
// elements closed, only XML entities, and raw HTML in the Markdown shown as
// text rather than run.
import type { Token } from "marked";
import { resolveDocumentLink } from "../documentLinks";
import type { WritingDoc } from "../types";
import {
  decodeEntities,
  resolveLink,
  showsTitle,
  wikilinkText,
  type Manuscript,
} from "./manuscript";

export type HtmlContext = {
  manuscript: Manuscript;
  docs: WritingDoc[];
  /** Where a link to chapter `index` points. */
  chapterHref(index: number): string;
  /** The address to show an image from, or null to show its description. */
  image(src: string): string | null;
};

const XML_INVALID = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g;
export function escapeXml(text: string): string {
  return text
    .replace(XML_INVALID, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
const text = (value: string) => escapeXml(decodeEntities(value));

function link(
  ctx: HtmlContext,
  from: WritingDoc,
  href: string,
  inner: string,
  title?: string | null,
) {
  const target = resolveLink(ctx.manuscript, href, from, ctx.docs);
  const titled = title ? ` title="${escapeXml(title)}"` : "";
  if (target.kind === "external")
    return `<a href="${escapeXml(target.href)}"${titled}>${inner}</a>`;
  if (target.kind === "chapter")
    return `<a href="${escapeXml(ctx.chapterHref(target.index))}"${titled}>${inner}</a>`;
  return inner;
}

export function renderInline(
  tokens: Token[] | undefined,
  ctx: HtmlContext,
  from: WritingDoc,
): string {
  return (tokens ?? [])
    .map((token: any): string => {
      switch (token.type) {
        case "strong":
          return `<strong>${renderInline(token.tokens, ctx, from)}</strong>`;
        case "em":
          return `<em>${renderInline(token.tokens, ctx, from)}</em>`;
        case "del":
          return `<del>${renderInline(token.tokens, ctx, from)}</del>`;
        case "codespan":
          return `<code>${escapeXml(decodeEntities(token.text))}</code>`;
        case "br":
          return "<br />";
        case "link":
          return link(
            ctx,
            from,
            token.href,
            renderInline(token.tokens, ctx, from),
            token.title,
          );
        case "wikilink": {
          const target = resolveDocumentLink(token.target, from, ctx.docs);
          return link(
            ctx,
            from,
            token.target,
            escapeXml(wikilinkText(token, target)),
          );
        }
        case "image": {
          const src = ctx.image(token.href);
          if (!src)
            return token.text
              ? `<span class="image-missing">${text(token.text)}</span>`
              : "";
          const title = token.title ? ` title="${escapeXml(token.title)}"` : "";
          return `<img src="${escapeXml(src)}" alt="${text(token.text || "")}"${title} />`;
        }
        case "escape":
          return escapeXml(token.text);
        case "html":
          return /^<br\s*\/?>$/i.test(token.raw.trim())
            ? "<br />"
            : escapeXml(token.raw);
        case "checkbox":
          return "";
        default:
          return token.tokens
            ? renderInline(token.tokens, ctx, from)
            : text(token.text ?? token.raw ?? "");
      }
    })
    .join("");
}

const align = (value: string | null) =>
  value ? ` style="text-align: ${value}"` : "";

export function renderBlocks(
  tokens: Token[],
  ctx: HtmlContext,
  from: WritingDoc,
): string {
  return tokens
    .map((token: any): string => {
      switch (token.type) {
        case "space":
        case "def":
          return "";
        case "heading":
          return `<h${token.depth}>${renderInline(token.tokens, ctx, from)}</h${token.depth}>\n`;
        case "paragraph": {
          const only = token.tokens?.filter(
            (t: any) => t.type !== "text" || t.text.trim(),
          );
          const figure = only?.length === 1 && only[0].type === "image";
          return `<p${figure ? ' class="figure"' : ""}>${renderInline(token.tokens, ctx, from)}</p>\n`;
        }
        case "text":
          // A tight list item's words, without a paragraph around them.
          return token.tokens
            ? renderInline(token.tokens, ctx, from)
            : text(token.text);
        case "code":
          return `<pre><code>${escapeXml(token.text)}</code></pre>\n`;
        case "blockquote":
          return `<blockquote>\n${renderBlocks(token.tokens, ctx, from)}</blockquote>\n`;
        case "hr":
          return `<hr />\n`;
        case "list": {
          const tag = token.ordered ? "ol" : "ul";
          const start =
            token.ordered && token.start !== 1 && token.start !== ""
              ? ` start="${Number(token.start)}"`
              : "";
          const items = token.items
            .map((item: any) => {
              const box = item.task
                ? `<span class="task">${item.checked ? "☑" : "☐"}</span> `
                : "";
              return `<li${item.task ? ' class="task-item"' : ""}>${box}${renderBlocks(item.tokens, ctx, from)}</li>\n`;
            })
            .join("");
          return `<${tag}${start}>\n${items}</${tag}>\n`;
        }
        case "table": {
          const head = token.header
            .map(
              (cell: any, i: number) =>
                `<th${align(token.align[i])}>${renderInline(cell.tokens, ctx, from)}</th>`,
            )
            .join("");
          const rows = token.rows
            .map(
              (row: any[]) =>
                `<tr>${row
                  .map(
                    (cell, i) =>
                      `<td${align(token.align[i])}>${renderInline(cell.tokens, ctx, from)}</td>`,
                  )
                  .join("")}</tr>\n`,
            )
            .join("");
          return `<table>\n<thead><tr>${head}</tr></thead>\n<tbody>\n${rows}</tbody>\n</table>\n`;
        }
        case "html":
          return token.text.trim() ? `<p>${escapeXml(token.text)}</p>\n` : "";
        default:
          return token.tokens
            ? `<p>${renderInline(token.tokens, ctx, from)}</p>\n`
            : token.text
              ? `<p>${text(token.text)}</p>\n`
              : "";
      }
    })
    .join("");
}

/** One chapter: its anchor, the heading added from the file name, its text. */
export function renderChapter(index: number, ctx: HtmlContext) {
  const chapter = ctx.manuscript.chapters[index];
  const heading = chapter.heading
    ? `<h1>${escapeXml(chapter.heading)}</h1>\n`
    : "";
  return heading + renderBlocks(chapter.tokens, ctx, chapter.doc);
}

export function titleBlock(manuscript: Manuscript) {
  const title = showsTitle(manuscript)
    ? `<h1 class="book-title">${escapeXml(manuscript.title)}</h1>\n`
    : "";
  return `${title}${
    manuscript.author
      ? `<p class="byline">${escapeXml(manuscript.author)}</p>\n`
      : ""
  }`;
}

/** Reading type that suits a screen, a printed page and an e-reader. */
export const BOOK_CSS = `
body { font-family: Literata, Georgia, "Iowan Old Style", "Times New Roman", serif; line-height: 1.6; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; font-weight: 600; margin: 1.6em 0 0.6em; break-after: avoid; page-break-after: avoid; }
h1 { font-size: 1.75em; }
h2 { font-size: 1.35em; }
h3 { font-size: 1.15em; }
h4, h5, h6 { font-size: 1em; }
p { margin: 0 0 0.9em; orphans: 2; widows: 2; }
a { color: inherit; text-decoration-thickness: 0.06em; text-underline-offset: 0.15em; }
blockquote { margin: 1.2em 0; padding: 0 0 0 1.2em; border-left: 2px solid #c9c4bb; color: #4a4640; }
ul, ol { margin: 0 0 0.9em; padding-left: 1.6em; }
li > ul, li > ol { margin-bottom: 0; }
li.task-item { list-style: none; }
code { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-size: 0.88em; }
pre { white-space: pre-wrap; background: #f3f1ec; padding: 0.8em 1em; border-radius: 4px; break-inside: avoid; }
hr { border: 0; border-top: 1px solid #c9c4bb; width: 30%; margin: 2em auto; }
table { border-collapse: collapse; width: 100%; margin: 0 0 1em; font-size: 0.92em; break-inside: avoid; }
th, td { border: 1px solid #d8d3ca; padding: 0.35em 0.6em; text-align: left; vertical-align: top; }
th { font-weight: 600; }
img { max-width: 100%; height: auto; }
p.figure { text-align: center; }
.image-missing { font-style: italic; color: #6d685f; }
.book-title { font-size: 2.2em; text-align: center; margin: 2.5em 0 0.4em; }
.byline { text-align: center; font-size: 1.15em; font-style: italic; }
`;

const PAGE_CSS = `
html { background: #faf9f6; color: #24221f; }
body { max-width: 36em; margin: 0 auto; padding: 3em 1.25em 5em; font-size: 1.125rem; }
section.chapter + section.chapter { margin-top: 3em; }
.title-page { margin-bottom: 3em; }
@media (prefers-color-scheme: dark) {
  html { background: #1c1b19; color: #e6e2da; }
  blockquote { color: #bcb6ab; border-color: #55514a; }
  pre { background: #2a2825; }
  hr { border-color: #55514a; }
  th, td { border-color: #45423c; }
}
@page { margin: 1in; @bottom-center { content: counter(page); font-family: Georgia, serif; font-size: 10pt; color: #6d685f; } }
@page :first { @bottom-center { content: none; } }
@media print {
  html, body { background: none; color: #000; }
  body { max-width: none; padding: 0; font-size: 11.5pt; }
  .title-page { break-after: page; page-break-after: always; margin: 0; padding-top: 30vh; }
  section.chapter.new-page { break-before: page; page-break-before: always; margin-top: 0; }
  section.chapter.new-page > h1:first-child { margin-top: 2.5in; }
  a { text-decoration: none; }
}
`;

/** A complete page: the HTML export, and what PDF printing prints. */
export function htmlDocument(ctx: HtmlContext) {
  const m = ctx.manuscript;
  const newPage = m.compiled && m.options.chapters;
  const chapters = m.chapters
    .map(
      (_, i) =>
        `<section class="chapter${newPage ? " new-page" : ""}" id="${m.chapters[i].anchor}">\n${renderChapter(i, ctx)}</section>\n`,
    )
    .join(newPage ? "" : m.compiled ? "<hr />\n" : "");
  const opening = titleBlock(m);
  const title = m.compiled
    ? `<header class="title-page">\n${opening}</header>\n`
    : opening
      ? `<header>\n${opening}</header>\n`
      : "";
  return `<!doctype html>
<html lang="${escapeXml(m.language)}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeXml(m.title)}</title>
${m.author ? `<meta name="author" content="${escapeXml(m.author)}" />\n` : ""}<meta name="generator" content="Faden" />
<style>${BOOK_CSS}${PAGE_CSS}</style>
</head>
<body>
${title}${chapters}</body>
</html>
`;
}
