// One file on two devices: what it becomes when they meet. Text, title,
// comments and original text are compared one by one, so that a comment here
// and new text there is no conflict. Nothing a writer didn't replace or delete
// is lost: a text that gives way stays as a version of the file.
import { derivedId } from "../id";
import { sourceOnlyReason } from "../markdownPolicy";
import type { Revision, WritingDoc } from "../types";
import { joinComments, sameComments } from "./comments";
import { mergeTexts, type Choice } from "./merge";
import {
  changedOn,
  copyId,
  fileUnit,
  writtenAt,
  type Known,
  type FileUnit,
  type VersionUnit,
} from "./units";

/** Why a text is kept as a named version, for its name and description. */
export type KeptText =
  | { why: "changed on both"; device: string; at: string }
  | { why: "original text" };
/** Both travel with the version. So they come from `KeptText` alone, never from
 *  the device that asks: else two devices would say different things of it. */
export type NameOf = (kept: KeptText) => { name: string; description?: string };

/** One of two texts that met: the version that keeps it. None if the text is
 *  empty, as when one device cleared the page: a screen has to say so. */
type Side = { version?: string; editedOn: string; updated: string };
/** Both changed the text, and it isn't clear what the writer wants. */
export type Clash = {
  /** The one on the page, all of it or its passages. */
  stands: Side;
  other: Side;
  /** The passages to choose. None if it is between the whole texts. */
  choices?: Choice[];
};
/** Two devices that write in one file at once meet every minute. For so long
 *  after two texts were kept, they aren't kept again if all is on the page. */
const STRETCH = 30 * 60_000;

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
  /** What a version that keeps a text is called. */
  nameOf: NameOf;
  /** Whether the app reads a text and writes it again as it is. */
  isKept: (markdown: string) => boolean;
  /** Whether the writer can choose between passages here. Not in the first
   *  version: then two texts are put together only if nothing is left to
   *  choose. Else the later one stands whole. */
  hasChoices?: boolean;
  /** When two texts of this file were kept last (`Met.keptAt`). */
  keptAt?: string;
};
export type Met = {
  /** The file as this device keeps it; the same object if nothing changes. */
  doc: WritingDoc;
  /** The file as it travels now. */
  unit: FileUnit;
  /** It isn't what the server has, and is to be sent. */
  send: boolean;
  /** Both changed the text: whose was edited last. */
  textChangedOnBoth?: "here" | "there";
  /** What the writer has to choose. */
  clash?: Clash;
  /** Both texts were kept as versions: when they were edited last. */
  keptAt?: string;
  /** Both changed the title: the one from here that gave way. */
  titleGaveWay?: string;
};

/**
 * What a file becomes when a changed one comes in. Texts both changed are put
 * together (merge.ts). That mustn't be done twice, so there is always a new
 * version then: if it is there after a stop, the result was stored
 * (`Expecting.proof`). Anything else may be done again and changes nothing.
 */
export function meet({
  doc,
  common,
  there,
  rev,
  device,
  now,
  nameOf,
  isKept,
  hasChoices,
  keptAt,
}: Meeting): Met {
  const here = {
    ...fileUnit(doc, common, device),
    updated: writtenAt(doc, common),
  };
  const versions = doc.revisions ?? [];
  const kept: Revision[] = [];
  /** With the text that met here: another device may keep the same one from the
   *  server, and its name may be cleared there while that text is on the page. */
  const copyOf = (markdown: string) =>
    copyId([doc.id, here.markdown], markdown, rev);
  /** Keeps `markdown` as a named version of its own, also if a named one has
   *  the text: that one's name may be cleared on another device just now. */
  const keepNamed = (markdown: string, at: string, why: KeptText) => {
    const id = copyOf(markdown);
    if (markdown.trim() && !kept.some((v) => v.id === id))
      kept.push({ id, markdown, at, captured: at, ...nameOf(why) });
  };

  const text = changedOn(common?.markdown, here.markdown, there.markdown);
  const hereIsLater = Date.parse(here.updated) > Date.parse(there.updated);
  const textFrom =
    text === "here" || (text === "both" && hereIsLater) ? "here" : "there";
  const stands = textFrom === "here" ? here : there;
  const other = textFrom === "here" ? there : here;
  const joined =
    text === "both" && common?.markdown !== undefined
      ? mergeTexts({
          common: common.markdown,
          here: here.markdown,
          there: there.markdown,
          later: textFrom,
          isKept,
        })
      : undefined;
  const merged = hasChoices || !joined?.choices.length ? joined : undefined;
  const isStretch =
    !!keptAt &&
    Math.abs(Date.parse(stands.updated) - Date.parse(keptAt)) < STRETCH;
  const keepsBoth = text === "both" && !(isStretch && merged?.hasAll);
  if (keepsBoth)
    for (const { markdown, updated, editedOn } of [other, stands])
      keepNamed(markdown, updated, {
        why: "changed on both",
        device: editedOn,
        at: updated,
      });
  // The text from before is an automatic version, as when it is changed on this
  // device: if nothing was written here since, or if two texts were put together
  // and nothing else says so.
  const had = new Set(versions.map((v) => v.id));
  if (
    here.markdown.trim() &&
    (text === "there" || (merged && kept.every((v) => had.has(v.id))))
  )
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
    format: here.format,
    id: doc.id,
    title: title === "here" ? here.title : there.title,
    markdown: merged?.markdown ?? stands.markdown,
    ...(stands.content && !merged ? { content: stands.content } : {}),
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
  const sideOf = ({ markdown, editedOn, updated }: FileUnit): Side => ({
    ...(markdown.trim() && { version: copyOf(markdown) }),
    editedOn,
    updated,
  });
  return {
    doc: withUnit(
      doc,
      unit,
      kept.filter((v) => !had.has(v.id)),
    ),
    unit,
    send: !sameFile(unit, there),
    ...(text === "both" ? { textChangedOnBoth: textFrom } : {}),
    ...(keepsBoth ? { keptAt: stands.updated } : {}),
    ...(text === "both" && (!merged || merged.choices.length)
      ? {
          clash: {
            stands: sideOf(stands),
            other: sideOf(other),
            ...(merged && { choices: merged.choices }),
          },
        }
      : {}),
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
  if (side === "here" || side === "same") return [here];
  if (side === "there") return [there];
  const { revision } = here;
  if (revision.markdown === there.revision.markdown) {
    if (!revision.name) return [there];
    if (!there.revision.name) return [here];
  }
  const id = copyId([here.file, revision.id], versionText(revision), rev);
  return versions.some((v) => v.id === id)
    ? [there]
    : [there, { ...here, revision: { ...revision, id } }];
}
