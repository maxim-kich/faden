// A Scroll: a folder opened as one page, every file below it in the order
// of the file panel, each starting with its name. One editor holds it all;
// each file is still saved on its own. These are the rules for building that
// page from the files and taking it apart again, with no editor in sight:
// the editor's own part is src/ui/scrollNodes.ts.
import { allFolders, treeChildren } from "../treeOrder";
import type { Workspace } from "../types";

/** The editor's document as plain data (Tiptap's JSONContent). */
export type ScrollJson = {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: ScrollJson[];
  [key: string]: unknown;
};

/** The node names the editor gives a Scroll's own lines. */
export const SCROLL_FILE = "scrollFile";
export const SCROLL_TITLE = "scrollTitle";
export const SCROLL_FOLDER = "scrollFolder";

/** One line of a Scroll's outline: a nested folder's name, or a file. */
export type ScrollLine =
  | { kind: "folder"; key: string; path: string; name: string; depth: number }
  | { kind: "file"; key: string; id: string; title: string; depth: number };

type OutlineSource = Pick<Workspace, "docs" | "folders" | "order">;

/** A line's key: a folder by "/" and its path, a file by its id. */
export const fileKey = (id: string) => id;
export const folderLineKey = (path: string) => `/${path}`;

/**
 * Every folder and file below `folder`, depth first, in the order the file
 * panel shows them: the order `treeDocs` gives an export of the folder.
 */
export function scrollOutline(w: OutlineSource, folder: string): ScrollLine[] {
  const folders = allFolders(w);
  const lines: ScrollLine[] = [];
  const walk = (parent: string, depth: number) => {
    for (const child of treeChildren(w, parent, folders))
      if (child.kind === "doc")
        lines.push({
          kind: "file",
          key: fileKey(child.doc.id),
          id: child.doc.id,
          title: child.doc.title,
          depth,
        });
      else {
        lines.push({
          kind: "folder",
          key: folderLineKey(child.path),
          path: child.path,
          name: child.name,
          depth,
        });
        walk(child.path, depth + 1);
      }
  };
  walk(folder, 0);
  return lines;
}

/** Whether the outline holds any file at all. */
export const hasFiles = (outline: ScrollLine[]) =>
  outline.some((l) => l.kind === "file");

/** A file's text as the editor holds it: a doc whose blocks are never none. */
function blocksOf(doc: ScrollJson | undefined): ScrollJson[] {
  const content = doc?.content?.length ? doc.content : null;
  return content ?? [{ type: "paragraph" }];
}

/** A Scroll line as the editor holds it. */
export function lineJson(line: ScrollLine, doc?: ScrollJson): ScrollJson {
  if (line.kind === "folder")
    return {
      type: SCROLL_FOLDER,
      attrs: { path: line.path, name: line.name, depth: line.depth },
    };
  return {
    type: SCROLL_FILE,
    attrs: { docId: line.id, depth: line.depth },
    content: [
      { type: SCROLL_TITLE, attrs: { title: line.title } },
      ...blocksOf(doc),
    ],
  };
}

/**
 * The Scroll's document: each file's own editor content (a doc, as stored in
 * `content` or read from its Markdown) after its title line.
 */
export function buildScroll(
  outline: ScrollLine[],
  contentOf: (id: string) => ScrollJson | undefined,
): ScrollJson {
  return {
    type: "doc",
    content: outline.map((line) =>
      lineJson(line, line.kind === "file" ? contentOf(line.id) : undefined),
    ),
  };
}

/** One top-level line of the editor's document, as far as splitting needs. */
export type EditorLine = {
  type: string;
  docId?: unknown;
  path?: unknown;
  /** The type of the first node inside it. */
  first?: string;
};

/**
 * Whether the editor's lines can be matched to the files of the Scroll with
 * certainty: every file line names a file of the outline, no file comes
 * twice, and each starts with its title. Null when they can, or what is
 * wrong. Saving stops on anything else: one file's text is never written
 * into another.
 */
export function checkLines(
  lines: EditorLine[],
  outline: ScrollLine[],
): string | null {
  const expected = new Set(
    outline.filter((l) => l.kind === "file").map((l) => l.id),
  );
  const seen = new Set<string>();
  for (const line of lines) {
    if (line.type === SCROLL_FOLDER) continue;
    if (line.type !== SCROLL_FILE) return "text outside any file";
    const id = line.docId;
    if (typeof id !== "string" || !expected.has(id))
      return "text of a file that isn't in this Scroll";
    if (seen.has(id)) return "a file that appears twice";
    if (line.first !== SCROLL_TITLE) return "a file without its name";
    seen.add(id);
  }
  return null;
}

/**
 * A file's own document, from its line in the Scroll (the editor's JSON of
 * one `scrollFile`): everything after the title. Null when the line isn't a
 * file with its title first.
 */
export function fileDoc(line: ScrollJson): ScrollJson | null {
  if (line.type !== SCROLL_FILE) return null;
  const [title, ...blocks] = line.content ?? [];
  if (title?.type !== SCROLL_TITLE || !blocks.length) return null;
  return { type: "doc", content: blocks };
}

/**
 * How to bring the lines the editor shows (`current`, by key) to the ones
 * the panel shows now (`wanted`) while moving as little as possible: what
 * to take out (gone, or moving), and then what to put in, each after the
 * line named (null: first). Lines that stay keep their place, so their
 * unsaved text and undo history are untouched; a line taken out and put
 * back loses its undo history. The lines that stay are the run of
 * `current` still in the same order in `wanted` that keeps the most lines,
 * a line in `edited` counting for more than all the others together.
 */
export function planLines(
  current: string[],
  wanted: string[],
  edited: ReadonlySet<string> = new Set(),
): { remove: string[]; insert: { key: string; after: string | null }[] } {
  const wantedAt = new Map(wanted.map((key, i) => [key, i]));
  const places = current.map((key) => wantedAt.get(key) ?? -1);
  const weight = (i: number) => (edited.has(current[i]) ? current.length : 1);
  // best[i]: the most a run ending at line i can keep; before[i]: the line
  // ahead of i in that run.
  const best: number[] = [];
  const before: number[] = [];
  let last = -1;
  places.forEach((place, i) => {
    best[i] = place < 0 ? 0 : weight(i);
    before[i] = -1;
    if (place < 0) return;
    for (let j = 0; j < i; j++)
      if (
        places[j] >= 0 &&
        places[j] < place &&
        best[j] + weight(i) > best[i]
      ) {
        best[i] = best[j] + weight(i);
        before[i] = j;
      }
    if (last < 0 || best[i] > best[last]) last = i;
  });
  const kept = new Set<string>();
  for (let i = last; i >= 0; i = before[i]) kept.add(current[i]);
  const remove = current.filter((key) => !kept.has(key));
  const insert = wanted
    .map((key, i) => ({ key, after: i ? wanted[i - 1] : null }))
    .filter(({ key }) => !kept.has(key));
  return { remove, insert };
}
