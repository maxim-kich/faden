/**
 * What must hold across records, for every workspace, person and device in a
 * store. Each problem names the records it is about, so a save that would
 * add one can be told which change caused it.
 *
 * Two kinds:
 * - Damage: a key that can't be read, a record whose shape or contents
 *   don't match its key (`recordProblem`: what the reader can't read), a
 *   folder whose id isn't its key's (so two folders never share one), a
 *   file without its body or
 *   folder, a loop of folders, a version or body without its file, a
 *   workspace without files. Converting any workspace `admit` lets in makes
 *   none; a save may add none.
 * - Names: a name that isn't a valid file or folder name, and paths that
 *   are the same but for case. The app has let some in before (an import of
 *   `Notes/` and `notes/`), so they are carried over as they are, and a
 *   save may add no new one: each problem names the name and the record,
 *   so a third file in a group, or a different bad name, is new.
 *
 * `problems` reads the file tree and the keys, never a file's text, so a
 * save can check it without reading every file; each record a save writes
 * is checked on its own by `recordProblem`.
 */
import { documentPath } from "../documentLinks";
import { folderPaths } from "./convert";
import {
  isTombstone,
  keys,
  parseKey,
  type FolderRecord,
  type NodeRecord,
  type ParsedKey,
  type Reader,
  type Scope,
} from "./records";

export type Problem = { text: string; keys: string[] };

const validName = (name: unknown) =>
  typeof name === "string" &&
  !!name.trim() &&
  !/[\\/]/.test(name) &&
  name !== "." &&
  name !== "..";
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => typeof v === "string";
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const strings = (v: unknown) => Array.isArray(v) && v.every(str);
/** Deleted, these leave a tombstone; a file's body and versions go with
 *  its node's. */
const SHARED = new Set(["node", "folder", "source"]);

/**
 * What is wrong with one record, as its key says it should be, or null.
 * A deleted file, folder or source is a tombstone.
 */
export function recordProblem(key: string, value: unknown): string | null {
  const k = parseKey(key);
  if (!k) return `bad key ${key}`;
  if (isTombstone(value)) return SHARED.has(k.kind) ? null : `${key}: deleted`;
  if (!record(value)) return `${key}: shape`;
  const v = value;
  const ok = (() => {
    switch (k.kind) {
      case "workspace":
        return (
          v.id === k.workspace &&
          num(v.generation) &&
          (v.rootOrder === undefined || strings(v.rootOrder)) &&
          (v.orphanOrder === undefined ||
            (Array.isArray(v.orphanOrder) &&
              v.orphanOrder.every(
                (o) => Array.isArray(o) && str(o[0]) && strings(o[1]),
              )))
        );
      case "settings":
        return ["context", "style", "instructions", "language"].every((f) =>
          str(v[f]),
        );
      case "prefs":
        return num(v.fontSize) && typeof v.openToLibrary === "boolean";
      case "node":
        return (
          v.id === k.ids[0] &&
          str(v.title) &&
          (v.parent === null || str(v.parent)) &&
          num(v.n)
        );
      case "folder":
        return (
          v.id === k.ids[0] &&
          str(v.name) &&
          (v.parent === null || str(v.parent)) &&
          (v.listed === null || num(v.listed)) &&
          (v.order === undefined || strings(v.order))
        );
      case "body":
        return (
          v.id === k.ids[0] &&
          str(v.markdown) &&
          str(v.updated) &&
          Array.isArray(v.comments) &&
          (v.versions === undefined || strings(v.versions))
        );
      case "version":
        return (
          v.doc === k.ids[0] &&
          num(v.i) &&
          record(v.revision) &&
          v.revision.id === k.ids[1] &&
          str(v.revision.markdown) &&
          str(v.revision.at)
        );
      case "source":
        return num(v.n) && record(v.source) && v.source.id === k.ids[0];
      case "day":
        return num(v.words);
      case "goal":
        return num(v.goal);
      case "goals":
        return v.daily === undefined || num(v.daily);
      case "targets":
        return (
          Array.isArray(v.targets) &&
          v.targets.every(
            (t) =>
              record(t) &&
              (t.scope === "doc" || t.scope === "folder") &&
              num(t.words) &&
              (str(t.id) || str(t.path)),
          )
        );
      case "assistant":
        return Array.isArray(v.chat) && Array.isArray(v.conversations);
      case "mine":
        return (
          Array.isArray(v.chat) &&
          Array.isArray(v.proposals) &&
          record(v.translations)
        );
      case "file":
        return (
          (v.handle === undefined || str(v.handle)) &&
          (v.hash === undefined || str(v.hash))
        );
      case "open":
        return str(v.doc);
      default:
        return false;
    }
  })();
  return ok ? null : `${key}: shape`;
}

/** Every problem in the file trees of `records`, all workspaces. */
export function problems(records: Reader): Problem[] {
  const found: Problem[] = [];
  const add = (text: string, ...keys: string[]) => found.push({ text, keys });
  const byWorkspace = new Map<
    string,
    {
      nodes: [string, NodeRecord | null][];
      folders: [string, FolderRecord][];
      bodies: Set<string>;
      versions: [string, ParsedKey][];
    }
  >();
  const persons = new Set<string>();
  const targets: [string, string][] = [];
  const of = (workspace: string) => {
    let p = byWorkspace.get(workspace);
    if (!p)
      byWorkspace.set(
        workspace,
        (p = { nodes: [], folders: [], bodies: new Set(), versions: [] }),
      );
    return p;
  };
  for (const key of [
    ...records.keys("faden.w."),
    ...records.keys("faden.u."),
  ]) {
    const k = parseKey(key);
    if (!k) {
      add(`bad key ${key}`, key);
      continue;
    }
    if (k.person !== undefined) persons.add(k.person);
    if (k.kind === "targets") targets.push([key, k.workspace!]);
    if (k.workspace === undefined || k.person || k.device) continue;
    const p = of(k.workspace);
    if (k.kind === "node" || k.kind === "folder" || k.kind === "workspace") {
      const v = records.get(key);
      const problem = recordProblem(key, v);
      if (problem) {
        add(problem, key);
        continue;
      }
      if (k.kind === "node")
        p.nodes.push([key, isTombstone(v) ? null : (v as NodeRecord)]);
      if (k.kind === "folder" && !isTombstone(v))
        p.folders.push([key, v as FolderRecord]);
    }
    if (k.kind === "body") p.bodies.add(key);
    if (k.kind === "version") p.versions.push([key, k]);
  }

  // Records every workspace and every person must have, as they should be.
  const required = (key: string) => {
    const problem = recordProblem(key, records.get(key));
    if (records.get(key) === undefined) add(`missing ${key}`, key);
    else if (problem) add(problem, key);
  };
  for (const workspace of byWorkspace.keys()) {
    const scope: Scope = { workspace, person: "", device: "" };
    required(keys.settings(scope));
  }
  for (const person of persons)
    required(keys.prefs({ workspace: "", person, device: "" }));
  // A folder goal names a folder the workspace has, or keeps the path it had.
  for (const [key, workspace] of targets) {
    const live = new Set(
      byWorkspace.get(workspace)?.folders.map(([, f]) => f.id) ?? [],
    );
    const value = records.get(key) as {
      targets?: { scope?: string; id?: string; path?: string }[];
    };
    if (recordProblem(key, value)) add(recordProblem(key, value)!, key);
    else if (
      value.targets!.some(
        (t) => t.scope === "folder" && t.path === undefined && !live.has(t.id!),
      )
    )
      add(`${key}: folder`, key);
  }
  for (const [workspace, p] of byWorkspace) {
    const scope: Scope = { workspace, person: "", device: "" };
    if (records.get(keys.workspace(scope)) === undefined)
      add(`missing ${keys.workspace(scope)}`, keys.workspace(scope));
    const live = new Set(p.folders.map(([, f]) => f.id));
    const paths = folderPaths(p.folders);
    const folderKeys = new Map(p.folders.map(([k, f]) => [f.id, k]));
    // Paths the same but for case, paths exactly the same, and names the
    // same but for case within one folder (so moving a file beside one
    // like it is new, even where the paths were alike already).
    const same = new Map<string, string[]>();
    const group = (
      path: string,
      key: string,
      parent: string | null,
      name: string,
    ) => {
      for (const p of [
        path.toLowerCase(),
        `exactly ${path}`,
        `in ${parent} ${name.toLowerCase()}`,
      ])
        same.set(p, [...(same.get(p) ?? []), key]);
    };
    for (const [key, f] of p.folders) {
      if (!validName(f.name))
        add(`name ${key}: ${JSON.stringify(f.name)}`, key);
      if (f.parent !== null && !live.has(f.parent))
        add(`folder ${key}: parent`, key);
      else if (!paths.has(f.id)) add(`folder ${key}: loop`, key);
      if (paths.has(f.id))
        group(`folder ${paths.get(f.id)!}`, key, f.parent, `${f.name}/`);
    }
    const docs = new Set<string>();
    for (const [key, n] of p.nodes) {
      if (!n) continue;
      docs.add(n.id);
      if (!validName(n.title))
        add(`name ${key}: ${JSON.stringify(n.title)}`, key);
      if (n.parent !== null && !paths.has(n.parent))
        add(
          `file ${key}: folder`,
          key,
          folderKeys.get(n.parent) ?? keys.folder(scope, n.parent),
        );
      const body = keys.body(scope, n.id);
      if (!p.bodies.has(body)) add(`file ${key}: body`, key, body);
      group(
        `file ${documentPath({
          title: n.title,
          folder: n.parent === null ? "" : (paths.get(n.parent) ?? ""),
        })}`,
        key,
        n.parent,
        documentPath({ title: n.title, folder: "" }),
      );
    }
    if (!docs.size)
      add(`workspace ${workspace}: no files`, ...p.nodes.map(([k]) => k));
    for (const key of p.bodies)
      if (!docs.has(parseKey(key)!.ids[0]))
        add(
          `body ${key}: no file`,
          key,
          keys.node(scope, parseKey(key)!.ids[0]),
        );
    for (const [key, k] of p.versions)
      if (!docs.has(k.ids[0]))
        add(`version ${key}: no file`, key, keys.node(scope, k.ids[0]));
    // One problem per member, so a new member is a new problem.
    for (const [path, members] of same)
      if (members.length > 1)
        for (const key of members) add(`same ${path}: ${key}`, ...members);
  }
  return found;
}

/** Problems in `after` that `before` didn't have. */
export function newProblems(before: Reader, after: Reader): Problem[] {
  const had = new Set(problems(before).map((p) => p.text));
  return problems(after).filter((p) => !had.has(p.text));
}
