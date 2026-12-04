// What every export format shares: which files go in, in which order, their
// Markdown parsed once, and where each link should point in the result.
// Pure, so the formats can be tested without a browser.
import { Marked, type Token, type TokenizerExtension } from "marked";
import { resolveDocumentLink } from "../documentLinks";
import { treeDocs } from "../treeOrder";
import { countWords } from "../wordCount";
import type { Workspace, WritingDoc } from "../types";

export type ExportFormat = "docx" | "pdf" | "epub" | "html" | "md";
/** One file, or every file in a folder and its subfolders ("" is all files). */
export type ExportScope =
  { kind: "doc"; id: string } | { kind: "folder"; folder: string };
export type ExportOptions = {
  title: string;
  author: string;
  /** Compiled folders: each file starts a new chapter on a new page. */
  chapters: boolean;
  /** Word only: 12 pt Times New Roman, double spaced, 1-inch margins. */
  manuscriptFormat: boolean;
  /**
   * Download web images into the file. Off unless the writer asks, as in the
   * editor: exporting shouldn't contact other sites on its own.
   */
  remoteImages?: boolean;
};
export type Chapter = {
  doc: WritingDoc;
  tokens: Token[];
  /** A heading added from the file name; null when the file has its own. */
  heading: string | null;
  /** Unique id of the chapter start, usable in HTML, EPUB and Word. */
  anchor: string;
};
export type Manuscript = {
  title: string;
  author: string;
  /** More than one file compiled together. */
  compiled: boolean;
  chapters: Chapter[];
  options: ExportOptions;
  words: number;
  language: string;
};
export type LinkTarget =
  | { kind: "external"; href: string }
  | { kind: "chapter"; index: number }
  | { kind: "text" };

export const FORMATS: Record<
  ExportFormat,
  { label: string; extension: string; mime: string }
> = {
  docx: {
    label: "Word",
    extension: "docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  pdf: { label: "PDF", extension: "pdf", mime: "application/pdf" },
  epub: { label: "EPUB", extension: "epub", mime: "application/epub+zip" },
  html: { label: "HTML", extension: "html", mime: "text/html" },
  md: { label: "Markdown", extension: "md", mime: "text/markdown" },
};

// [[Target]] and [[Target|Label]] are a token of their own, so no format
// ever prints the brackets.
const wikilink: TokenizerExtension = {
  name: "wikilink",
  level: "inline",
  start: (src) => src.indexOf("[["),
  tokenizer(src) {
    const match = /^\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/.exec(src);
    if (!match) return undefined;
    return {
      type: "wikilink",
      raw: match[0],
      target: match[1].trim(),
      label: match[2]?.trim() || "",
    };
  },
};
const parser = new Marked({ gfm: true, extensions: [wikilink] } as never);
export function lex(markdown: string): Token[] {
  return parser.lexer(markdown.replace(/^﻿/, "").replace(/\r\n?/g, "\n"));
}

/** The workspace's folders and the writer's own order of the tree. */
export type TreeLayout = Pick<Workspace, "folders" | "order">;

/** The files to export, in the order the file tree shows them. */
export function scopeDocs(
  docs: WritingDoc[],
  layout: TreeLayout,
  scope: ExportScope,
): WritingDoc[] {
  if (scope.kind === "doc") return docs.filter((d) => d.id === scope.id);
  const { folder } = scope;
  return treeDocs({ ...layout, docs }).filter(
    (d) => !folder || d.folder === folder || d.folder.startsWith(`${folder}/`),
  );
}

/**
 * A file's own name, or for a folder the top-level folder it sits in: the
 * book is "The Lighthouse Keeper", not its "Chapters" folder.
 */
export function defaultTitle(docs: WritingDoc[], scope: ExportScope) {
  if (scope.kind === "doc")
    return docs.find((d) => d.id === scope.id)?.title || "Untitled";
  return scope.folder.split("/")[0] || "Manuscript";
}

function startsWithHeading(tokens: Token[]) {
  return tokens.find((t) => t.type !== "space")?.type === "heading";
}

export function buildManuscript(
  docs: WritingDoc[],
  layout: TreeLayout,
  scope: ExportScope,
  options: ExportOptions,
  language = "en",
): Manuscript {
  const included = scopeDocs(docs, layout, scope);
  const compiled = scope.kind === "folder";
  const chapters = included.map((doc, i) => {
    const tokens = lex(doc.markdown);
    return {
      doc,
      tokens,
      heading:
        compiled && options.chapters && !startsWithHeading(tokens)
          ? doc.title
          : null,
      anchor: `chapter_${i + 1}`,
    };
  });
  return {
    title: options.title.trim() || defaultTitle(docs, scope),
    author: options.author.trim(),
    compiled,
    chapters,
    options,
    words: included.reduce((sum, d) => sum + countWords(d.markdown), 0),
    language,
  };
}

/**
 * Links to the web stay links. A link to a file that is part of this export
 * points at its chapter; any other file link becomes plain text, since a
 * relative path means nothing inside a Word file or an e-book.
 */
export function resolveLink(
  manuscript: Manuscript,
  href: string,
  from: WritingDoc,
  allDocs: WritingDoc[],
): LinkTarget {
  const value = href.trim();
  if (/^(https?:|mailto:)/i.test(value))
    return { kind: "external", href: value };
  if (/^[a-z][a-z\d+.-]*:/i.test(value) || value.startsWith("#"))
    return { kind: "text" };
  const target = resolveDocumentLink(value, from, allDocs);
  const index = target
    ? manuscript.chapters.findIndex((c) => c.doc.id === target.id)
    : -1;
  return index >= 0 ? { kind: "chapter", index } : { kind: "text" };
}

/** The words a wikilink shows: its label, or the file's name. */
export function wikilinkText(
  token: { target: string; label: string },
  target: WritingDoc | null,
) {
  if (token.label) return token.label;
  if (target) return target.title;
  return (
    token.target.split("#")[0].split("/").at(-1)?.replace(/\.md$/i, "") ||
    token.target
  );
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  shy: "­",
};
/** Markdown keeps HTML entities as typed; every format wants the character. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code =
        name[1].toLowerCase() === "x"
          ? parseInt(name.slice(2), 16)
          : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** Plain words of inline tokens, for tables of contents and metadata. */
export function plainText(tokens: Token[] | undefined): string {
  return (tokens ?? [])
    .map((t: any) => {
      if (t.type === "wikilink") return wikilinkText(t, null);
      if (t.type === "image") return t.text || "";
      if (t.tokens) return plainText(t.tokens);
      if (t.type === "br") return " ";
      return decodeEntities(t.text ?? "");
    })
    .join("");
}

/**
 * Whether the export opens with the title. A single file that already starts
 * with a heading of that name doesn't repeat it.
 */
export function showsTitle(m: Manuscript): boolean {
  if (m.compiled) return true;
  const first = m.chapters[0]?.tokens.find((t) => t.type !== "space") as any;
  return !(
    first?.type === "heading" && plainText(first.tokens).trim() === m.title
  );
}

export function chapterTitle(chapter: Chapter): string {
  if (chapter.heading) return chapter.heading;
  const first = chapter.tokens.find((t) => t.type === "heading") as any;
  return (first && plainText(first.tokens).trim()) || chapter.doc.title;
}

/** Every image address in the manuscript, for loading them once. */
export function imageSources(manuscript: Manuscript): string[] {
  const found = new Set<string>();
  const walk = (tokens: any[] | undefined) => {
    for (const t of tokens ?? []) {
      if (t.type === "image") found.add(t.href);
      walk(t.tokens);
      walk(t.items);
      if (t.type === "table") {
        t.header.forEach((cell: any) => walk(cell.tokens));
        t.rows.forEach((row: any[]) => row.forEach((c) => walk(c.tokens)));
      }
    }
  };
  manuscript.chapters.forEach((c) => walk(c.tokens));
  return [...found];
}

export type ImageKind = "embedded" | "web" | "unsupported";
/**
 * Pictures pasted into a document (PNG, JPEG or GIF data) always come along;
 * web images only when the writer asks. A picture stored as a file next to
 * the document can't be read by Faden, so its description stands in.
 */
export function imageKind(src: string): ImageKind {
  if (/^data:image\/(png|jpe?g|gif)[;,]/i.test(src)) return "embedded";
  if (/^https?:\/\//i.test(src)) return "web";
  return "unsupported";
}
export function imageCounts(manuscript: Manuscript) {
  const counts: Record<ImageKind, number> = {
    embedded: 0,
    web: 0,
    unsupported: 0,
  };
  for (const src of imageSources(manuscript)) counts[imageKind(src)]++;
  return counts;
}

/** A file name without characters that file systems refuse. */
/**
 * A file name from the title. A file's own name is already valid and stays
 * exactly as it is; a typed title loses only what file systems refuse.
 */
export function exportFileName(title: string, format: ExportFormat) {
  const base = title
    .replace(/(?:\s*[\\/<>:"|?*\u0000-\u001f])+\s*/g, " ")
    .trim();
  return `${/^\.*$/.test(base) ? "Untitled" : base}.${FORMATS[format].extension}`;
}

/** Markdown export: one file as it is, or a folder joined into one file. */
export function compileMarkdown(manuscript: Manuscript): string {
  if (!manuscript.compiled) return manuscript.chapters[0]?.doc.markdown ?? "";
  const parts = manuscript.chapters.map((c) => {
    const text = c.doc.markdown.replace(/\r\n?/g, "\n").trim();
    return c.heading ? `# ${c.heading}\n\n${text}` : text;
  });
  const head = `# ${manuscript.title}${manuscript.author ? `\n\n${manuscript.author}` : ""}`;
  const body = parts.join(
    manuscript.options.chapters ? "\n\n" : "\n\n* * *\n\n",
  );
  return `${head}\n\n${body}\n`;
}
