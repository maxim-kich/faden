import { diffChars } from "diff";
import { recordRevision } from "./history";
import { marked } from "marked";
import type { WritingDoc } from "./types";

export function documentPath(
  doc: Pick<WritingDoc, "title" | "folder">,
): string {
  return [doc.folder, /\.md$/i.test(doc.title) ? doc.title : `${doc.title}.md`]
    .filter(Boolean)
    .join("/");
}
/** Whether an address opens outside the app: a web or email address. */
export function isExternalLink(href: string): boolean {
  return /^https?:|^mailto:/i.test(href);
}
/** Whether a link may use this address: no scheme, or https, http or mailto. */
export function allowedLinkScheme(value: string): boolean {
  return !(
    /^[a-z][a-z0-9+.-]*:/i.test(value) && !/^(https?:|mailto:)/i.test(value)
  );
}
/** The web address in what was typed, also without its "https://", as in
 *  "example.com/page"; an email link stays as it is. Null for anything else. */
export function webAddress(value: string): string | null {
  const text = value.trim();
  if (/^(https?:\/\/|mailto:)[^\s/]\S*$/i.test(text)) return text;
  return /^[^\s/.@:]+(\.[^\s/.@:]+)*\.[a-z]{2,}([/?#]\S*)?$/i.test(text) &&
    !/\.md$/i.test(text)
    ? `https://${text}`
    : null;
}
function cleanPath(value: string): string | null {
  const parts: string[] = [];
  for (const part of value.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/");
}
export function resolveDocumentLink(
  href: string,
  source: WritingDoc,
  docs: WritingDoc[],
): WritingDoc | null {
  let link = href
    .trim()
    .replace(/^\[\[|\]\]$/g, "")
    .split("|")[0];
  if (/^[a-z][a-z\d+.-]*:/i.test(link) || link.startsWith("//")) return null;
  if (link.startsWith("#")) return source;
  link = link.split(/[?#]/)[0];
  try {
    link = decodeURIComponent(link);
  } catch {
    return null;
  }
  if (!link) return null;
  const path = cleanPath(
    link.startsWith("/")
      ? link
      : `${source.folder ? source.folder + "/" : ""}${link}`,
  );
  if (path === null) return null;
  const names = [path, /\.md$/i.test(path) ? path : `${path}.md`];
  const exact = docs.filter((d) => names.includes(documentPath(d)));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const folded = docs.filter((d) =>
    names.some((n) => n.toLowerCase() === documentPath(d).toLowerCase()),
  );
  return folded.length === 1 ? folded[0] : null;
}
export function relativeDocumentLink(from: WritingDoc, to: WritingDoc): string {
  const base = from.folder.split("/").filter(Boolean),
    target = documentPath(to).split("/");
  while (base.length && target.length && base[0] === target[0]) {
    base.shift();
    target.shift();
  }
  return [...base.map(() => ".."), ...target.map(encodeURIComponent)].join("/");
}
function rewriteInline(
  raw: string,
  transform: (href: string) => string,
): string {
  const tokens = marked.Lexer.lexInline(raw);
  const rewrite = (token: any): string => {
    if (token.type === "link") {
      const open = token.raw.indexOf("](");
      if (open < 0) return token.raw;
      const index = token.raw.indexOf(token.href, open + 2);
      if (index < 0) return token.raw;
      const href = transform(token.href);
      return (
        token.raw.slice(0, index) +
        href +
        token.raw.slice(index + token.href.length)
      );
    }
    if (!token.tokens || token.type === "codespan" || token.type === "image")
      return token.raw;
    let cursor = 0,
      result = "";
    for (const child of token.tokens) {
      const at = token.raw.indexOf(child.raw, cursor);
      if (at < 0) return token.raw;
      result += token.raw.slice(cursor, at) + rewrite(child);
      cursor = at + child.raw.length;
    }
    return result + token.raw.slice(cursor);
  };
  return tokens.map(rewrite).join("");
}
// Container text omits list/quote prefixes. Map only unchanged, contiguous
// source spans back to raw Markdown; never reserialize code or container layout.
function mapContainer(raw: string, body: string, rewritten: string): string {
  if (body === rewritten) return raw;
  const positions: number[] = [];
  let bodyAt = 0,
    rawAt = 0;
  for (const change of diffChars(body, raw)) {
    if (change.added) {
      rawAt += change.value.length;
      continue;
    }
    if (change.removed) {
      bodyAt += change.value.length;
      continue;
    }
    for (let i = 0; i < change.value.length; i++) positions[bodyAt++] = rawAt++;
  }
  positions[body.length] = raw.length;
  const edits: { from: number; to: number; text: string }[] = [];
  bodyAt = 0;
  for (const change of diffChars(body, rewritten)) {
    if (change.added) {
      const at = positions[bodyAt];
      if (at === undefined) return raw;
      edits.push({ from: at, to: at, text: change.value });
    } else if (change.removed) {
      const from = positions[bodyAt];
      if (
        from === undefined ||
        Array.from({ length: change.value.length }).some(
          (_, i) => positions[bodyAt + i] !== from + i,
        )
      )
        return raw;
      edits.push({ from, to: from + change.value.length, text: "" });
      bodyAt += change.value.length;
    } else bodyAt += change.value.length;
  }
  for (const edit of edits.sort((a, b) => b.from - a.from))
    raw = raw.slice(0, edit.from) + edit.text + raw.slice(edit.to);
  return raw;
}
function rewriteBlock(token: any, transform: (href: string) => string): string {
  if (token.type === "code" || token.type === "html") return token.raw;
  if (token.type === "def") {
    const at = token.raw.indexOf(token.href, token.raw.indexOf(":") + 1);
    return at < 0
      ? token.raw
      : token.raw.slice(0, at) +
          transform(token.href) +
          token.raw.slice(at + token.href.length);
  }
  if (token.type === "blockquote") {
    const body = token.tokens.map((t: any) => t.raw).join("");
    const rewritten = token.tokens
      .map((t: any) => rewriteBlock(t, transform))
      .join("");
    return mapContainer(token.raw, body, rewritten);
  }
  if (token.type === "list") {
    let cursor = 0,
      result = "";
    for (const item of token.items) {
      const at = token.raw.indexOf(item.raw, cursor);
      if (at < 0) return token.raw;
      const children = marked.lexer(item.text);
      const body = children.map((t) => t.raw).join("");
      result +=
        token.raw.slice(cursor, at) +
        mapContainer(
          item.raw,
          body,
          children.map((t) => rewriteBlock(t, transform)).join(""),
        );
      cursor = at + item.raw.length;
    }
    return result + token.raw.slice(cursor);
  }
  return rewriteInline(token.raw, transform);
}
/** Rename/move a file and maintain resolvable links, including its outgoing paths. */
export function rewriteDocumentLinks(
  docs: WritingDoc[],
  before: WritingDoc,
  after: WritingDoc,
): WritingDoc[] {
  const next = docs.map((d) => (d.id === before.id ? { ...d, ...after } : d));
  return next.map((doc) => {
    const original = docs.find((d) => d.id === doc.id)!;
    const transform = (href: string) => {
      if (href.startsWith("#")) return href;
      const target = resolveDocumentLink(href, original, docs);
      if (!target) return href;
      const updated = next.find((d) => d.id === target.id)!;
      if (
        documentPath(original) === documentPath(doc) &&
        documentPath(target) === documentPath(updated)
      )
        return href;
      const suffix = href.match(/[?#].*$/)?.[0] || "";
      return relativeDocumentLink(doc, updated) + suffix;
    };
    // Marked normalizes line endings for parsing. Map unchanged spans back to
    // the original source so a rename never normalizes a manuscript's bytes.
    const offsets: number[] = [];
    let normalized = "";
    for (let i = 0; i < doc.markdown.length; i++) {
      offsets.push(i);
      if (doc.markdown[i] === "\r") {
        normalized += "\n";
        if (doc.markdown[i + 1] === "\n") i++;
      } else normalized += doc.markdown[i];
    }
    offsets.push(doc.markdown.length);
    const rewritten = marked
      .lexer(normalized)
      .map((token) => rewriteBlock(token, transform))
      .join("");
    let position = 0;
    const markdown =
      rewritten === normalized
        ? doc.markdown
        : diffChars(normalized, rewritten)
            .map((change) => {
              if (change.added) return change.value;
              const start = position;
              position += change.value.length;
              return change.removed
                ? ""
                : doc.markdown.slice(offsets[start], offsets[position]);
            })
            .join("");
    return markdown === doc.markdown
      ? doc
      : {
          ...doc,
          markdown,
          content: undefined,
          sourceAnchors: undefined,
          updated: new Date().toISOString(),
          revisions: recordRevision(doc.revisions, {
            markdown: doc.markdown,
            at: doc.updated,
          }),
        };
  });
}
/** Where a link goes, after what stands before it: "](", "](<" or "[name]:" at
 *  the start of a line. */
const LINK_TARGET =
  /(\]\(<)([^<>\n]+)|(\]\(|^[ \t>]*\[[^\]\n]+\]:[ \t]*)((?:[^\s()<>]+|\([^\s()<>]*\))+)/m;
/** The path in a link that stays in the app, and what follows it. */
const LINK_PATH = /^(?![a-z][a-z\d+.-]*:|\/\/)([^?#]+)(.*)$/i;
/** Whether `after` is `before` with links that followed renamed or moved files,
 *  and nothing else was changed. It only compares, as both may be long: a
 *  link to a file that was changed by hand looks the same. */
export function onlyLinksFollowed(before: string, after: string): boolean {
  const [was, is] = [before, after].map((text) => text.split(LINK_TARGET));
  const followed = (from: string | undefined, to: string | undefined) => {
    const [a, b] = [from, to].map((x) => x?.match(LINK_PATH));
    return !!a && !!b && /\.md$/i.test(b[1]) && a[2] === b[2];
  };
  return (
    was.length === is.length &&
    // Of each five, the third and the fifth are targets.
    was.every(
      (part, i) =>
        part === is[i] ||
        (i % 5 > 0 && (i % 5) % 2 === 0 && followed(part, is[i])),
    )
  );
}
/** `text` with its links following as they did from `before` to `after`, which
 *  differ in nothing else (`onlyLinksFollowed`). */
export function followToo(before: string, after: string, text: string): string {
  const [was, is, parts] = [before, after, text].map((x) =>
    x.split(LINK_TARGET),
  );
  const isTarget = (part: string, i: number) =>
    !!part && (i % 5 === 2 || i % 5 === 4);
  const [from, to] = [was.filter(isTarget), is.filter(isTarget)];
  // One after the other: two may go to the same file, and only one follow.
  let next = 0;
  return parts
    .map((part, i) => {
      if (!isTarget(part, i)) return part;
      const after = from.indexOf(part, next);
      const n = after < 0 ? from.indexOf(part) : after;
      if (n < 0) return part;
      next = n + 1;
      return to[n];
    })
    .join("");
}
export function linkAtPosition(text: string, pos: number): string | null {
  const pattern =
    /\[[^\]\n]*\]\(<?([^\s)>]+)>?(?:\s+["'][^\n]*?["'])?\)|\[\[([^\]\n]+)\]\]/g;
  for (const match of text.matchAll(pattern))
    if (pos >= match.index! && pos <= match.index! + match[0].length)
      return match[1] || match[2].split("|")[0];
  return null;
}

/** Other documents whose Markdown links or wikilinks resolve to `target`. */
export function incomingLinks(
  target: WritingDoc,
  docs: WritingDoc[],
): WritingDoc[] {
  return docs.filter((doc) => {
    if (doc.id === target.id) return false;
    const hrefs: string[] = [];
    const walk = (tokens: any[]) => {
      for (const token of tokens) {
        if (token.type === "code" || token.type === "codespan") continue;
        if (token.type === "link") hrefs.push(token.href);
        if (token.type === "text" && !token.tokens)
          for (const match of String(token.raw).matchAll(/\[\[([^\]\n]+)\]\]/g))
            hrefs.push(match[0]);
        if (token.tokens) walk(token.tokens);
        if (token.items) walk(token.items);
      }
    };
    try {
      walk(marked.lexer(doc.markdown.replace(/\r\n?/g, "\n")));
    } catch {
      return false;
    }
    return hrefs.some(
      (href) => resolveDocumentLink(href, doc, docs)?.id === target.id,
    );
  });
}
