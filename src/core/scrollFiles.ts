// Moving between the files of a Scroll (src/core/scroll.ts): which file a
// position is in, and which comes before or after it. Small and apart from
// the rest of the Scroll's rules, since the app's rail and file panel read
// it before any Scroll has loaded.

/** The node names the editor gives a Scroll's own lines. */
export const SCROLL_FILE = "scrollFile";
export const SCROLL_TITLE = "scrollTitle";

/** A file's name line: its path inside the Scroll, the folders it sits in
 *  below the Scroll's own ("" for none) before its name. */
export const scrollLabel = (title: string, folder: string) =>
  folder ? `${folder}/${title}` : title;

/** How a name line shows the folders before the name: spaced around each
 *  slash, "Chapters / Part one / ". Only for the screen; `scrollLabel` stays
 *  the path. */
export const scrollPathShown = (folder: string) =>
  `${folder.split("/").join(" / ")} / `;

/** Where a file of the Scroll starts in the editor: its id, and the
 *  position of its line. */
export type FileStart = { id: string; at: number };

/** The file a position is in, by index in `starts` (in order): the last
 *  that starts at or before it. -1 before the first file. */
export function fileIndexAt(starts: FileStart[], pos: number): number {
  let found = -1;
  starts.forEach((start, i) => {
    if (start.at <= pos) found = i;
  });
  return found;
}

/** The file before (-1) or after (1) the one a position is in; null at
 *  either end. */
export function stepFile(
  starts: FileStart[],
  pos: number,
  step: -1 | 1,
): FileStart | null {
  return starts[fileIndexAt(starts, pos) + step] ?? null;
}

/** The folders a file sits in below the Scroll's own ("" for none), as its
 *  name line shows them; null when the file isn't in the Scroll. */
export function folderInScroll(scroll: string, folder: string): string | null {
  if (folder === scroll) return "";
  return folder.startsWith(`${scroll}/`)
    ? folder.slice(scroll.length + 1)
    : null;
}

/** In a Scroll, which file of its editor proofreading reads: the one the
 *  caret (and so the selection) is in. */
const proofreadFiles = new WeakMap<object, string>();
/** Proofreading in this Scroll's editor reads `docId`'s text alone. */
export const proofreadInScroll = (editor: object, docId: string) =>
  void proofreadFiles.set(editor, docId);
/** The Scroll file proofreading reads in `editor`; none in a file's own
 *  editor, which it reads whole. */
export const scrollFileOf = (editor: object) => proofreadFiles.get(editor);
