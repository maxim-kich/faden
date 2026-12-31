// The folder list: folders, where each file lies, the order, and which folders
// are Scrolls. The app knows a folder by its path only, so its id is found here
// (`listHere`). Two devices' lists are joined folder by folder (`joinLists`),
// and the result is put into the writing (`withList`). Only places and names
// of folders change this way, never a text.
import { withScrollFolders } from "../core/scrollMarks";
import { allFolders, parentOf, type TreeOrder } from "../treeOrder";
import type { Workspace } from "../types";
import { FORMAT } from "./format";
import { changedOn } from "./units";

export type Folder = {
  id: string;
  name: string;
  /** The folder it is in; "" for the top level. */
  parent: string;
  /** The writer's order: a file by its id, a folder by "/" and its id. */
  order: string[];
  scroll: boolean;
};
export type FolderList = {
  /** By id. The top level is a folder too, "", without a name. */
  folders: Map<string, Folder>;
  /** The folder of each file. One that isn't here has no known place yet. */
  places: Map<string, string>;
};
/** The list as it travels. */
export type ListUnit = {
  format: number;
  folders: Folder[];
  places: [file: string, folder: string][];
  /** The ids of the last 20 sends it goes on from. */
  sends: string[];
};
export type Writing = Pick<
  Workspace,
  "docs" | "folders" | "order" | "scrollFolders"
>;

const TOP: Folder = { id: "", name: "", parent: "", order: [], scroll: false };
export const NO_LIST: FolderList = {
  folders: new Map([["", TOP]]),
  places: new Map(),
};
export const readList = (unit: ListUnit): FolderList => ({
  folders: new Map([["", TOP], ...unit.folders.map((f) => [f.id, f] as const)]),
  places: new Map(unit.places),
});
const byId = ([a]: [string, unknown], [b]: [string, unknown]) =>
  a < b ? -1 : a > b ? 1 : 0;
export const listUnit = (list: FolderList, sends: string[]): ListUnit => ({
  format: FORMAT,
  folders: [...list.folders]
    .sort(byId)
    // The fields in one order: lists are compared as text.
    .map(([id, { name, parent, order, scroll }]) => ({
      id,
      name,
      parent,
      order,
      scroll,
    })),
  places: [...list.places].sort(byId),
  sends,
});
export const sameList = (a: FolderList, b: FolderList) =>
  JSON.stringify(listUnit(a, [])) === JSON.stringify(listUnit(b, []));

const folderKey = (id: string) => `/${id}`;
const nameOf = (path: string) => path.split("/").at(-1)!;
const cleanPath = (path: string) => path.split("/").filter(Boolean).join("/");
const fold = (name: string) => name.toLowerCase();

/** `order` with what only `other` has, each after the one it follows there. */
function withMissing(
  order: readonly string[],
  other: readonly string[],
): string[] {
  const next = [...order];
  const has = new Set(order);
  other.forEach((key, i) => {
    if (has.has(key)) return;
    has.add(key);
    next.splice(i ? next.indexOf(other[i - 1]) + 1 : 0, 0, key);
  });
  return next;
}

/** Every folder of the writing, a parent before what is in it. */
function pathsOf(w: Writing): string[] {
  const paths = new Set<string>();
  for (const path of allFolders(w))
    cleanPath(path)
      .split("/")
      .forEach((_, i, parts) => paths.add(parts.slice(0, i + 1).join("/")));
  paths.delete("");
  const depth = (path: string) => path.split("/").length;
  return [...paths].sort((a, b) => depth(a) - depth(b));
}

/**
 * The id of each path. A folder is the one it was in `common` if its path is
 * the same, or if it has all that is left of one that is gone: then it was
 * renamed or moved. If that isn't clear, it is a new one: two folders are a
 * nuisance, but a wrong match would move files the writer didn't move.
 */
function recognise(
  w: Writing,
  paths: string[],
  common: FolderList,
  newId: (path: string) => string,
): Map<string, string> {
  const ids = new Map([["", ""]]);
  const taken = new Set([""]);
  const give = (path: string, id: string) => {
    ids.set(path, id);
    taken.add(id);
  };
  const byPlace = (same: (name: string) => string) => {
    const at = new Map<string, string>();
    for (const f of common.folders.values())
      if (f.id) at.set(JSON.stringify([f.parent, same(f.name)]), f.id);
    let found = false;
    for (const path of paths) {
      const parent = ids.get(parentOf(path));
      if (ids.has(path) || parent === undefined) continue;
      const id = at.get(JSON.stringify([parent, same(nameOf(path))]));
      if (id === undefined || taken.has(id)) continue;
      give(path, id);
      found = true;
    }
    return found;
  };
  const byContents = () => {
    // Where all that `common` had in a folder is now.
    const now = new Map<string, Set<string>>();
    const note = (was: string | undefined, path: string) => {
      if (was !== undefined && !taken.has(was))
        now.set(was, (now.get(was) ?? new Set()).add(path));
    };
    for (const d of w.docs) note(common.places.get(d.id), cleanPath(d.folder));
    for (const [path, id] of ids)
      if (id) note(common.folders.get(id)?.parent, parentOf(path));
    const of = new Map<string, string[]>();
    for (const [id, at] of now)
      for (const path of at) of.set(path, [...(of.get(path) ?? []), id]);
    // What is inside first: it tells where the folder around it went.
    for (const path of [...paths].reverse()) {
      const [id, ...others] = of.get(path) ?? [];
      if (ids.has(path) || !id || others.length || now.get(id)!.size > 1)
        continue;
      give(path, id);
      return true;
    }
    return false;
  };
  const exact = (name: string) => name;
  while (byPlace(exact) || byPlace(fold) || byContents());
  for (const path of paths) if (!ids.has(path)) give(path, newId(path));
  return ids;
}

/** Whether a file is gone for good, and has no place any more. */
type IsGone = (file: string) => boolean;

/**
 * The list as the writing here says it. `unlisted` files aren't in it: untouched
 * ones, and ones whose place no list has told yet. Files that are only missing
 * keep their place.
 */
export function listHere(
  w: Writing,
  common: FolderList,
  {
    isGone,
    unlisted,
    newId,
  }: {
    isGone: IsGone;
    unlisted: (file: string) => boolean;
    newId: (path: string) => string;
  },
): { list: FolderList; ids: Map<string, string> } {
  const paths = pathsOf(w);
  const ids = recognise(w, paths, common, newId);
  const here = new Set(w.docs.map((d) => d.id));
  const isAway = (file: string) => !here.has(file) && !isGone(file);
  const places = new Map(
    [...common.places].filter(([file]) => isAway(file)).sort(byId),
  );
  for (const d of w.docs)
    if (!unlisted(d.id)) places.set(d.id, ids.get(cleanPath(d.folder))!);
  const at = new Map(
    w.docs
      .filter((d) => !unlisted(d.id))
      .map((d) => [d.id, cleanPath(d.folder)]),
  );
  const orders = new Map(
    Object.entries(w.order ?? {}).map(([path, keys]) => [
      cleanPath(path),
      keys,
    ]),
  );
  const scrolls = new Set(w.scrollFolders?.map(cleanPath));
  const folders = new Map(
    ["", ...paths].map((path): [string, Folder] => {
      const id = ids.get(path)!;
      const order = (orders.get(path) ?? []).flatMap((key) => {
        if (!key.startsWith("/")) return at.get(key) === path ? [key] : [];
        const child = ids.get(path ? path + key : key.slice(1));
        return child ? [folderKey(child)] : [];
      });
      // The app drops a missing file from an order it changes.
      const had = common.folders.get(id)?.order ?? [];
      const kept = had.filter((key) => order.includes(key) || isAway(key));
      return [
        id,
        {
          id,
          name: nameOf(path),
          parent: path ? ids.get(parentOf(path))! : "",
          order: withMissing(order, kept),
          scroll: scrolls.has(path),
        },
      ];
    }),
  );
  return { list: { folders, places }, ids };
}

/** One order from two. One side's own changes stand, and the server's if both
 *  have some; what only one has comes after what it follows there. */
function joinOrder(
  common: readonly string[],
  here: readonly string[],
  there: readonly string[],
): string[] {
  const moved = (order: readonly string[]) => {
    const was = common.filter((key) => order.includes(key));
    return was.join("\n") !== order.filter((k) => was.includes(k)).join("\n");
  };
  return moved(here) && !moved(there)
    ? withMissing(here, there)
    : withMissing(there, here);
}

/** Folders that are inside each other. */
function findLoop(folders: Map<string, Folder>): string[] | undefined {
  for (const id of folders.keys()) {
    const way: string[] = [];
    let at = id;
    while (at && !way.includes(at)) {
      way.push(at);
      at = folders.get(at)?.parent ?? "";
    }
    if (at) return way.slice(way.indexOf(at));
  }
}

/**
 * One list from two, folder by folder and file by file. What one side changed
 * stands; if both changed the same, the server's does. A folder deleted on one
 * side stays if the other has something in it. `joined`: folders that became
 * another one of the same name.
 */
export function joinLists(
  common: FolderList,
  here: FolderList,
  there: FolderList,
  isGone: IsGone,
): { list: FolderList; joined: Map<string, string> } {
  const folders = new Map<string, Folder>();
  const stays = new Set<string>();
  for (const id of new Set([
    ...there.folders.keys(),
    ...here.folders.keys(),
    ...common.folders.keys(),
  ])) {
    const c = common.folders.get(id);
    const h = here.folders.get(id);
    const t = there.folders.get(id);
    const one = <K extends "name" | "parent" | "scroll">(part: K): Folder[K] =>
      changedOn(c?.[part], h![part], t![part]) === "here" ? h![part] : t![part];
    folders.set(
      id,
      h && t
        ? {
            id,
            name: one("name"),
            parent: one("parent"),
            scroll: one("scroll"),
            order: joinOrder(c?.order ?? [], h.order, t.order),
          }
        : (h ?? t ?? c)!,
    );
    if ((h && t) || !c) stays.add(id);
  }

  // A move that makes a loop is dropped: the folder stays where the server has
  // it.
  for (let loop = findLoop(folders); loop; loop = findLoop(folders)) {
    const before = (id: string) => there.folders.get(id)?.parent;
    const moved = loop.filter(
      (id) =>
        (before(id) ?? folders.get(id)!.parent) !== folders.get(id)!.parent,
    );
    for (const id of moved.length ? moved : loop)
      folders.set(id, { ...folders.get(id)!, parent: before(id) ?? "" });
  }

  const places = new Map<string, string>();
  for (const file of new Set([...there.places.keys(), ...here.places.keys()])) {
    if (isGone(file)) continue;
    const h = here.places.get(file);
    const t = there.places.get(file);
    const both = h !== undefined && t !== undefined;
    const place =
      both && changedOn(common.places.get(file), h, t) !== "here"
        ? t
        : (h ?? t)!;
    places.set(file, folders.has(place) ? place : "");
  }

  // What has something in it stays, and all around it.
  const keep = (id: string) => {
    for (let at = id; at; at = folders.get(at)?.parent ?? "") stays.add(at);
  };
  for (const id of [...stays]) keep(id);
  for (const id of places.values()) keep(id);
  for (const id of [...folders.keys()]) if (!stays.has(id)) folders.delete(id);

  const joined = joinNamesakes(folders, here, there);
  const now = (id: string) => {
    while (joined.has(id)) id = joined.get(id)!;
    return id;
  };
  for (const [file, id] of places) places.set(file, now(id));
  for (const [id, f] of folders)
    folders.set(id, {
      ...f,
      order: f.order.filter((key) =>
        key.startsWith("/")
          ? key !== "/" && folders.get(key.slice(1))?.parent === id
          : places.get(key) === id,
      ),
    });
  return {
    list: { folders, places },
    joined: new Map([...joined.keys()].map((id) => [id, now(id)])),
  };
}

/** Two folders of one name in one place become one: paths can't differ in
 *  less. The one that has the name on the server stays. */
function joinNamesakes(
  folders: Map<string, Folder>,
  here: FolderList,
  there: FolderList,
): Map<string, string> {
  const joined = new Map<string, string>();
  const alike = (a: Folder | undefined, b: Folder | undefined) =>
    !!a && !!b && a.parent === b.parent && fold(a.name) === fold(b.name);
  /** Notes and notes, which the writer has side by side already. */
  const apart = (a: Folder, b: Folder) =>
    a.name !== b.name &&
    [here, there].some((l) => alike(l.folders.get(a.id), l.folders.get(b.id)));
  const find = () => {
    const named = new Map<string, Folder[]>();
    for (const f of folders.values()) {
      if (!f.id) continue;
      const key = JSON.stringify([f.parent, fold(f.name)]);
      const others = named.get(key) ?? [];
      const other = others.find((o) => !apart(o, f));
      if (other) return [other, f];
      named.set(key, [...others, f]);
    }
  };
  for (let pair = find(); pair; pair = find()) {
    const rank = (f: Folder) =>
      alike(f, there.folders.get(f.id)) ? 0 : there.folders.has(f.id) ? 1 : 2;
    const [stays, goes] = pair.sort(
      (a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : 1),
    );
    joined.set(goes.id, stays.id);
    folders.delete(goes.id);
    folders.set(stays.id, {
      ...stays,
      order: withMissing(stays.order, goes.order),
    });
    for (const [id, f] of folders)
      if (f.parent === goes.id) folders.set(id, { ...f, parent: stays.id });
  }
  return joined;
}

/** The path of each folder, by id. */
export function pathsIn({ folders }: FolderList): Map<string, string> {
  const paths = new Map([["", ""]]);
  const pathOf = (id: string): string => {
    let path = paths.get(id);
    if (path === undefined) {
      const { parent, name } = folders.get(id)!;
      path = parent ? `${pathOf(parent)}/${name}` : name;
      paths.set(id, path);
    }
    return path;
  };
  for (const id of folders.keys()) pathOf(id);
  return paths;
}

/**
 * The writing with the folders of `list`, which came of the list `here`. `ids`:
 * the ids of the paths it had; `had`: the files it had. A file without a place
 * in `list` stays where it is, or is at the top level if that folder is gone.
 */
export function withList(
  w: Workspace,
  {
    list,
    here,
    ids,
    had,
    joined,
  }: {
    list: FolderList;
    here: FolderList;
    ids: Map<string, string>;
    had: ReadonlyMap<string, unknown>;
    joined: Map<string, string>;
  },
): Workspace {
  const paths = pathsIn(list);
  /** Where the folder of an old path is now. */
  const moved = (path: string) => {
    const id = ids.get(cleanPath(path));
    return id === undefined ? undefined : paths.get(joined.get(id) ?? id);
  };
  const docs = w.docs.map((d) => {
    const place = list.places.get(d.id);
    const folder =
      place === undefined ? (moved(d.folder) ?? "") : paths.get(place)!;
    return folder === cleanPath(d.folder) ? d : { ...d, folder };
  });
  const moves = docs.some((d, i) => d !== w.docs[i]);
  // The order the app has may lack a file that was missing.
  const isBack = docs.some((d) => list.places.has(d.id) && !had.has(d.id));
  if (sameList(list, here) && !isBack) return moves ? { ...w, docs } : w;

  const order: TreeOrder = {};
  const orders = new Map(
    Object.entries(w.order ?? {}).map(([path, keys]) => [moved(path), keys]),
  );
  const at = new Map(docs.map((d) => [d.id, d.folder]));
  for (const [id, path] of paths) {
    const keys = list.folders
      .get(id)!
      .order.map((key) =>
        key.startsWith("/") ? `/${list.folders.get(key.slice(1))!.name}` : key,
      );
    // Files that aren't in the list keep their place among the others.
    const own = (orders.get(path) ?? []).filter(
      (key) =>
        keys.includes(key) || (at.get(key) === path && !list.places.has(key)),
    );
    const all = withMissing(keys, own);
    // Own properties even for a folder named "__proto__".
    if (all.length)
      Object.defineProperty(order, path, {
        value: all,
        enumerable: true,
        writable: true,
        configurable: true,
      });
  }
  const { order: _, ...rest } = w;
  const listed = w.folders.flatMap((path) => moved(path) || []);
  return withScrollFolders(
    {
      ...rest,
      docs,
      folders: [...new Set([...listed, ...paths.values()])].filter(Boolean),
      ...(Object.keys(order).length ? { order } : {}),
    },
    [...list.folders.values()]
      .filter((f) => f.scroll)
      .map((f) => paths.get(f.id)!),
  );
}
