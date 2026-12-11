/**
 * A workspace (format 1: what the app holds in memory and what backups
 * hold) as records, and records as a workspace. The one converter for the
 * move to records, for backups made before it, and for each save after.
 *
 * Nothing the current app accepts is lost: `toV1(fromV1(w))` is `w`,
 * but for what the app never shows (a field set to undefined, this
 * session's running count, empty lists, folders listed twice or as "", the
 * folder ids a backup carries). A workspace it can't convert whole is
 * refused before any record is made.
 */
import type { Workspace, WritingDoc } from "../types";
import { derivedId } from "../id";
import { allFolders, parentOf } from "../treeOrder";
import {
  isTombstone,
  parseKey,
  keys,
  prefixes,
  type AssistantRecord,
  type BodyRecord,
  type DayRecord,
  type GoalDayRecord,
  type FileRecord,
  type FolderRecord,
  type GoalsRecord,
  type MineRecord,
  type NodeRecord,
  type OpenRecord,
  type PrefsRecord,
  type WorkspaceRecord,
  type Reader,
  type Records,
  type Scope,
  type SettingsRecord,
  type SourceRecord,
  type StoredTarget,
  type TargetsRecord,
  type VersionRecord,
} from "./records";

// `scrollFolders` is left out on purpose: it is saved in the workspace
// record's `extra`, which versions from before it keep as they save.
const WORKSPACE_FIELDS = new Set([
  "id",
  "folderIds",
  "version",
  "docs",
  "folders",
  "order",
  "sources",
  "settings",
  "activeId",
  "chat",
  "conversations",
  "chatDrafts",
  "chatAttachments",
  "goals",
]);
const SETTINGS_FIELDS = {
  workspace: [
    "context",
    "style",
    "instructions",
    "language",
    "keepVersionsDays",
  ],
  person: [
    "openToLibrary",
    "fontSize",
    "appearance",
    "writingFocus",
    "keybindings",
    "scrolls",
  ],
};
const BODY_FIELDS = [
  "markdown",
  "content",
  "originalMarkdown",
  "sourceOnlyReason",
  "sourceAnchors",
  "updated",
  "comments",
] as const;
const MINE_FIELDS = ["allowRemoteImages", "chat", "proposals", "translations"];
const DOC_FIELDS = new Set([
  "id",
  // Versions stored elsewhere: those inline win, as when the app reads it.
  "historyRef",
  "title",
  "folder",
  "revisions",
  "fileHandle",
  "fileHash",
  ...BODY_FIELDS,
  ...MINE_FIELDS,
]);

/** The fields of `value` named in `names` that are set. */
const pick = (value: object, names: readonly string[]) =>
  Object.fromEntries(
    names
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => [k, (value as Record<string, unknown>)[k]]),
  );
/** The fields of `value` not in `known`, or undefined if none. */
function extraOf(value: object, known: Set<string>) {
  const extra = Object.fromEntries(
    Object.entries(value).filter(([k, v]) => !known.has(k) && v !== undefined),
  );
  return Object.keys(extra).length ? extra : undefined;
}
const withExtra = <T extends object>(
  record: T,
  extra: Record<string, unknown> | undefined,
): T => (extra ? { ...record, extra } : record);

/**
 * A value as one text whatever order its fields were written in: object
 * keys sorted at every level, arrays in their order. Every id made from
 * contents is made from this.
 */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, (v as Record<string, unknown>)[k]]),
        )
      : v,
  );
}

/** The id a folder known only by its path is given in a workspace. */
export const legacyFolderId = (workspace: string, path: string) =>
  derivedId("folder", workspace, path);

/** Every folder a workspace has: listed ones, those files are in, and
 *  their parents. */
function everyFolder(w: Pick<Workspace, "docs" | "folders">): Set<string> {
  const paths = new Set<string>();
  for (const path of [...w.folders, ...allFolders(w)].filter(Boolean))
    path
      .split("/")
      .forEach((_, i, parts) => paths.add(parts.slice(0, i + 1).join("/")));
  return paths;
}

export type FromV1Options = {
  /**
   * Folder ids already given; by default those the writing carries (a
   * backup made from records does, `backupOf`). A folder path without one
   * gets the id the path gives in the workspace the writing came from
   * (`legacyFolderId`): the same every time the same writing is converted,
   * never one of the workspace it is restored to.
   */
  folderIds?: ReadonlyMap<string, string>;
  /**
   * The records last stored for this scope. Each document, listed folder
   * and version keeps its place there (`n`, `listed`, `i`) as long as that
   * keeps the order, so a save rewrites only what changed.
   */
  stored?: Reader;
  /** The writing session whose day counts these are: one per tab. */
  session?: string;
};

/** Places for items in their order: each keeps the place it had while
 *  that keeps the order, otherwise it takes the next. */
function places(
  ids: string[],
  had: (id: string) => number | undefined,
): Map<string, number> {
  const out = new Map<string, number>();
  let last = -1;
  for (const id of ids) {
    const place = had(id);
    last = place !== undefined && place > last ? place : last + 1;
    out.set(id, last);
  }
  return out;
}

/**
 * The records of a workspace, for `scope`. Its documents must carry their
 * versions inline (`revisions`), as in memory and in backups: one that
 * names versions stored elsewhere (`historyRef`) is refused, since they
 * would be lost.
 */
export function fromV1(
  w: Workspace,
  scope: Scope,
  options: FromV1Options = {},
): { records: Records; folderIds: Map<string, string> } {
  for (const d of w.docs)
    if (
      (d as { historyRef?: unknown }).historyRef !== undefined &&
      d.revisions === undefined
    )
      throw new Error(
        `The version history of “${d.title}” isn't here, so this writing can't be moved whole.`,
      );
  const records: Records = new Map();

  // Folders: every path the tree knows, and the parents of listed ones.
  const listedAt = new Map<string, number>();
  w.folders.forEach((f) => {
    if (f && !listedAt.has(f)) listedAt.set(f, listedAt.size);
  });
  const paths = everyFolder(w);
  const folderIds = new Map<string, string>();
  const carried = (w as { folderIds?: unknown }).folderIds;
  const given = new Map<string, string>(
    carried && typeof carried === "object"
      ? Object.entries(carried).filter(
          (e): e is [string, string] => typeof e[1] === "string",
        )
      : [],
  );
  const idOf = (path: string) => {
    let id = folderIds.get(path);
    if (!id) {
      id =
        options.folderIds?.get(path) ??
        given.get(path) ??
        legacyFolderId(w.id ?? scope.workspace, path);
      folderIds.set(path, id);
    }
    return id;
  };
  // Two folders can't be one: a mapping that gives two paths one id is
  // refused before any record is made.
  const owner = new Map<string, string>();
  for (const path of paths) {
    const id = idOf(path);
    if (owner.has(id))
      throw new Error(
        `The folders “${owner.get(id)}” and “${path}” are given one id, so this writing can't be moved whole.`,
      );
    owner.set(id, path);
  }
  const had = <T>(key: string) => options.stored?.get(key) as T | undefined;
  const listed = places([...listedAt.keys()].map(idOf), (id) => {
    const place = had<FolderRecord>(keys.folder(scope, id))?.listed;
    return typeof place === "number" ? place : undefined;
  });
  const folders = new Map<string, FolderRecord>();
  for (const path of paths) {
    const parent = parentOf(path);
    folders.set(path, {
      id: idOf(path),
      name: path.split("/").at(-1)!,
      parent: parent ? idOf(parent) : null,
      listed: listedAt.has(path) ? listed.get(idOf(path))! : null,
    });
  }

  // Order, as the app keeps it: per folder, by path.
  const root: WorkspaceRecord = withExtra(
    { id: scope.workspace, generation: 0 },
    extraOf(w, WORKSPACE_FIELDS),
  );
  for (const [parent, order] of Object.entries(w.order ?? {})) {
    if (!parent) root.rootOrder = order;
    else if (folders.has(parent))
      folders.set(parent, { ...folders.get(parent)!, order });
    else (root.orphanOrder ??= []).push([parent, order]);
  }
  records.set(keys.workspace(scope), root);
  for (const f of folders.values()) records.set(keys.folder(scope, f.id), f);

  // Documents.
  const n = places(
    w.docs.map((d) => d.id),
    (id) => had<NodeRecord>(keys.node(scope, id))?.n,
  );
  for (const d of w.docs)
    for (const [key, value] of docRecords(
      scope,
      d,
      d.folder ? idOf(d.folder) : null,
      n.get(d.id)!,
      (id) => had<VersionRecord>(keys.version(scope, d.id, id))?.i,
    ))
      records.set(key, value);
  records.set(keys.open(scope), { doc: w.activeId } satisfies OpenRecord);

  // Sources, by their ids (`prepare` gives each its own).
  w.sources.forEach((source, n) => {
    const key = keys.source(scope, source.id);
    if (records.has(key))
      throw new Error(
        `Two sources share the id “${source.id}”; prepare the writing first.`,
      );
    records.set(key, { n, source } satisfies SourceRecord);
  });

  // Settings: the workspace's, and the person's own.
  const known = new Set([
    ...SETTINGS_FIELDS.workspace,
    ...SETTINGS_FIELDS.person,
  ]);
  records.set(
    keys.settings(scope),
    withExtra(
      pick(w.settings, SETTINGS_FIELDS.workspace) as SettingsRecord,
      extraOf(w.settings, known),
    ),
  );
  records.set(
    keys.prefs(scope),
    pick(w.settings, SETTINGS_FIELDS.person) as PrefsRecord,
  );

  // Goals: the daily goal and days are the person's; targets are theirs
  // in this workspace, a folder's by the folder's id.
  records.set(keys.goals(scope), pick(w.goals ?? {}, ["daily"]) as GoalsRecord);
  if (w.goals?.targets)
    records.set(keys.targets(scope), {
      targets: w.goals.targets.map((t): StoredTarget => {
        if (t.scope === "doc") return t;
        const { id: path, ...rest } = t;
        return folderIds.has(path)
          ? { ...rest, id: folderIds.get(path)!, path }
          : { ...rest, path };
      }),
    } satisfies TargetsRecord);
  for (const [date, day] of Object.entries(w.goals?.days ?? {})) {
    // Counted as one session per workspace, so two workspaces' days add up,
    // or as the session given.
    records.set(
      keys.day(scope, date, options.session ?? `legacy.${scope.workspace}`),
      {
        words: day.words,
      } satisfies DayRecord,
    );
    if (day.goal !== undefined)
      records.set(keys.goal(scope, date), {
        goal: day.goal,
      } satisfies GoalDayRecord);
  }

  records.set(
    keys.assistant(scope),
    pick(w, [
      "chat",
      "conversations",
      "chatDrafts",
      "chatAttachments",
    ]) as AssistantRecord,
  );
  return { records, folderIds };
}

/** A document's records: its place, body, the person's own state,
 *  versions, and its link to a file on this device. */
export function docRecords(
  scope: Scope,
  d: WritingDoc,
  parent: string | null,
  n: number,
  hadVersion: (id: string) => number | undefined = () => undefined,
): [string, unknown][] {
  const out: [string, unknown][] = [
    [
      keys.node(scope, d.id),
      { id: d.id, title: d.title, parent, n } satisfies NodeRecord,
    ],
    [
      keys.body(scope, d.id),
      {
        ...bodyOf(d),
        ...(d.revisions?.length
          ? { versions: d.revisions.map((r) => r.id) }
          : {}),
      },
    ],
    [keys.mine(scope, d.id), pick(d, MINE_FIELDS) as MineRecord],
  ];
  const revisions = d.revisions ?? [];
  const i = places(
    revisions.map((r) => r.id),
    hadVersion,
  );
  for (const revision of revisions)
    out.push([
      keys.version(scope, d.id, revision.id),
      { doc: d.id, i: i.get(revision.id)!, revision } satisfies VersionRecord,
    ]);
  if (d.fileHandle !== undefined || d.fileHash !== undefined)
    out.push([
      keys.file(scope, d.id),
      {
        ...(d.fileHandle !== undefined ? { handle: d.fileHandle } : {}),
        ...(d.fileHash !== undefined ? { hash: d.fileHash } : {}),
      } satisfies FileRecord,
    ]);
  return out;
}

/** A document's body record. */
export function bodyOf(d: WritingDoc): BodyRecord {
  return withExtra(
    { id: d.id, ...pick(d, BODY_FIELDS) } as BodyRecord,
    extraOf(d, DOC_FIELDS),
  );
}

/** The path of every live folder, by id. A folder whose parent is missing
 *  or makes a loop has none. */
export function folderPaths(
  folders: Iterable<readonly [string, FolderRecord]>,
): Map<string, string> {
  const byId = new Map<string, FolderRecord>();
  for (const [, f] of folders) byId.set(f.id, f);
  const paths = new Map<string, string>();
  const resolve = (id: string, seen: Set<string>): string | null => {
    if (paths.has(id)) return paths.get(id)!;
    const f = byId.get(id);
    if (!f || seen.has(id)) return null;
    seen.add(id);
    const parent = f.parent === null ? "" : resolve(f.parent, seen);
    if (parent === null) return null;
    const path = parent ? `${parent}/${f.name}` : f.name;
    paths.set(id, path);
    return path;
  };
  for (const id of byId.keys()) resolve(id, new Set());
  return paths;
}

/** Live records under `prefix`, each with its key. */
export function liveUnder<T>(records: Reader, prefix: string): [string, T][] {
  return records
    .keys(prefix)
    .map((k) => [k, records.get(k)] as [string, unknown])
    .filter(([, v]) => v !== undefined && !isTombstone(v)) as [string, T][];
}

/** Versions in the order they were stored; two at one place by id. No
 *  time is read, so the order never depends on where it is opened. */
export const versionOrder = (a: VersionRecord, b: VersionRecord) =>
  a.i - b.i ||
  (a.revision.id < b.revision.id ? -1 : a.revision.id > b.revision.id ? 1 : 0);

/** One document of the workspace, from its records. */
function docOf(
  node: NodeRecord,
  folder: string,
  body: BodyRecord,
  mine: MineRecord | undefined,
  versions: VersionRecord[],
  file: FileRecord | undefined,
): WritingDoc {
  const { id: _, versions: __, extra, ...fields } = body;
  const revisions = [...versions].sort(versionOrder).map((v) => v.revision);
  return {
    ...extra,
    id: node.id,
    title: node.title,
    folder,
    ...fields,
    chat: [],
    proposals: [],
    translations: {},
    ...mine,
    ...(revisions.length ? { revisions } : {}),
    ...(file?.handle !== undefined ? { fileHandle: file.handle } : {}),
    ...(file?.hash !== undefined ? { fileHash: file.hash } : {}),
  } as WritingDoc;
}

/**
 * The workspace the records of `scope` make, with every document's versions
 * inline, and the id of each folder path. Deleted things are left out.
 */
export function toV1(
  records: Reader,
  scope: Scope,
): { workspace: Workspace; folderIds: Map<string, string> } {
  const folders = liveUnder<FolderRecord>(records, prefixes.folder(scope));
  const paths = folderPaths(folders);
  const folderIds = new Map([...paths].map(([id, path]) => [path, id]));
  const root = records.get(keys.workspace(scope)) as WorkspaceRecord;

  const versions = new Map<string, VersionRecord[]>();
  for (const [, v] of liveUnder<VersionRecord>(
    records,
    prefixes.versions(scope),
  ))
    versions.set(v.doc, [...(versions.get(v.doc) ?? []), v]);
  const nodes = liveUnder<NodeRecord>(records, prefixes.node(scope))
    .map(([, n]) => n)
    .sort((a, b) => a.n - b.n || (a.id < b.id ? -1 : 1));
  const docs = nodes.map((node) =>
    docOf(
      node,
      node.parent === null ? "" : (paths.get(node.parent) ?? ""),
      records.get(keys.body(scope, node.id)) as BodyRecord,
      records.get(keys.mine(scope, node.id)) as MineRecord | undefined,
      versions.get(node.id) ?? [],
      records.get(keys.file(scope, node.id)) as FileRecord | undefined,
    ),
  );

  const order: Record<string, string[]> = {};
  const put = (path: string, keys: string[]) =>
    Object.defineProperty(order, path, {
      value: keys,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  if (root.rootOrder) put("", root.rootOrder);
  for (const [, f] of folders)
    if (f.order && paths.has(f.id)) put(paths.get(f.id)!, f.order);
  for (const [path, keys] of root.orphanOrder ?? [])
    if (!Object.hasOwn(order, path)) put(path, keys);

  const settings = records.get(keys.settings(scope)) as SettingsRecord;
  const { extra: settingsExtra, ...sharedSettings } = settings;
  const prefs = records.get(keys.prefs(scope)) as PrefsRecord;
  const goals = (records.get(keys.goals(scope)) as GoalsRecord) ?? {};
  const targets = (
    records.get(keys.targets(scope)) as TargetsRecord | undefined
  )?.targets.map((t) => {
    if (t.scope === "doc") return t;
    const { id, path, ...rest } = t;
    return { ...rest, id: (id && paths.get(id)) ?? path! };
  });
  // A day's words are the sum of its sessions'; its goal, its own record.
  const days: Record<string, { words: number; goal?: number }> = {};
  for (const [k, day] of liveUnder<DayRecord>(records, prefixes.day(scope))) {
    const date = parseKey(k)!.ids[0];
    days[date] = { words: (days[date]?.words ?? 0) + day.words };
  }
  for (const [k, g] of liveUnder<GoalDayRecord>(
    records,
    prefixes.goal(scope),
  )) {
    const date = parseKey(k)!.ids[0];
    if (days[date]) days[date].goal = g.goal;
  }
  const assistant = records.get(keys.assistant(scope)) as AssistantRecord;
  const sources = liveUnder<SourceRecord>(records, prefixes.source(scope))
    .map(([, s]) => s)
    .sort((a, b) => a.n - b.n)
    .map((s) => s.source);
  const open = records.get(keys.open(scope)) as OpenRecord | undefined;

  const hasGoals =
    goals.daily !== undefined || !!targets || Object.keys(days).length > 0;
  const workspace = {
    ...root.extra,
    version: 1,
    id: root.id,
    docs,
    folders: folders
      .filter(([, f]) => f.listed !== null && paths.has(f.id))
      .sort(([, a], [, b]) => a.listed! - b.listed! || (a.id < b.id ? -1 : 1))
      .map(([, f]) => paths.get(f.id)!),
    ...(Object.keys(order).length ? { order } : {}),
    sources,
    settings: { ...settingsExtra, ...sharedSettings, ...prefs },
    activeId: docs.some((d) => d.id === open?.doc)
      ? open!.doc
      : (docs[0]?.id ?? ""),
    ...assistant,
    ...(hasGoals
      ? {
          goals: {
            ...goals,
            ...(targets ? { targets } : {}),
            ...(Object.keys(days).length ? { days } : {}),
          },
        }
      : {}),
  } as Workspace;
  return { workspace, folderIds };
}

/** A backup from records: the workspace, carrying its folder ids, so that
 *  restoring it changes none. */
export function backupOf(records: Reader, scope: Scope): Workspace {
  const { workspace, folderIds } = toV1(records, scope);
  return {
    ...workspace,
    folderIds: Object.fromEntries(folderIds),
  } as Workspace;
}
