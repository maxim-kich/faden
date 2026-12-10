/**
 * The writing as separate records. Each document, folder, version, source
 * and day is a record of its own, with an id that never changes. This file
 * holds their keys and shapes; `convert.ts` turns a workspace into records
 * and back, `rules.ts` checks what must hold across them.
 *
 * Every record has one owner, which its key says:
 * - the workspace: what everyone working on it shares (`faden.w.<workspace>.`);
 * - a person, within a workspace: their own state there
 *   (`faden.w.<workspace>.u.<person>.`);
 * - a person, everywhere: their preferences and the words they write
 *   each day (`faden.u.<person>.`);
 * - a device, within a workspace: what only makes sense on this device
 *   (`faden.w.<workspace>.d.<device>.`).
 *
 * The browser stores them (`saved.ts`); the desktop app doesn't yet.
 */
import type { JSONContent } from "@tiptap/core";
import type { WritingConversation } from "../conversations";
import type { AppearanceSettings } from "../appearance";
import type { FocusSettings } from "../focusSettings";
import type { KeybindingOverrides } from "../keybindings";
import type {
  Block,
  Comment,
  Message,
  Proposal,
  Revision,
  Segment,
  Source,
} from "../types";

/**
 * An id as it appears in a key: letters, digits, "-" and "_" as they are,
 * every other UTF-16 unit as "~" and four hex digits. Any string can be
 * written and read back; no encoded id holds a ".", which separates the
 * parts of a key, and each id has exactly one spelling.
 */
export function encodeId(id: string): string {
  if (/^[A-Za-z0-9_-]*$/.test(id)) return id;
  let out = "";
  for (let i = 0; i < id.length; i++)
    out += /[A-Za-z0-9_-]/.test(id[i])
      ? id[i]
      : "~" + id.charCodeAt(i).toString(16).padStart(4, "0");
  return out;
}
/** The id an encoded part stands for, or null if it isn't one, or is
 *  another spelling of one. */
export function decodeId(part: string): string | null {
  if (!/^(?:[A-Za-z0-9_-]|~[0-9a-f]{4})*$/.test(part)) return null;
  const id = part.replace(/~([0-9a-f]{4})/g, (_, hex) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
  return encodeId(id) === part ? id : null;
}

/** Whose records: the ids of this workspace, person and device. */
export type Scope = { workspace: string; person: string; device: string };
type Place = "workspace" | "personIn" | "deviceIn" | "person";
const places: Record<Place, (s: Scope) => string> = {
  workspace: (s) => `faden.w.${encodeId(s.workspace)}.`,
  personIn: (s) => `faden.w.${encodeId(s.workspace)}.u.${encodeId(s.person)}.`,
  deviceIn: (s) => `faden.w.${encodeId(s.workspace)}.d.${encodeId(s.device)}.`,
  person: (s) => `faden.u.${encodeId(s.person)}.`,
};

/**
 * Every kind of record: whose it is, its name in the key, and how many ids
 * follow. The one table keys are made and read from.
 */
const KINDS = {
  // The workspace's, shared.
  workspace: ["workspace", "workspace", 0],
  settings: ["workspace", "settings", 0],
  node: ["workspace", "node", 1],
  folder: ["workspace", "folder", 1],
  body: ["workspace", "body", 1],
  version: ["workspace", "version", 2],
  source: ["workspace", "source", 1],
  // A person's, in the workspace.
  targets: ["personIn", "targets", 0],
  assistant: ["personIn", "assistant", 0],
  mine: ["personIn", "doc", 1],
  // A person's, everywhere: one count of words per day and writing session,
  // and the goal of each day.
  prefs: ["person", "prefs", 0],
  goals: ["person", "goals", 0],
  day: ["person", "day", 2],
  goal: ["person", "goal", 1],
  // A device's, in the workspace.
  open: ["deviceIn", "open", 0],
  file: ["deviceIn", "file", 1],
} as const satisfies Record<string, readonly [Place, string, number]>;
export type KeyKind = keyof typeof KINDS;

/** A record's key. */
export function keyOf(kind: KeyKind, s: Scope, ...ids: string[]): string {
  const [place, name] = KINDS[kind];
  return places[place](s) + [name, ...ids.map(encodeId)].join(".");
}
/** The prefix of every key of `kind` (with these first ids). */
export const under = (kind: KeyKind, s: Scope, ...ids: string[]) =>
  keyOf(kind, s, ...ids) + ".";
type Builders = { [K in KeyKind]: (s: Scope, ...ids: string[]) => string };
/** `keys.node(scope, id)` and so on. */
export const keys = Object.fromEntries(
  Object.keys(KINDS).map((k) => [
    k,
    (s: Scope, ...ids: string[]) => keyOf(k as KeyKind, s, ...ids),
  ]),
) as Builders;
/** Prefixes that list records of one kind, or one owner's. */
export const prefixes = {
  node: (s: Scope) => under("node", s),
  folder: (s: Scope) => under("folder", s),
  body: (s: Scope) => under("body", s),
  versions: (s: Scope) => under("version", s),
  versionsOf: (s: Scope, doc: string) => under("version", s, doc),
  source: (s: Scope) => under("source", s),
  day: (s: Scope) => under("day", s),
  daysOf: (s: Scope, date: string) => under("day", s, date),
  goal: (s: Scope) => under("goal", s),
  workspace: places.workspace,
  personIn: places.personIn,
  deviceIn: places.deviceIn,
  person: places.person,
};

/** A key read back: what it holds, whose it is, and the ids in it. */
export type ParsedKey = {
  kind: KeyKind;
  workspace?: string;
  person?: string;
  device?: string;
  ids: string[];
};
/** What a key holds and whose it is, or null if it is no record key. */
export function parseKey(key: string): ParsedKey | null {
  // Every save reads the same keys again: each is read once.
  if (!read.has(key)) read.set(key, Object.freeze(readKey(key)));
  return read.get(key)!;
}
const read = new Map<string, ParsedKey | null>();
function readKey(key: string): ParsedKey | null {
  const parts = key.split(".");
  if (parts[0] !== "faden") return null;
  let place: Place;
  let owner: Omit<ParsedKey, "kind" | "ids">;
  let rest: string[];
  const id = (part: string | undefined) => decodeId(part ?? "\u0000");
  if (parts[1] === "u") {
    const person = id(parts[2]);
    if (person === null) return null;
    [place, owner, rest] = ["person", { person }, parts.slice(3)];
  } else if (parts[1] === "w") {
    const workspace = id(parts[2]);
    if (workspace === null) return null;
    if (parts[3] === "u" || parts[3] === "d") {
      const other = id(parts[4]);
      if (other === null) return null;
      [place, owner, rest] =
        parts[3] === "u"
          ? ["personIn", { workspace, person: other }, parts.slice(5)]
          : ["deviceIn", { workspace, device: other }, parts.slice(5)];
    } else [place, owner, rest] = ["workspace", { workspace }, parts.slice(3)];
  } else return null;
  for (const [kind, [where, name, arity]] of Object.entries(KINDS))
    if (where === place && name === rest[0] && rest.length === arity + 1) {
      const ids = rest.slice(1).map(decodeId);
      if (ids.some((x) => x === null)) return null;
      return { kind: kind as KeyKind, ...owner, ids: ids as string[] };
    }
  return null;
}
/** Whether a parsed key belongs to `scope`: its workspace, and its person or
 *  device where it has one. */
export function inScope(key: ParsedKey, scope: Scope) {
  return (
    (key.workspace === undefined || key.workspace === scope.workspace) &&
    (key.person === undefined || key.person === scope.person) &&
    (key.device === undefined || key.device === scope.device)
  );
}

// --- Records ---------------------------------------------------------------

/** The stored format these records make up. */
export const FORMAT = 2;
/** Read first by every build, this one and any later one: `FormatRecord`.
 *  A build that finds a format it doesn't know reads and writes nothing. */
export const FORMAT_KEY = "faden.format";
/**
 * What the move to records leaves at the key earlier builds read
 * (`margin.workspace.v1`): a "workspace" of a later version, which every
 * build since versions were checked refuses to open or save over.
 */
export const V1_STUB = { version: FORMAT, movedTo: FORMAT_KEY } as const;
/** The format, and whose records this device holds: the workspace, and the
 *  person and device ids given when the records were first written. */
export type FormatRecord = { format: number; scope: Scope };
/**
 * The workspace. `generation` changes with every restore, so a save made
 * from the writing a restore replaced is refused. `rootOrder` is the
 * writer's order of the top level; `orphanOrder` keeps order saved for a
 * folder path that is no folder (the app keeps those; they apply if such a
 * folder is made again). `extra` holds workspace fields this version
 * doesn't know, so they are kept.
 */
export type WorkspaceRecord = {
  id: string;
  generation: number;
  rootOrder?: string[];
  orphanOrder?: [string, string[]][];
  extra?: Record<string, unknown>;
};
/** The workspace's settings: what the writing is, and how long versions are
 *  kept. `extra`: settings this version doesn't know. */
export type SettingsRecord = {
  context: string;
  style: string;
  instructions: string;
  language: string;
  keepVersionsDays?: number;
  extra?: Record<string, unknown>;
};
/**
 * A document's place: its title, its folder (an id, or null for the top
 * level) and `n`, its place in the order documents were made, which lists
 * that follow that order keep.
 */
export type NodeRecord = {
  id: string;
  title: string;
  parent: string | null;
  n: number;
};
/**
 * A folder. `listed` is the place it was given among the folders the
 * writer made (kept once given, like a document's `n`), or null
 * for one that is there only because something is inside it: that one goes
 * with its last file, as today. `order` is the writer's order of its
 * children, as the app keeps it (file ids, "/" and a folder's name).
 */
export type FolderRecord = {
  id: string;
  name: string;
  parent: string | null;
  listed: number | null;
  order?: string[];
};
/** A document's text and what is anchored in it. `versions`: the ids of
 *  its versions, written with them (typing adds them), so a version record
 *  that goes missing is noticed. `extra`: fields this version doesn't
 *  know. */
export type BodyRecord = {
  id: string;
  markdown: string;
  versions?: string[];
  content?: JSONContent;
  originalMarkdown?: string;
  sourceOnlyReason?: string;
  sourceAnchors?: Block[];
  updated: string;
  comments: Comment[];
  extra?: Record<string, unknown>;
};
/** One version of a document; `i` is the place it was given among the
 *  document's versions: versions of the same time keep that order. */
export type VersionRecord = { doc: string; i: number; revision: Revision };
/** A source; `n` is its place in the list. Sources sharing an id are
 *  given ids of their own once, as writing comes in (`prepare`). */
export type SourceRecord = { n: number; source: Source };
/** A file, folder or source that was deleted, and when. A file's body and
 *  versions are deleted with it, without a tombstone of their own. */
export type Tombstone = { deleted: string };

/** A person's goal for a document or a folder in this workspace. A folder
 *  goal names the folder by id; `path` is where it was, for one whose
 *  folder is gone or was never found. */
export type StoredTarget = {
  scope: "doc" | "folder";
  id?: string;
  path?: string;
  words: number;
  deadline?: string;
};
export type TargetsRecord = { targets: StoredTarget[] };
/** A person's own state for one document: the assistant's chat, its
 *  suggestions and translations, whether remote images may load, and
 *  whether it opens in the Markdown source. */
export type MineRecord = {
  allowRemoteImages?: boolean;
  sourceView?: boolean;
  chat: Message[];
  proposals: Proposal[];
  translations: Record<string, Record<string, Segment>>;
};
export type AssistantRecord = {
  chat: Message[];
  conversations: WritingConversation[];
  chatDrafts?: Record<string, string>;
  chatAttachments?: Record<string, string[]>;
};
/** How the app looks and behaves for this person. */
export type PrefsRecord = {
  openToLibrary: boolean;
  fontSize: number;
  appearance?: AppearanceSettings;
  writingFocus?: FocusSettings;
  keybindings?: KeybindingOverrides;
};
export type GoalsRecord = { daily?: number };
/** One writing session's words on one day; a day's words are the sum. */
export type DayRecord = { words: number };
/** The daily goal that applied on one day. */
export type GoalDayRecord = { goal: number };
/** The file open on this device. */
export type OpenRecord = { doc: string };
/** A document's link to a file on this device's disk. */
export type FileRecord = { handle?: string; hash?: string };

/** Records by key, without revisions. */
export type Records = Map<string, unknown>;
export const isTombstone = (value: unknown): value is Tombstone =>
  !!value &&
  typeof value === "object" &&
  typeof (value as Tombstone).deleted === "string" &&
  Object.keys(value).length === 1;

/** Reads records by key and lists them by prefix. */
export type Reader = {
  get(key: string): unknown;
  keys(prefix: string): string[];
};
/** A Map seen as a Reader. */
export const readMap = (map: ReadonlyMap<string, unknown>): Reader => ({
  get: (key) => map.get(key),
  keys: (prefix) => [...map.keys()].filter((k) => k.startsWith(prefix)),
});
