import { marked } from "marked";
import { diffArrays } from "diff";
import type { Block } from "./types";
import { uid as newId } from "./id";

const key = (block: Block) =>
  `${block.type}\u0000${block.level ?? ""}\u0000${block.text}`;
const sameKind = (a: Block, b: Block) => a.type === b.type;

/** Lex Markdown, but always take the actual block contents from the original string. */
export function parseSourceBlocks(
  markdown: string,
  previous: Block[] = [],
): Block[] {
  // Marked normalizes CRLF and lone CR before lexing. Map every normalized
  // boundary back to its exact UTF-16 source boundary, including mixed endings.
  const offsets = [0];
  let normalized = "";
  for (let i = 0; i < markdown.length; i++) {
    if (markdown[i] === "\r") {
      normalized += "\n";
      if (markdown[i + 1] === "\n") i++;
    } else normalized += markdown[i];
    offsets.push(i + 1);
  }
  const blocks: Block[] = [];
  const append = (from: number, to: number, type: string, level?: number) => {
    if (to <= from) return;
    const pos = offsets[from],
      end = offsets[to];
    const text = markdown.slice(pos, end);
    if (/^\s*$/.test(text) && blocks.length) {
      const last = blocks[blocks.length - 1];
      last.text += text;
      last.size += text.length;
    } else
      blocks.push({
        id: "",
        text,
        pos,
        size: text.length,
        type,
        ...(level === undefined ? {} : { level }),
      });
  };
  let cursor = 0;
  // Unknown constructs, definitions and HTML are retained as source blocks;
  // neither rendering nor a Markdown round trip is involved.
  try {
    for (const token of marked.lexer(normalized, { gfm: true })) {
      const start = normalized.indexOf(token.raw, cursor);
      if (start < 0 || !token.raw.length) continue;
      append(cursor, start, "source");
      const type =
        token.type === "code"
          ? "codeBlock"
          : token.type === "list"
            ? "ordered" in token && token.ordered
              ? "orderedList"
              : "bulletList"
            : token.type === "space"
              ? "source"
              : token.type;
      append(
        start,
        start + token.raw.length,
        type,
        token.type === "heading" && "depth" in token
          ? Number(token.depth)
          : undefined,
      );
      cursor = start + token.raw.length;
    }
  } catch {
    // A lexer failure must never make the document inaccessible or omit bytes.
  }
  append(cursor, normalized.length, "source");
  if (!blocks.length) return [];

  const richAnchors = previous.some((b) => b.size !== b.text.length);
  const sourcePrevious = richAnchors ? [] : previous;
  const used = new Set<string>();
  const assign = (block: Block, old: Block) => {
    if (block.id || !old.id || used.has(old.id)) return;
    block.id = old.id;
    used.add(old.id);
  };
  const changes = diffArrays(sourcePrevious, blocks, {
    comparator: (a, b) => key(a) === key(b),
  });
  let oldIndex = 0,
    newIndex = 0;
  const changedRuns: { old: Block[]; next: Block[] }[] = [];
  let run: { old: Block[]; next: Block[] } | undefined;
  for (const change of changes) {
    const count = change.value.length;
    if (change.removed) {
      run ??= { old: [], next: [] };
      run.old.push(...sourcePrevious.slice(oldIndex, oldIndex + count));
      oldIndex += count;
    } else if (change.added) {
      run ??= { old: [], next: [] };
      run.next.push(...blocks.slice(newIndex, newIndex + count));
      newIndex += count;
    } else {
      if (run) changedRuns.push(run);
      run = undefined;
      for (let i = 0; i < count; i++)
        assign(blocks[newIndex + i], sourcePrevious[oldIndex + i]);
      oldIndex += count;
      newIndex += count;
    }
  }
  if (run) changedRuns.push(run);
  // Match moved blocks before assigning changed blocks. Each old identity can
  // be consumed once, even for documents with repeated identical paragraphs.
  const exact = new Map<string, Block[]>();
  for (const old of sourcePrevious) {
    if (used.has(old.id)) continue;
    const matches = exact.get(key(old)) ?? [];
    matches.push(old);
    exact.set(key(old), matches);
  }
  for (const block of blocks) {
    if (block.id) continue;
    const matches = exact.get(key(block));
    const old = matches?.shift();
    if (old) assign(block, old);
  }
  for (const { old, next } of changedRuns) {
    const available = old.filter((b) => !used.has(b.id));
    const pending = next.filter((b) => !b.id);
    if (
      available.length === pending.length &&
      available.every((b, i) => sameKind(b, pending[i]))
    ) {
      pending.forEach((b, i) => assign(b, available[i]));
    } else if (
      available.length === 1 &&
      pending.length === 1 &&
      [available[0], pending[0]].every(
        (b) => b.type === "paragraph" || b.type === "heading",
      )
    ) {
      // A single paragraph/heading conversion changes syntax without changing
      // the block's identity, so attached comments stay attached.
      assign(pending[0], available[0]);
    } else {
      // In a split/merge retain an identity only when a unique block has an
      // identifiable prefix; other fragments receive fresh identities.
      for (const block of pending) {
        const candidates = available.filter(
          (b) =>
            !used.has(b.id) &&
            sameKind(b, block) &&
            (b.text.trimEnd().startsWith(block.text.trimEnd()) ||
              block.text.trimEnd().startsWith(b.text.trimEnd())),
        );
        if (candidates.length === 1 && block.text.trim())
          assign(block, candidates[0]);
      }
    }
  }
  // Initial rich-editor anchors contain plain text. Adopt their ordering only
  // for a straightforward all-paragraph/heading document of the same shape.
  const simple = (b: Block) => b.type === "paragraph" || b.type === "heading";
  const content = blocks.filter((b) => b.text.trim());
  if (
    richAnchors &&
    previous.length &&
    previous.every(simple) &&
    content.length === previous.length &&
    content.every(
      (b, i) =>
        simple(b) &&
        b.type === previous[i].type &&
        (b.type !== "heading" || b.level === previous[i].level),
    )
  ) {
    content.forEach((b, i) => assign(b, previous[i]));
  }
  for (const block of blocks) if (!block.id) block.id = newId();
  return blocks;
}
