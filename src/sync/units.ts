// What sync carries between a writer's own devices, and what a device
// remembers of it. Plain rules, not connected to anything yet: no network,
// no storage, no clock; times and names are passed in.
import { onlyLinksFollowed } from "../core/followedLinks";
import { derivedId } from "../id";
import type { Comment, Revision, WritingDoc } from "../types";
import { validContent } from "../validContent";
import { FORMAT, namedComment } from "./format";

/** A file as it travels. Where it lies isn't part of it, nor is what stays
 *  on a device: its link to a file on disk, AI chats and suggestions. */
export type FileUnit = {
  format: number;
  id: string;
  title: string;
  markdown: string;
  /** The same text as the visual editor keeps it. It goes where the text
   *  goes, and is never compared on its own. */
  content?: WritingDoc["content"];
  originalMarkdown?: string;
  comments: Comment[];
  /** When the text was last edited, by the clock of the device it was. */
  updated: string;
  /** The name of the device the text was last edited on. */
  editedOn: string;
  /** The ids of the last times it was sent, by any device, oldest first. A
   *  device whose answer got lost sees from them that its text arrived, also
   *  after another device has gone on from it. */
  sends: string[];
  /** The version number of the last deletion this file was sent over, if any.
   *  Nothing from before it is in common with who missed that deletion: the
   *  text may have come back from a device that never had theirs. */
  back?: number;
};
/** How many of them a file carries. */
export const SENDS = 20;

/** What a device and the server last had in common of a file. "Changed here"
 *  means that it differs from this. */
export type CommonFile = {
  /** The server's version number. */
  rev: number;
  title: string;
  /** The whole text, as merging needs it. */
  markdown: string;
  /** When its words were written. */
  updated: string;
  editedOn: string;
  /** A fingerprint of the original text. */
  original?: string;
  comments: CommonComment[];
  sends: string[];
  back?: number;
};
/** A file as this device sent it. Only the last one sent keeps its text, and
 *  that may go too where there is no room: then merging has to do without. */
export type SentFile = Omit<CommonFile, "markdown"> & {
  /** A fingerprint of the text. */
  print: string;
  markdown?: string;
};
/** The same where the words may not be known any more: as nothing in common. */
export type Known = Omit<CommonFile, "title" | "markdown"> &
  Partial<Pick<CommonFile, "title" | "markdown">>;
export type CommonComment = {
  id: string;
  /** Fingerprints of what was written. */
  text: string;
  resolved: boolean;
  replies: { id: string; text: string }[];
};

/** A version of a file, named or automatic. */
export type VersionUnit = { format: number; file: string; revision: Revision };

/** A short stand-in for a text: equal for equal texts. */
export const fingerprint = (text: string) => derivedId("text", text);

/**
 * The id of a copy the rules make when both changed something: of `text`, as it
 * was in `of`. It belongs to this one clash, as the server's version number
 * `rev` is part of it: the file never meets that version again once it was
 * joined with it. Where another device can meet the same version and make the
 * same copy, `of` has what met it here as well. So the same copy made on a repeat finds itself, and a later
 * clash over the same words makes a copy of its own, whatever the writer did
 * with the earlier one: changed it, or deleted it, here or elsewhere.
 *
 * Whoever adds a copy leaves out one whose id is there already: it is this
 * copy, perhaps changed by the writer since.
 */
export const copyId = (of: string[], text: string, rev: number) =>
  derivedId("copy", String(rev), text, ...of);

/** Which side changed a part of a file that both have: neither or both alike
 *  ("same"), one, or both differently. Without anything in common, two that
 *  differ count as changed on both. */
export function changedOn<T extends string | boolean>(
  common: T | undefined,
  here: T,
  there: T,
): "same" | "here" | "there" | "both" {
  if (here === there) return "same";
  if (common === here) return "there";
  if (common === there) return "here";
  return "both";
}

export const commonComment = (c: Comment): CommonComment => ({
  id: c.id,
  text: fingerprint(c.text),
  resolved: c.resolved,
  replies: c.replies.map((r, i) => ({
    id: replyId(c, i),
    text: fingerprint(r.text),
  })),
});
/** A reply's id. Every reply has one once its file was opened; the fallback
 *  is the one it is given then (`migrateComment`). */
export const replyId = (c: Pick<Comment, "id" | "replies">, i: number) =>
  c.replies[i].id ?? `${c.id}-reply-${i}`;

/** Whether something with the last sends `sends` never saw the last one in
 *  `common`, though the server had taken it. The list may only have gone on
 *  for so long that it isn't in it any more: then none before it is either. */
export const lacksLast = ({ sends: had }: Known, sends: string[]) =>
  had.length > 0 &&
  !sends.includes(had.at(-1)!) &&
  (sends.length < SENDS || had.some((id) => sends.includes(id)));

/** What is in common once the server has `file` as version `rev`. */
export const commonFile = (file: FileUnit, rev: number): CommonFile => ({
  rev,
  title: file.title,
  markdown: file.markdown,
  updated: file.updated,
  editedOn: file.editedOn,
  ...(file.originalMarkdown !== undefined
    ? { original: fingerprint(file.originalMarkdown) }
    : {}),
  comments: file.comments.map(commonComment),
  sends: file.sends,
  ...(file.back ? { back: file.back } : {}),
});

export const sentFile = (file: FileUnit, rev: number): SentFile => ({
  ...commonFile(file, rev),
  print: fingerprint(file.markdown),
});
/** Its text, if it is known: from the notes, or as one of `files` has it. */
export const withText = (
  sent: SentFile,
  files: readonly { markdown: string }[],
): Known => ({
  ...sent,
  markdown:
    sent.markdown ??
    files.find((f) => fingerprint(f.markdown) === sent.print)?.markdown,
});

/** Whether a file says what is in common: nothing was changed since. */
export const unchanged = (file: FileUnit, common: Known) => {
  const said = (c: Known) =>
    JSON.stringify([
      c.title,
      c.markdown,
      c.original,
      [...c.comments].sort((a, b) => (a.id < b.id ? -1 : 1)),
    ]);
  return said(commonFile(file, common.rev)) === said(common);
};

/** Whether only the links of a text followed a renamed file: nothing was
 *  written. */
export const onlyLinks = (before: string | undefined, after: string) =>
  before !== undefined && onlyLinksFollowed(before, after);

/** Whether nothing was written since: unchanged, but for links that followed a
 *  renamed file. */
export const unwritten = (file: FileUnit, common: Known) =>
  unchanged(file, common) ||
  (unchanged({ ...file, markdown: common.markdown ?? file.markdown }, common) &&
    onlyLinks(common.markdown, file.markdown));

/** When the words of a text were last written. Where the app lets links follow
 *  a renamed file it dates the text anew. The one from before is in common, or
 *  kept as a version. */
export function writtenAt(
  { markdown, updated, revisions = [] }: WritingDoc,
  common: Known | null,
) {
  if (common && onlyLinks(common.markdown, markdown)) return common.updated;
  const captured = (v: Revision) => Date.parse(v.captured ?? v.at);
  const newestFirst = [...revisions].sort((a, b) => captured(b) - captured(a));
  for (const v of newestFirst) {
    // Written anew since, or restored: an older one with these words says
    // nothing of when.
    if (captured(v) < Date.parse(updated)) break;
    // Named ones may come from another device, and lie between.
    if (v.name) continue;
    if (!onlyLinks(v.markdown, markdown)) break;
    if (Date.parse(v.at) < Date.parse(updated)) updated = v.at;
  }
  return updated;
}

/** The file as this device would send it. */
export const fileUnit = (
  doc: WritingDoc,
  common: Pick<Known, "markdown" | "editedOn" | "sends" | "back"> | null,
  device: string,
): FileUnit => ({
  format: FORMAT,
  id: doc.id,
  title: doc.title,
  markdown: doc.markdown,
  // The editor nests quotes and lists deeper than any app opens. The Markdown
  // says it all.
  ...(doc.content && validContent(doc.content) ? { content: doc.content } : {}),
  ...(doc.originalMarkdown !== undefined
    ? { originalMarkdown: doc.originalMarkdown }
    : {}),
  comments: doc.comments.map(namedComment),
  updated: doc.updated,
  editedOn: common?.markdown === doc.markdown ? common.editedOn : device,
  sends: common?.sends ?? [],
  ...(common?.back ? { back: common.back } : {}),
});
