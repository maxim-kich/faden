// One file on two devices: what it becomes when they meet. Text, title,
// comments and original text are compared one by one, so that a comment here
// and new text there is no conflict. Nothing a writer didn't replace or delete
// is lost: a text that gives way stays as a version of the file.
import { derivedId } from "../id";
import { sourceOnlyReason } from "../markdownPolicy";
import type { Revision, WritingDoc } from "../types";
import { joinComments, sameComments } from "./comments";
import {
  changedOn,
  copyId,
  fileUnit,
  writtenAt,
  type Known,
  type FileUnit,
  type VersionUnit,
} from "./units";

/** Why a text is kept as a named version, for its name. */
export type KeptText =
  | { why: "changed on both"; device: string; at: string }
  | { why: "original text" };

export type Meeting = {
  /** The file on this device. */
  doc: WritingDoc;
  /** What this device and the server last had in common; null if nothing. */
  common: Known | null;
  /** What came in. */
  there: FileUnit;
  /** Its version number on the server. */
  rev: number;
  /** This device's name. */
  device: string;
  now: string;
  /** The name of a version that keeps a text. */
  nameOf: (kept: KeptText) => string;
};
export type Met = {
  /** The file as this device keeps it; the same object if nothing changes. */
  doc: WritingDoc;
  /** The file as it travels now. */
  unit: FileUnit;
  /** It isn't what the server has, and is to be sent. */
  send: boolean;
  /** Both changed the text: whose stands. */
  textChangedOnBoth?: "here" | "there";
  /** Both changed the title: the one from here that gave way. */
  titleGaveWay?: string;
};

/**
 * What a file becomes when a changed one comes in. Doing it again with the
 * result and the same `common` and `there` changes nothing, so a device that
 * stopped before it noted how far it was can start over.
 */
export function meet({
  doc,
  common,
  there,
  rev,
  device,
  now,
  nameOf,
}: Meeting): Met {
  const here = {
    ...fileUnit(doc, common, device),
    updated: writtenAt(doc, common),
  };
  const versions = doc.revisions ?? [];
  const kept: Revision[] = [];
  /** Keeps `markdown` as a named version of its own, also if a named one has
   *  the text: that one's name may be cleared on another device just now. */
  const keepNamed = (markdown: string, at: string, why: KeptText) => {
    const id = copyId([doc.id], markdown, rev);
    if (markdown.trim() && !kept.some((v) => v.id === id))
      kept.push({ id, markdown, at, captured: at, name: nameOf(why) });
  };

  const text = changedOn(common?.markdown, here.markdown, there.markdown);
  const hereIsLater = Date.parse(here.updated) > Date.parse(there.updated);
  const textFrom =
    text === "here" || (text === "both" && hereIsLater) ? "here" : "there";
  const stands = textFrom === "here" ? here : there;
  if (text === "both") {
    const other = textFrom === "here" ? there : here;
    keepNamed(other.markdown, other.updated, {
      why: "changed on both",
      device: other.editedOn,
      at: other.updated,
    });
  }
  // Nothing was written here since: the text from before is an automatic
  // version, as when it is changed on this device.
  if (text === "there" && here.markdown.trim())
    kept.push({
      id: derivedId("before", doc.id, String(rev), here.markdown),
      markdown: here.markdown,
      at: here.updated,
      captured: now,
    });

  const title = changedOn(common?.title, here.title, there.title);
  const originalMarkdown = there.originalMarkdown ?? here.originalMarkdown;
  if (
    here.originalMarkdown !== undefined &&
    here.originalMarkdown !== originalMarkdown
  )
    keepNamed(
      here.originalMarkdown,
      // Older than all that came after it.
      [here.updated, ...versions.map((v) => v.at)].reduce((a, b) =>
        Date.parse(b) < Date.parse(a) ? b : a,
      ),
      { why: "original text" },
    );

  const unit: FileUnit = {
    id: doc.id,
    title: title === "here" ? here.title : there.title,
    markdown: stands.markdown,
    ...(stands.content ? { content: stands.content } : {}),
    ...(originalMarkdown !== undefined ? { originalMarkdown } : {}),
    comments: joinComments(
      common?.comments,
      here.comments,
      there.comments,
      text === "same" ? "here" : textFrom,
      rev,
    ),
    updated: text === "same" && hereIsLater ? here.updated : stands.updated,
    editedOn: stands.editedOn,
    sends: there.sends,
    ...(there.back ? { back: there.back } : {}),
  };
  const had = new Set(versions.map((v) => v.id));
  return {
    doc: withUnit(
      doc,
      unit,
      kept.filter((v) => !had.has(v.id)),
    ),
    unit,
    send: !sameFile(unit, there),
    ...(text === "both" ? { textChangedOnBoth: textFrom } : {}),
    ...(title === "both" ? { titleGaveWay: here.title } : {}),
  };
}

/** Whether two units of a file say the same. */
export const sameFile = (a: FileUnit, b: FileUnit) =>
  a.title === b.title &&
  a.markdown === b.markdown &&
  a.originalMarkdown === b.originalMarkdown &&
  sameComments(a.comments, b.comments);

/** `doc` with what travels taken from `unit`, and `kept` among its versions.
 *  What belongs to this device stays. */
function withUnit(
  doc: WritingDoc,
  unit: FileUnit,
  kept: Revision[],
): WritingDoc {
  if (
    !kept.length &&
    unit.updated === doc.updated &&
    sameFile(unit, fileUnit(doc, null, ""))
  )
    return doc;
  const next: WritingDoc = {
    ...doc,
    title: unit.title,
    comments: unit.comments,
    updated: unit.updated,
  };
  if (unit.originalMarkdown !== undefined)
    next.originalMarkdown = unit.originalMarkdown;
  if (unit.markdown !== doc.markdown) {
    next.markdown = unit.markdown;
    next.content = unit.content;
    next.sourceAnchors = undefined;
    // The visual editor wrote it, or it is read as if it were new.
    next.sourceOnlyReason = unit.content
      ? undefined
      : sourceOnlyReason(unit.markdown);
  }
  if (kept.length)
    next.revisions = [...(doc.revisions ?? []), ...kept].sort(
      (a, b) => Date.parse(a.at) - Date.parse(b.at),
    );
  return next;
}

/** A file that is new on this device. It lies at the top level until its place
 *  is known. */
export const newDoc = (unit: FileUnit): WritingDoc => ({
  id: unit.id,
  title: unit.title,
  folder: "",
  markdown: unit.markdown,
  ...(unit.content
    ? { content: unit.content }
    : { sourceOnlyReason: sourceOnlyReason(unit.markdown) }),
  ...(unit.originalMarkdown !== undefined
    ? { originalMarkdown: unit.originalMarkdown }
    : {}),
  updated: unit.updated,
  comments: unit.comments,
  proposals: [],
  translations: {},
  chat: [],
});

/** What is said of a version: its text and dates never change, its name
 *  and note may. */
const versionText = (v: Revision) =>
  JSON.stringify([v.markdown, v.at, v.captured, v.name, v.description]);
/** A short stand-in for a version, to tell whether it was changed. */
export const versionFingerprint = (v: Revision) =>
  derivedId("version", versionText(v));

/**
 * A version both devices have: what each keeps of it. Named or described
 * differently on both, it is kept twice, the one from here under an id of its
 * own. If only one of them still has a name, that one is enough: the text is
 * the same. `common`: the version's fingerprint when last in common.
 * `versions`: those the file has here. `rev`: the version number on the
 * server of what came in.
 */
export function meetVersion(
  common: string | undefined,
  here: VersionUnit,
  there: VersionUnit,
  versions: readonly Revision[],
  rev: number,
): VersionUnit[] {
  const side = changedOn(
    common,
    versionFingerprint(here.revision),
    versionFingerprint(there.revision),
  );
  if (side === "here") return [here];
  if (side !== "both") return [there];
  const { revision } = here;
  if (revision.markdown === there.revision.markdown) {
    if (!revision.name) return [there];
    if (!there.revision.name) return [here];
  }
  const id = copyId([here.file, revision.id], versionText(revision), rev);
  return versions.some((v) => v.id === id)
    ? [there]
    : [there, { file: here.file, revision: { ...revision, id } }];
}
