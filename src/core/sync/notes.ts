// What sync notes on this device (src/sync/progress.ts), as records of a
// database of its own: only what changed is written, and the notes of one set
// of keys never mix with those of another. platform/sync/notes.ts stores them.
import {
  isDeleted,
  noProgress,
  openClashes,
  readVersionKey,
  versionKey,
  type Answered,
  type DeletedFile,
  type Expecting,
  type Progress,
  type VersionProgress,
} from "../../sync/progress";
import { fingerprint, type CommonFile, type SentFile } from "../../sync/units";
import type { WritingDoc } from "../../types";
import { isHex } from "../account/kept";
import { isJoined, type Joined } from "./joined";
import type { Kept, Later, Off } from "./news";

/** Of every record here. A higher number is from a newer Faden. */
const FORMAT = 1;

/** Automatic versions are kept for a year at most, in ms. */
const LONGEST = 365 * 86_400_000;

/** Whose notes they are, and whether anything may be sent. */
export type About = {
  account: string;
  /** The writer wants the writing synced from here. */
  on: boolean;
  /** Something may be on the server by now that was sent from here. */
  started: boolean;
  /** Goes up with each change. Who read an older one changes nothing. */
  counter: number;
  /** The writer agreed to join the writing here with that of the account, and
   *  nothing here has changed by it yet. `copy`: the id that the copy of the
   *  writing from before gets. `device`: the sign-in that it was said in. With
   *  any other, or once sending was switched off, the yes is over. `again`: it
   *  was joined before, and the server was put back since. Nobody is asked
   *  then, whatever the sign-in. */
  joins?: { copy: string; device: string | null; again?: true };
};
/** Whether `joins` holds in this sign-in. */
export const isAgreed = ({ joins }: About, device: string) =>
  !!joins && (!!joins.again || joins.device === device);
export type Notes = {
  /** The name of the set of keys they belong to. */
  set: string;
  about: About;
  progress: Progress;
  /** Each item's own key, locked, by the server's id of the item. */
  keys: ReadonlyMap<string, string>;
  /** What couldn't be read here, by the server's ids, and by which version of
   *  Faden: the next one asks for it again. */
  unread?: ReadonlyMap<string, string>;
  /** What joining changed here, until the writer has read it. */
  joined?: Joined;
};

// ---- As stored ----

/** All records of a set begin with its name. */
const nameIn = (set: string, name: string) => `${set}.${name}`;
/** From the first name of a set to behind its last one. */
export const namesOf = (set: string) =>
  [`${set}.`, `${set}/`] as [string, string];
export const aboutName = (set: string) => nameIn(set, "about");
/** The sets that have notes, by the names of all records. */
export const setsIn = (names: readonly string[]) => [
  ...new Set(
    names
      .filter((name) => name !== SPARED && name !== OFF)
      .map((name) => name.slice(0, 32)),
  ),
];
/** Of no set: which versions stay whole after their account was deleted. Only
 *  their ids and times, and nothing of the account. */
export const SPARED = "spared";
/** Of no set, as a restore deletes them all: for which accounts sync is off, and
 *  why. It doesn't go on by itself for these. */
export const OFF = "off";
export const joinedName = (set: string) => nameIn(set, "joined");
/** What the writer put off. No round reads it. */
export const laterName = (set: string) => nameIn(set, "later");
export const restName = (set: string) => nameIn(set, "rest");
/** Whether a record is only the text of something sent, of any set. */
export const isSpareText = (name: string) => name.slice(33, 38) === "text.";

export const stored = (record: object) => ({ format: FORMAT, ...record });
type Stored = Record<string, unknown>;

/** The small parts of `Progress`, all in one record. */
type Rest = Omit<
  Progress,
  | "files"
  | "versions"
  | "sent"
  | "sentVersions"
  | "list"
  | "sentLists"
  | "settings"
  | "sentSettings"
>;
const restOf = ({
  files: _,
  versions: _1,
  sent: _2,
  sentVersions: _3,
  list: _4,
  sentLists: _5,
  settings: _6,
  sentSettings: _7,
  ...rest
}: Progress): Rest => rest;
/** What it says. The rules make its maps anew also if nothing changed. */
const said = (rest: Rest) =>
  JSON.stringify(rest, (_, v) =>
    v instanceof Map || v instanceof Set ? [...v] : v,
  );

/** What was sent of a file, without the text of the last one. That has a
 *  record of its own, so that making room only has to delete it: where there
 *  is none left, nothing smaller can be stored either. */
const withoutText = (sent: readonly SentFile[]) =>
  sent.map(({ markdown: _, ...one }) => one);

/** What to store, or null to delete, so that `from` becomes `to`. The rules
 *  leave alone what they don't change: only new objects are looked at. */
export function changesOf(from: Notes | null, to: Notes) {
  const changes = new Map<string, object | null>();
  const note = (name: string, record: object | null) =>
    changes.set(nameIn(to.set, name), record && stored(record));
  const entries = <T>(
    before: ReadonlyMap<string, T> | undefined,
    after: ReadonlyMap<string, T>,
    each: (id: string, value: T | null) => void,
  ) => {
    for (const [id, value] of after)
      if (before?.get(id) !== value) each(id, value);
    for (const id of before?.keys() ?? []) if (!after.has(id)) each(id, null);
  };
  const [p, q] = [from?.progress, to.progress];
  entries(p?.files, q.files, (id, file) => note(`file.${id}`, file));
  entries(p?.versions, q.versions, (key, v) => note(`version.${key}`, v));
  entries(p?.sentVersions, q.sentVersions, (key, prints) =>
    note(`prints.${key}`, prints && { prints }),
  );
  entries(p?.sent, q.sent, (id, sent) => {
    note(`sent.${id}`, sent && { sent: withoutText(sent) });
    const { print, markdown } = sent?.at(-1) ?? {};
    note(`text.${id}`, markdown === undefined ? null : { print, markdown });
  });
  entries(from?.keys, to.keys, (id, key) =>
    note(`key.${id}`, key ? { key } : null),
  );
  if (from ? from.unread !== to.unread : to.unread?.size)
    note("unread", to.unread?.size ? { ids: to.unread } : null);
  if (p?.list !== q.list || p?.sentLists !== q.sentLists)
    note("list", { common: q.list, sent: q.sentLists });
  if (p?.settings !== q.settings || p?.sentSettings !== q.sentSettings)
    note("settings", { common: q.settings, sent: q.sentSettings });
  if (from?.joined !== to.joined) note("joined", to.joined ?? null);
  if (!p || said(restOf(p)) !== said(restOf(q)))
    changes.set(restName(to.set), stored(restOf(q)));
  return changes;
}

const isText = (v: unknown) => typeof v === "string";
const isNumber = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
const isObject = (v: unknown): v is Stored =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const listOf = (is: (v: unknown) => boolean) => (v: unknown) =>
  Array.isArray(v) && v.every(is);
const maybe = (is: (v: unknown) => boolean) => (v: unknown) =>
  v === undefined || is(v);
const isTexts = listOf(isText);
const isMap = (v: unknown) => v instanceof Map;
const isSet = (v: unknown) => v instanceof Set;

/** Enough that the rules never work with something that isn't there. */
const isCommon = (v: unknown) =>
  isObject(v) &&
  isNumber(v.rev) &&
  isText(v.title) &&
  isText(v.updated) &&
  isText(v.editedOn) &&
  Array.isArray(v.comments) &&
  isTexts(v.sends);
const isFile = (v: Stored) =>
  v.deleted === true
    ? isNumber(v.rev) &&
      isTexts(v.sends) &&
      typeof v.trashed === "boolean" &&
      maybe(isCommon)(v.was)
    : isCommon(v) && isText(v.markdown);
const isVersion = (v: Stored) =>
  isNumber(v.rev) && isText(v.print) && typeof v.named === "boolean";
const isSent = (v: unknown) => isCommon(v) && isText((v as Stored).print);
const isList = (v: unknown) =>
  isObject(v) &&
  Array.isArray(v.folders) &&
  Array.isArray(v.places) &&
  isTexts(v.sends);
const isSettings = (v: unknown) => isObject(v) && isObject(v.entries);
const isIn = (is: (unit: unknown) => boolean) =>
  maybe((v) => isObject(v) && isNumber(v.rev) && is(v.unit));
const isBoth = (is: (unit: unknown) => boolean) => (v: Stored) =>
  isIn(is)(v.common) && listOf(is)(v.sent);
const isExpecting = (v: unknown) =>
  isObject(v) &&
  isText(v.batch) &&
  isText(v.at) &&
  isNumber(v.cursor) &&
  [v.files, v.versions, v.clashes, v.keptAt].every(isMap) &&
  [v.anew, v.cleared, v.unplaced, v.namedThere].every(isSet) &&
  Array.isArray(v.titles) &&
  isIn(isList)(v.list) &&
  isIn(isSettings)(v.settings);
const isAnswered = (v: unknown) =>
  isObject(v) && isNumber(v.upTo) && (v.is === "delete" || v.is === "back");
const isRest = (v: Stored) =>
  isNumber(v.cursor) &&
  isNumber(v.restored) &&
  [v.deleting, v.clearing, v.cleared, v.clashes, v.keptAt].every(isMap) &&
  [v.unplaced, v.namedHere].every(isSet) &&
  Array.isArray(v.titles) &&
  maybe(isAnswered)(v.answered) &&
  maybe(isExpecting)(v.expecting);
const isAbout = (v: Stored) =>
  isHex(v.account, 16) &&
  typeof v.on === "boolean" &&
  typeof v.started === "boolean" &&
  isNumber(v.counter) &&
  maybe(
    (j) =>
      isObject(j) &&
      isText(j.copy) &&
      (j.device === null || isText(j.device)) &&
      (j.again === undefined || j.again === true),
  )(v.joins);

/** Read, or why it can't be. Neither may be written over. */
export type Unread = "newer" | "damaged";
const numberOf = (value: unknown) =>
  isObject(value) && isNumber(value.format) ? (value.format as number) : 0;
/** Of one record. `nothing`: there is none. */
export function readAbout(value: unknown): About | Unread | "nothing" {
  if (value === undefined) return "nothing";
  const { format, ...record } = (isObject(value) ? value : {}) as Stored;
  if (numberOf(value) > FORMAT) return "newer";
  return format === FORMAT && isAbout(record) ? (record as About) : "damaged";
}

/** Whose notes they are, also if a newer Faden wrote that or some of it is
 *  damaged. */
export const ownerIn = (about: unknown) =>
  isObject(about) && isHex(about.account, 16) ? about.account : undefined;

/** What says which versions stay whole (`sparedVersions`), in the record
 *  `restName`. Also if other parts of it can't be read: sparing a version too
 *  many harms nothing. */
export function sparesIn(rest: unknown): Progress {
  const { cleared, expecting } = (isObject(rest) ? rest : {}) as Stored;
  const names = [...(cleared instanceof Map ? cleared : [])];
  return {
    ...noProgress(),
    cleared: new Map(
      names.filter((one): one is [string, string] => isTexts(one)),
    ),
    ...(isExpecting(expecting) && { expecting: expecting as Expecting }),
  };
}

/** The ids of versions that the server has with a name, or may have. They stay
 *  whole too: if the writer clears one's name, a round has to find it still
 *  there, to note that (`withCleared`). */
export const namedThere = (p: Pick<Progress, "versions" | "sentVersions">) =>
  [
    ...[...p.versions].flatMap(([key, { named }]) => (named ? [key] : [])),
    ...p.sentVersions.keys(),
  ].map((key) => readVersionKey(key)[1]);
/** The part of `namedThere` that a record says, without the others. `value`
 *  needn't be readable: one too many harms nothing. */
export function namedIn(name: string, value: unknown) {
  const [, kind, key] =
    /^\.(version|prints)\.(.*)$/s.exec(name.slice(32)) ?? [];
  if (!kind || (kind === "version" && isObject(value) && !value.named))
    return [];
  return [readVersionKey(key)[1]];
}

/** The record `SPARED` once `gone` go as well, or null if nothing is left to
 *  spare. `before` is the one from before. */
export function stillSpared(
  before: unknown,
  gone: readonly Progress[],
  now: number,
) {
  const cleared = [sparesIn(before), ...gone]
    .flatMap(clearedNames)
    .map(([key, at]) => [versionKey("", readVersionKey(key)[1]), at] as const)
    .filter(([, at]) => now - Date.parse(at) < LONGEST)
    .sort(byTime);
  return cleared.length ? stored({ cleared: new Map(cleared) }) : null;
}
/** All versions of which the notes say that their name was cleared, and when
 *  this device learned of it. */
export const clearedNames = ({ cleared, expecting: e }: Progress) => [
  ...cleared,
  // Their writing may be stored already.
  ...[...(e?.cleared ?? [])].map((key) => [key, e!.at] as const),
];
/** So that of two times for one the later counts. */
export const byTime = (
  [, a]: readonly [string, string],
  [, b]: readonly [string, string],
) => Date.parse(a) - Date.parse(b);

/** Reads all records of a set. */
export function readNotes(
  set: string,
  all: ReadonlyMap<string, unknown>,
): Notes | Unread | "nothing" {
  if (!all.size) return "nothing";
  if ([...all.values()].some((value) => numberOf(value) > FORMAT))
    return "newer";
  const about = readAbout(all.get(aboutName(set)));
  if (typeof about === "string") return "damaged";
  let progress: Progress = noProgress();
  const keys = new Map<string, string>();
  const texts = new Map<string, Stored>();
  let unread: Notes["unread"] = new Map();
  let joined: Joined | undefined;
  for (const [name, value] of all) {
    const { format, ...record } = (isObject(value) ? value : {}) as Stored;
    if (format !== FORMAT) return "damaged";
    const [, kind, id = ""] =
      /^([a-z]+)(?:\.(.*))?$/s.exec(name.slice(set.length + 1)) ?? [];
    if (kind === "file" && isFile(record))
      progress.files.set(id, record as CommonFile | DeletedFile);
    else if (kind === "version" && isVersion(record))
      progress.versions.set(id, record as VersionProgress);
    else if (kind === "prints" && isTexts(record.prints))
      progress.sentVersions.set(id, record.prints as string[]);
    else if (kind === "sent" && listOf(isSent)(record.sent))
      progress.sent.set(id, record.sent as SentFile[]);
    else if (kind === "text" && isText(record.print) && isText(record.markdown))
      texts.set(id, record);
    else if (kind === "key" && isText(record.key))
      keys.set(id, record.key as string);
    else if (kind === "unread" && isMap(record.ids))
      unread = record.ids as Map<string, string>;
    else if (kind === "list" && isBoth(isList)(record))
      progress = {
        ...progress,
        ...(!!record.common && { list: record.common as Progress["list"] }),
        sentLists: record.sent as Progress["sentLists"],
      };
    else if (kind === "settings" && isBoth(isSettings)(record))
      progress = {
        ...progress,
        ...(!!record.common && {
          settings: record.common as Progress["settings"],
        }),
        sentSettings: record.sent as Progress["sentSettings"],
      };
    else if (kind === "rest" && isRest(record))
      progress = { ...progress, ...(record as Rest) };
    else if (kind === "joined") {
      // Only the writer is told that: without it, sync goes on.
      if (isJoined(record)) joined = record as Joined;
    } else if (kind !== "about" && kind !== "later") return "damaged";
  }
  // Once something was sent, notes that lack a part would send all anew.
  if (about.started && !all.has(restName(set))) return "damaged";
  for (const [id, { print, markdown }] of texts) {
    const last = progress.sent.get(id)?.at(-1);
    if (last?.print === print) last!.markdown = markdown as string;
  }
  const more = { ...(unread?.size && { unread }), ...(joined && { joined }) };
  return { set, about, progress, keys, ...more };
}

/** What the record `OFF` says. */
export function offIn(value: unknown): Map<string, Off> {
  const { accounts } = (isObject(value) ? value : {}) as Stored;
  return new Map(accounts instanceof Map ? accounts : []);
}
/** What the news go by, from the records `aboutName`, `restName`, `joinedName`,
 *  `laterName` and `OFF`. What can't be read there is as if it weren't:
 *  then something is asked once more. */
export function readKept(
  account: string,
  [about, rest, joined, later, off]: readonly unknown[],
): Kept {
  const known = (value: unknown) =>
    (numberOf(value) === FORMAT ? value : {}) as Stored;
  const { cursor, restored, answered } = known(rest) as Partial<Rest>;
  const { question, device } = known(later) as Partial<Later>;
  const why = offIn(off).get(account);
  return {
    about: readAbout(about),
    cursor: cursor ?? 0,
    restored: restored ?? 0,
    ...(answered && { answered }),
    ...(isJoined(known(joined)) && { joined: joined as Joined }),
    ...(question && device && { later: { question, device } }),
    ...(why && { off: why }),
  };
}

/** Whether sync may go on by itself: there are no notes yet, and nobody
 *  switched it off for this account. */
export const isUndecided = ({ about, off }: Pick<Kept, "about" | "off">) =>
  about === "nothing" && !off;

// ---- What may change ----

/** The notes to go on with once `next` is stored, or that somebody else changed
 *  them, or the writer switched off, since `from` was read. */
export const goesOn = (from: Notes, now: About | Unread | "nothing") =>
  typeof now === "object" &&
  now.on &&
  now.account === from.about.account &&
  now.counter === from.about.counter;

/** The record `restName` with the writer's answer. Null if it can't be read, or
 *  if it is too late: all that was asked about was read meanwhile, or this
 *  question or a newer one was answered, maybe in another tab, or the server was
 *  put back. */
export function withAnswer(
  rest: unknown,
  { upTo, is, restored }: Answered & Pick<Progress, "restored">,
) {
  if (numberOf(rest) !== FORMAT) return null;
  const { format: _, ...record } = rest as Stored;
  if (!isRest(record)) return null;
  const { cursor, answered: before, restored: now } = record as Rest;
  if (restored !== now || cursor >= upTo || (before && before.upTo >= upTo))
    return null;
  return stored({ ...record, answered: { upTo, is } });
}

/** Another one each time: once the notes were deleted and begun anew, what
 *  goes on from the old ones changes nothing in them. */
export const firstCounter = () => Math.floor(Math.random() * 2 ** 40);

/** Whether the notes of a set that isn't used any more may go. Not if
 *  - something came in that isn't stored in the writing yet;
 *  - a title gave way and the writer wasn't told, or can still choose between
 *    passages (`openClashes`);
 *  - the text of a send without an answer is neither in its file nor in one of
 *    its versions;
 *  - a file isn't in the writing, the writer didn't delete it, and its text is
 *    known here.
 *  A text that was in common and that the writer has changed since is no
 *  reason, and folders aren't looked at. */
export function isSpare({ progress: p }: Notes, docs: readonly WritingDoc[]) {
  if (p.expecting || p.titles.length) return false;
  const here = new Map(docs.map((doc) => [doc.id, doc]));
  const isHere = (id: string, print: string) => {
    const doc = here.get(id);
    return (doc ? [doc, ...(doc.revisions ?? [])] : []).some(
      (text) => fingerprint(text.markdown) === print,
    );
  };
  return (
    !docs.some((doc) => openClashes(p, doc).length) &&
    [...p.files].every(
      ([id, file]) => isDeleted(file) || here.has(id) || p.deleting.has(id),
    ) &&
    [...p.sent].every(([id, sent]) => {
      const { markdown, print } = sent.at(-1) ?? {};
      return markdown === undefined || p.deleting.has(id) || isHere(id, print!);
    })
  );
}

/** How many files a plan may have, so that its texts take no room that saving
 *  the writing may need. `library`: the size of all the writing. */
export function filesAtOnce(
  { quota, usage }: StorageEstimate,
  library: number,
) {
  if (quota === undefined || usage === undefined) return 5;
  return quota - usage >= 2 * library ? 20 : 0;
}
