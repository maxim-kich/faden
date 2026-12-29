import type { Workspace, WritingDoc } from "./types";

/**
 * The writer's own order of the file tree.
 *
 * `Workspace.order` maps a folder path ("" is the top level) to the keys of
 * its children in the order the writer put them: a file by its id, a folder
 * by "/" and its name (names never hold a slash, ids never start with one).
 * Files keep their names on disk; the order is metadata saved with the
 * workspace, and so travels with backups.
 *
 * Whatever is made in, moved to or imported into a folder is written down as
 * its last child (`withNewLast`). Children without an entry, from writing
 * saved before that, follow the ordered ones: folders A–Z, then files A–Z.
 */
export type TreeOrder = Record<string, string[]>;
export type TreeChild =
  | { kind: "folder"; key: string; path: string; name: string }
  | { kind: "doc"; key: string; doc: WritingDoc };
type OrderSource = Pick<Workspace, "docs" | "folders" | "order">;

export const docKey = (id: string) => id;
export const folderKey = (path: string) => `/${path.split("/").at(-1)}`;
export const parentOf = (path: string) =>
  path.split("/").slice(0, -1).join("/");

/** Every folder the tree shows: the listed ones and those files sit in. */
export function allFolders(w: Pick<Workspace, "docs" | "folders">): string[] {
  const found = new Set(w.folders);
  for (const d of w.docs) {
    const parts = d.folder.split("/").filter(Boolean);
    parts.forEach((_, i) => found.add(parts.slice(0, i + 1).join("/")));
  }
  return [...found];
}

const byName = (a: string, b: string) => a.localeCompare(b);
// Own properties even for a folder named "__proto__".
const put = (o: TreeOrder, key: string, value: string[]) =>
  Object.defineProperty(o, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });

const savedLevel = (order: TreeOrder | undefined, parent: string) =>
  order && Object.hasOwn(order, parent) ? order[parent] : undefined;

/** The children of one folder in display order. */
export function treeChildren(
  w: OrderSource,
  parent: string,
  folders = allFolders(w),
): TreeChild[] {
  const children: TreeChild[] = [
    ...folders
      .filter((f) => f && parentOf(f) === parent)
      .sort(byName)
      .map((path) => ({
        kind: "folder" as const,
        key: folderKey(path),
        path,
        name: path.split("/").at(-1)!,
      })),
    ...w.docs
      .filter((d) => d.folder === parent)
      .sort((a, b) => byName(a.title, b.title))
      .map((doc) => ({ kind: "doc" as const, key: docKey(doc.id), doc })),
  ];
  const saved = savedLevel(w.order, parent);
  if (!saved?.length) return children;
  const rank = new Map(saved.map((key, i) => [key, i]));
  const ordered = children.filter((c) => rank.has(c.key));
  ordered.sort((a, b) => rank.get(a.key)! - rank.get(b.key)!);
  return [...ordered, ...children.filter((c) => !rank.has(c.key))];
}

/**
 * Every file in the order the tree shows it, folders depth first. Anything
 * that walks the manuscript (an export that compiles files, for one) should
 * use this so it follows the writer's order.
 */
export function treeDocs(w: OrderSource): WritingDoc[] {
  const folders = allFolders(w);
  const walk = (parent: string): WritingDoc[] =>
    treeChildren(w, parent, folders).flatMap((c) =>
      c.kind === "doc" ? [c.doc] : walk(c.path),
    );
  return walk("");
}

/** Whether a folder has an order of the writer's own. */
export function hasManualOrder(w: Pick<Workspace, "order">, parent: string) {
  return !!savedLevel(w.order, parent)?.length;
}

/**
 * Puts the child with `key` at `index` among the other children of
 * `parent` (counted without it). The whole level is written down, so
 * everything around it stays where the writer saw it.
 */
export function placeInOrder(
  w: OrderSource,
  parent: string,
  key: string,
  index: number,
): TreeOrder {
  const keys = treeChildren(w, parent)
    .map((c) => c.key)
    .filter((k) => k !== key);
  if (!treeChildren(w, parent).some((c) => c.key === key)) return w.order ?? {};
  keys.splice(Math.max(0, Math.min(index, keys.length)), 0, key);
  return { ...w.order, [parent]: keys };
}

/** The order with `parent` written down as it is shown now, so a rename in
 *  it moves nothing. */
export function keepOrder(w: OrderSource, parent: string): TreeOrder {
  return { ...w.order, [parent]: treeChildren(w, parent).map((c) => c.key) };
}

/**
 * `after` with every file and folder that `before` didn't have there as the
 * last of its folder. Several at once keep the order they are shown in.
 */
export function withNewLast<T extends OrderSource>(
  before: OrderSource,
  after: T,
): T {
  const had = new Set(allFolders(before));
  const was = new Map(before.docs.map((d) => [d.id, d.folder]));
  const folders = allFolders(after);
  const added = new Map<string, Set<string>>();
  const add = (parent: string, key: string) =>
    added.set(parent, (added.get(parent) ?? new Set()).add(key));
  for (const f of folders) if (!had.has(f)) add(parentOf(f), folderKey(f));
  for (const d of after.docs)
    if (was.get(d.id) !== d.folder) add(d.folder, docKey(d.id));
  if (!added.size) return after;
  let order = after.order ?? {};
  for (const [parent, fresh] of added) {
    const keys = treeChildren(after, parent, folders).map((c) => c.key);
    order = {
      ...order,
      [parent]: [
        ...keys.filter((k) => !fresh.has(k)),
        ...keys.filter((k) => fresh.has(k)),
      ],
    };
  }
  return { ...after, order };
}

/** Moves a child one place up (-1) or down (1); unchanged at either end. */
export function stepInOrder(
  w: OrderSource,
  parent: string,
  key: string,
  step: -1 | 1,
): TreeOrder {
  const index = treeChildren(w, parent).findIndex((c) => c.key === key);
  const to = index + step;
  if (index < 0 || to < 0 || to >= treeChildren(w, parent).length)
    return w.order ?? {};
  return placeInOrder(w, parent, key, to);
}

/**
 * The order after a folder is renamed or moved from `before` to `after`:
 * its contents keep their order, and a rename in place keeps its spot.
 */
export function moveFolderOrder(
  order: TreeOrder | undefined,
  before: string,
  after: string,
): TreeOrder {
  const remap = (path: string) =>
    path === before
      ? after
      : path.startsWith(`${before}/`)
        ? after + path.slice(before.length)
        : path;
  const next: TreeOrder = {};
  for (const [parent, keys] of Object.entries(order ?? {}))
    put(next, remap(parent), keys);
  const from = parentOf(before);
  if (from === parentOf(after) && Object.hasOwn(next, from))
    put(
      next,
      from,
      next[from].map((k) => (k === folderKey(before) ? folderKey(after) : k)),
    );
  return next;
}

/** A saved order, keeping only what is well formed: never blocks a restore. */
export function sanitizeOrder(value: unknown): TreeOrder | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const order: TreeOrder = {};
  for (const [parent, keys] of Object.entries(value))
    if (Array.isArray(keys)) {
      const clean = [
        ...new Set(
          keys.filter((k): k is string => typeof k === "string" && !!k),
        ),
      ];
      if (clean.length) put(order, parent, clean);
    }
  return Object.keys(order).length ? order : undefined;
}

/** Puts `key` just before or after `beside`, both children of `parent`. */
export function placeBeside(
  w: OrderSource,
  parent: string,
  key: string,
  beside: string,
  edge: "before" | "after",
): TreeOrder {
  const others = treeChildren(w, parent).filter((c) => c.key !== key);
  const at = others.findIndex((c) => c.key === beside);
  if (at < 0) return w.order ?? {};
  return placeInOrder(w, parent, key, edge === "before" ? at : at + 1);
}

/**
 * Where something from the folder `home` lands when dropped below `child`.
 * Below the last row of an open folder it goes after that folder, if that
 * is the level it comes from: an open folder has no lower edge of its own.
 */
export function landingBelow(
  w: OrderSource,
  child: TreeChild,
  parent: string,
  home: string,
): { child: TreeChild; parent: string } {
  let at = { child, parent };
  while (at.parent !== home) {
    const folder = at.parent;
    if (!folder || treeChildren(w, folder).at(-1)?.key !== at.child.key)
      return { child, parent };
    const above = parentOf(folder);
    const next = treeChildren(w, above).find(
      (c) => c.kind === "folder" && c.path === folder,
    );
    if (!next) return { child, parent };
    at = { child: next, parent: above };
  }
  return at;
}
