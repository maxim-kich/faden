import type { WritingDoc } from "./types";

export type SearchTextPart = { text: string; match: boolean };
export type DocumentSearchResult = {
  doc: WritingDoc;
  snippet: string;
  term: string;
};

export function searchTerms(query: string): string[] {
  return [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))];
}

/** Literal matches keep user text, punctuation, and markup safe to render. */
export function highlightSearchText(
  text: string,
  terms: readonly string[],
): SearchTextPart[] {
  const needles = [...new Set(terms.map((term) => term.toLowerCase()))]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  const lower = text.toLowerCase();
  const parts: SearchTextPart[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let start = -1;
    let length = 0;
    for (const term of needles) {
      const found = lower.indexOf(term, cursor);
      if (found !== -1 && (start === -1 || found < start)) {
        start = found;
        length = term.length;
      }
    }
    if (start === -1) {
      parts.push({ text: text.slice(cursor), match: false });
      break;
    }
    if (start > cursor)
      parts.push({ text: text.slice(cursor, start), match: false });
    parts.push({ text: text.slice(start, start + length), match: true });
    cursor = start + length;
  }
  return parts;
}

/** Presentation text only; the stored Markdown is never rewritten. */
export function searchParagraphs(markdown: string): string[] {
  return markdown
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((paragraph) =>
      paragraph
        .split("\n")
        .filter((line) => !/^\s*(?:`{3,}|~{3,})/.test(line))
        .filter((line) => !/^\s*(?:[-*_]\s*){3,}$/.test(line))
        .map((line) =>
          line
            .replace(/^\s{0,3}(?:>\s*)+/, "")
            .replace(/^\s{0,3}#{1,6}\s+/, "")
            .replace(/^\s*(?:[-+*]|\d+[.)])\s+/, "")
            .replace(/^\[[ xX]\]\s+/, "")
            .trim(),
        )
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean);
}

export function buildSearchSnippet(
  markdown: string,
  terms: readonly string[],
  maxLength = 180,
): string {
  const paragraphs = searchParagraphs(markdown);
  let paragraph = paragraphs[0] ?? "";
  let bestScore = 0;
  for (const candidate of paragraphs) {
    const lower = candidate.toLowerCase();
    const score = terms.filter((term) =>
      lower.includes(term.toLowerCase()),
    ).length;
    if (score > bestScore) {
      paragraph = candidate;
      bestScore = score;
    }
  }
  const limit = Math.max(20, Math.floor(maxLength));
  if (paragraph.length <= limit) return paragraph;

  const lower = paragraph.toLowerCase();
  const positions = terms
    .filter(Boolean)
    .map((term) => lower.indexOf(term.toLowerCase()))
    .filter((position) => position >= 0);
  const firstMatch = positions.length ? Math.min(...positions) : 0;
  let start = Math.max(0, firstMatch - Math.floor(limit / 3));
  // Move forward to a complete word, while retaining the matched term.
  while (start > 0 && start < firstMatch && !/\s/.test(paragraph[start - 1]))
    start++;
  let end = Math.min(paragraph.length, start + limit);
  if (end < paragraph.length) {
    const lastSpace = paragraph.lastIndexOf(" ", end);
    if (lastSpace > start && lastSpace > firstMatch) end = lastSpace;
  }
  const excerpt = paragraph.slice(start, end).trim();
  return `${start > 0 ? "…" : ""}${excerpt}${end < paragraph.length ? "…" : ""}`;
}

export function searchDocuments(
  docs: WritingDoc[],
  query: string,
): DocumentSearchResult[] {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  return docs.flatMap((doc) => {
    const body = searchParagraphs(doc.markdown).join("\n\n");
    const searchable = `${doc.title}\n${body}`.toLowerCase();
    if (!terms.every((term) => searchable.includes(term))) return [];
    // A body match lets the editor navigate to useful content for title hits too.
    const term =
      terms.find((candidate) => body.toLowerCase().includes(candidate)) ??
      terms[0];
    return [{ doc, snippet: buildSearchSnippet(doc.markdown, terms), term }];
  });
}
