// Finding and naming versions: used by the app as well as the history
// panel, which loads on demand.
import { download } from "./platform/download";
import { fileStamp, ORIGINAL_ID, versionDate } from "./history";
import type { WritingDoc } from "./types";

/** A stored version, or the text the file had when Faden first opened it. */
export type Version = {
  id: string;
  markdown: string;
  at?: string;
  name?: string;
  description?: string;
  original?: boolean;
};
export function findVersion(
  doc: WritingDoc,
  id: string | null,
): Version | undefined {
  if (!id) return undefined;
  const stored = doc.revisions?.find((r) => r.id === id);
  if (stored) return stored;
  return id === ORIGINAL_ID && doc.originalMarkdown
    ? { id, markdown: doc.originalMarkdown, original: true }
    : undefined;
}
export function versionTitle(v: Version) {
  return v.original ? "Original" : v.name || versionDate(v.at!);
}
/** A file name for downloading or duplicating a version. */
export function versionFileTitle(title: string, v: Version) {
  const clip = (text: string, length: number) =>
    text.length <= length
      ? text
      : `${text.slice(0, length).replace(/\s+\S*$/, "") || text.slice(0, length)}…`;
  const suffix = v.original ? "original" : v.name || fileStamp(v.at!);
  return `${clip(title, 80)} (${clip(suffix, 50)})`.replace(
    /[\\/<>:"|?*\u0000-\u001f]/g,
    "-",
  );
}
export function downloadVersion(doc: WritingDoc, v: Version) {
  download(`${versionFileTitle(doc.title, v)}.md`, v.markdown);
}
