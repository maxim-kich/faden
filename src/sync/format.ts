// The form in which files, versions, the folder list and the settings travel.
// Each field has a line here: what isn't named doesn't travel, and the types
// ask for a line once the app has a new one. A new field needs a higher
// `FORMAT`: an app that doesn't know it would drop it, and with its next change
// take it away on every device.
import type { Comment, CommentAnchor, CommentReply, Revision } from "../types";
import { validComment } from "../commentAnchors";
import { validRevisions } from "../history";
import { validContent } from "../validContent";
import type { Folder, ListUnit } from "./folders";
import type { SettingsUnit } from "./settings";
import type { FileUnit, VersionUnit } from "./units";

/** A new value that `readContent` refuses today needs a higher one as well.
 *  Whoever raises it has to go on reading every earlier number: what is on the
 *  server was sent with those, and `readContent` would call it damaged. */
export const FORMAT = 1;

/** Why a unit isn't taken in: a newer app made it, and this one has to be
 *  updated first; or it isn't what any app makes. */
export class UnitError extends Error {
  constructor(readonly code: "newer-format" | "damaged") {
    super(code);
  }
}

type Check = (value: unknown) => boolean;
type Fields<T> = Record<keyof T, Check>;
const text: Check = (v) => typeof v === "string";
const flag: Check = (v) => typeof v === "boolean";
const number: Check = (v) => Number.isSafeInteger(v);
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const maybe =
  (check: Check): Check =>
  (v) =>
    v === undefined || check(v);
const listOf =
  (check: Check): Check =>
  (v) =>
    Array.isArray(v) && v.every(check);
const having =
  (fields: Record<string, Check>): Check =>
  (v) => {
    if (!object(v)) return false;
    if (Object.keys(v).some((name) => !Object.hasOwn(fields, name)))
      throw new UnitError("newer-format");
    return Object.entries(fields).every(([name, check]) => check(v[name]));
  };

const ANCHOR: Fields<CommentAnchor> = {
  text,
  prefix: text,
  suffix: text,
  offset: number,
};
const REPLY: Fields<CommentReply> = {
  id: maybe(text),
  author: text,
  text,
  created: maybe(text),
};
const COMMENT: Fields<Comment> = {
  id: text,
  quote: text,
  text,
  author: text,
  resolved: flag,
  replies: listOf(having(REPLY)),
  created: text,
  updated: text,
  anchor: having(ANCHOR),
  orphaned: maybe(flag),
};
const FILE: Fields<FileUnit> = {
  format: number,
  id: text,
  title: text,
  markdown: text,
  // The visual editor's own form: it knows what it can show.
  content: maybe(object),
  originalMarkdown: maybe(text),
  comments: listOf(having(COMMENT)),
  updated: text,
  editedOn: text,
  sends: listOf(text),
  back: maybe(number),
};
const REVISION: Fields<Revision> = {
  id: text,
  markdown: text,
  at: text,
  name: maybe(text),
  description: maybe(text),
  captured: maybe(text),
};
const VERSION: Fields<VersionUnit> = {
  format: number,
  file: text,
  revision: having(REVISION),
};
const FOLDER: Fields<Folder> = {
  id: text,
  name: text,
  parent: text,
  order: listOf(text),
  scroll: flag,
};
const LIST: Fields<ListUnit> = {
  format: number,
  folders: listOf(having(FOLDER)),
  places: listOf((v) => listOf(text)(v) && (v as unknown[]).length === 2),
  sends: listOf(text),
};
const SETTINGS: Fields<SettingsUnit> = { format: number, entries: object };

/** Only the fields with a line of their own. */
const named = <T extends object>(fields: Fields<T>, value: T): T =>
  Object.fromEntries(
    Object.keys(fields).flatMap((name) => {
      const own = value[name as keyof T];
      return own === undefined ? [] : [[name, own]];
    }),
  ) as T;
export const namedComment = (c: Comment): Comment => ({
  ...named(COMMENT, c),
  replies: c.replies.map((r) => named(REPLY, r)),
  anchor: named(ANCHOR, c.anchor),
});
export const versionUnit = (file: string, revision: Revision): VersionUnit => ({
  format: FORMAT,
  file,
  revision: named(REVISION, revision),
});

export type Content = {
  file: FileUnit;
  version: VersionUnit;
  list: ListUnit;
  settings: SettingsUnit;
};
const CONTENT = {
  file: FILE,
  version: VERSION,
  list: LIST,
  settings: SETTINGS,
};
/** What the app asks of its own writing when it opens it: with one file that
 *  isn't so, it would open none. */
const isSound: { [K in keyof Content]?: (content: Content[K]) => boolean } = {
  file: ({ id, updated, content, comments }) =>
    !!id &&
    Number.isFinite(Date.parse(updated)) &&
    (!content || (validContent(content) && content.type === "doc")) &&
    comments.every(validComment) &&
    new Set(comments.map((c) => c.id)).size === comments.length,
  version: ({ file, revision }) =>
    !!file && !!revision.id && validRevisions([revision]),
  list: ({ folders }) =>
    folders.every(({ id, name }) => !id || !/^\.{0,2}$|\//.test(name)) &&
    areInside(folders),
};
/** Whether every folder is somewhere below the top level. */
function areInside(folders: Folder[]): boolean {
  const parents = new Map(folders.map((f) => [f.id, f.parent]));
  return folders.every(({ id }) => {
    const seen = new Set<string>();
    for (; id; id = parents.get(id)!) {
      if (seen.has(id) || !parents.has(id)) return false;
      seen.add(id);
    }
    return true;
  });
}

/** The JSON of a unit, as it was opened. Throws `UnitError`, also for a field
 *  it doesn't know: then the unit must be left as it is, and nothing may be
 *  sent in its place. */
export function readContent<K extends keyof Content>(
  kind: K,
  content: unknown,
): Content[K] {
  if (!object(content) || !number(content.format))
    throw new UnitError("damaged");
  if ((content.format as number) > FORMAT) throw new UnitError("newer-format");
  if (content.format !== FORMAT || !having(CONTENT[kind])(content))
    throw new UnitError("damaged");
  const read = content as Content[K];
  if (isSound[kind]?.(read) === false) throw new UnitError("damaged");
  return read;
}
