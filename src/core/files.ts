// File and folder edits on a workspace. No React, no screen, no platform.
// Each takes the workspace to change and returns the new one. One that can
// refuse returns `{ ok: false, error }` with the message to show, or
// `{ ok: true, ... }`: a workspace may carry any field, `error` too, so a
// refusal is never told apart by its fields alone. The screen decides which workspace
// it passes (the rendered one or the newest), shows the error, and resets
// the editor.
import { carriedComments } from "../commentAnchors";
import { rewriteDocumentLinks } from "../documentLinks";
import { limitHistory } from "../history";
import {
  allFolders,
  folderKey,
  keepOrder,
  moveFolderOrder,
  parentOf,
  placeInOrder,
  withNewLast,
} from "../treeOrder";
import type { Revision, Workspace, WritingDoc } from "../types";
import {
  collision,
  folderPathsOf,
  inFolder,
  uniqueTitle,
  validFolder,
  validTitle,
  type MakeDoc,
} from "./names";
import { FOLDER_WORDS, type FolderWords } from "./folderWords";
import { withScrollFolders } from "./scrollMarks";

export type Failed = { ok: false; error: string };

/** Changes one document; a changed history is kept within its cap. */
export function patchDoc(
  w: Workspace,
  id: string,
  update: (d: WritingDoc) => WritingDoc,
): Workspace {
  let history = false;
  const docs = w.docs.map((d) => {
    if (d.id !== id) return d;
    const next = update(d);
    history = next.revisions !== d.revisions;
    return next;
  });
  // Keep each document's history within its safety cap.
  return history ? limitHistory({ ...w, docs }) : { ...w, docs };
}

/** Adds a new document `d` as the last in `folder` and opens it. */
export function addFile(
  w: Workspace,
  d: WritingDoc,
  folder: string,
  revisions?: Revision[],
): Workspace {
  const next = withNewLast(w, {
    ...w,
    docs: [...w.docs, d],
    folders: [...new Set([...w.folders, ...folderPathsOf(folder)])],
    activeId: d.id,
  });
  // A fork's copied history has the same safety cap.
  return revisions?.length ? limitHistory(next) : next;
}

/**
 * A file renamed or moved, with the links to and from it rewritten. Renamed,
 * it keeps its place; moved, it is the last in its new folder. Null
 * when there is no such file. `update` applies it to the newest workspace:
 * the documents come from `workspace`, the folders from the one it's given.
 */
export function planRename(
  workspace: Workspace,
  id: string,
  title: string,
  folder?: string,
  words: FolderWords = FOLDER_WORDS,
):
  | null
  | Failed
  | { ok: true; unchanged: true }
  | {
      ok: true;
      unchanged: false;
      after: WritingDoc;
      update: (w: Workspace) => Workspace;
    } {
  const before = workspace.docs.find((d) => d.id === id);
  if (!before) return null;
  const after = {
    ...before,
    title: title.trim().replace(/\.md$/i, ""),
    folder: folder ?? before.folder,
  };
  if (!validTitle(after.title) || !validFolder(after.folder))
    return {
      ok: false,
      error: `Use a file name without slashes, and a relative ${words.folder} path.`,
    };
  if (collision(workspace.docs, after))
    return {
      ok: false,
      error: `A file with that name already exists in this ${words.folder}.`,
    };
  if (before.title === after.title && before.folder === after.folder)
    return { ok: true, unchanged: true };
  const docs = rewriteDocumentLinks(workspace.docs, before, after);
  // Rewritten links record versions of the files they change.
  const update = (w: Workspace) => {
    const next = {
      ...w,
      docs,
      folders: [...new Set([...w.folders, ...folderPathsOf(after.folder)])],
    };
    return limitHistory(
      after.folder === before.folder
        ? { ...next, order: keepOrder(w, after.folder) }
        : withNewLast(w, next),
    );
  };
  return { ok: true, unchanged: false, after, update };
}

/**
 * A folder renamed or moved from `before` to `value` with everything inside
 * it; links follow. Renamed, it keeps its place; moved, it is the last in
 * its new folder. `remap` turns an old folder path into its new one.
 */
export function planMoveFolder(
  workspace: Workspace,
  before: string,
  value: string,
  words: FolderWords = FOLDER_WORDS,
):
  | Failed
  | { ok: true; unchanged: true }
  | {
      ok: true;
      unchanged: false;
      workspace: Workspace;
      remap: (path: string) => string;
    } {
  if (!value || !validFolder(value) || value.startsWith(`${before}/`))
    return {
      ok: false,
      error: `Enter a valid ${words.folder} path outside this ${words.folder}.`,
    };
  if (value === before) return { ok: true, unchanged: true };
  const remap = (path: string) =>
    path === before
      ? value
      : path.startsWith(`${before}/`)
        ? value + path.slice(before.length)
        : path;
  // Also the folders only a file's path makes: the tree shows them too.
  if (
    allFolders(workspace).some(
      (f) =>
        f !== before &&
        !f.startsWith(`${before}/`) &&
        remap(f).toLowerCase() === value.toLowerCase(),
    )
  )
    return { ok: false, error: `That ${words.folder} already exists.` };
  const affected = workspace.docs.filter(
    (d) => d.folder === before || d.folder.startsWith(`${before}/`),
  );
  const moved = workspace.docs.map((d) => ({
    ...d,
    folder: remap(d.folder),
  }));
  if (moved.some((d) => collision(moved, d)))
    return {
      ok: false,
      error: "A file with that name already exists in the destination.",
    };
  let docs = workspace.docs;
  for (const item of affected) {
    const current = docs.find((d) => d.id === item.id)!;
    docs = rewriteDocumentLinks(docs, current, {
      ...current,
      folder: remap(item.folder),
    });
  }
  const from = parentOf(before);
  const renamed = parentOf(value) === from;
  const next = {
    ...workspace,
    docs,
    folders: [
      ...new Set([...workspace.folders.map(remap), ...folderPathsOf(value)]),
    ],
    order: moveFolderOrder(
      renamed ? keepOrder(workspace, from) : workspace.order,
      before,
      value,
    ),
  };
  if (!renamed) {
    const had = new Set(allFolders(workspace));
    for (const path of folderPathsOf(value))
      if (!had.has(path))
        next.order = placeInOrder(
          next,
          parentOf(path),
          folderKey(path),
          Infinity,
        );
  }
  return {
    ok: true,
    unchanged: false,
    workspace: limitHistory(
      withScrollFolders(
        next,
        // A Scroll's switch moves with it.
        (workspace.scrollFolders ?? []).map(remap),
      ),
    ),
    remap,
  };
}

/** A file read from outside, by name, folder and text. */
export type ImportEntry = {
  name: string;
  folder: string;
  markdown: string;
  file?: { handle: string; hash: string };
};

/**
 * Adds imported files to `w`, last in their folders, and opens the first.
 * `made` holds one new document per entry, made once, so building twice
 * gives the same result.
 * A desktop file already here unchanged is opened instead of added again.
 */
export function addImported(
  w: Workspace,
  input: ImportEntry[],
  made: WritingDoc[],
  makeDoc: MakeDoc,
): Workspace {
  const docs = [...w.docs],
    folders = new Set(w.folders);
  let first = "";
  input.forEach((item, index) => {
    const existing =
      item.file && docs.find((d) => d.fileHandle === item.file!.handle);
    if (existing && existing.fileHash === item.file!.hash) {
      first ||= existing.id;
      return;
    }
    const d = {
      ...made[index],
      // The same file read again keeps the notes made on it.
      ...(item.file && { comments: carriedComments(docs, item.file) }),
      title: uniqueTitle(
        docs,
        item.name + (existing ? " (from disk)" : ""),
        item.folder,
        makeDoc,
      ),
    };
    docs.push(d);
    folderPathsOf(item.folder).forEach((f) => folders.add(f));
    first ||= d.id;
  });
  return withNewLast(w, {
    ...w,
    docs,
    folders: [...folders],
    activeId: first || w.activeId,
  });
}

/** Deletes a file; the last one is replaced by an empty "Untitled". */
export function deleteFile(
  workspace: Workspace,
  id: string | undefined,
  makeDoc: MakeDoc,
): Workspace {
  const docs = workspace.docs.filter((d) => d.id !== id);
  if (!docs.length) docs.push(makeDoc("Untitled"));
  return {
    ...workspace,
    docs,
    activeId: workspace.activeId === id ? docs[0].id : workspace.activeId,
  };
}

/** Deletes an empty folder and the empty folders inside it. */
export function deleteFolder(
  workspace: Workspace,
  folder: string,
  words: FolderWords = FOLDER_WORDS,
): Failed | { ok: true; workspace: Workspace } {
  if (
    workspace.docs.some(
      (d) => d.folder === folder || d.folder.startsWith(`${folder}/`),
    )
  )
    return {
      ok: false,
      error: `Move or delete the files inside this ${words.folder} first.`,
    };
  const kept = (f: string) => f !== folder && !f.startsWith(`${folder}/`);
  return {
    ok: true,
    workspace: withScrollFolders(
      {
        ...workspace,
        folders: workspace.folders.filter(kept),
      },
      // Its Scroll switches go with it.
      (workspace.scrollFolders ?? []).filter(kept),
    ),
  };
}

/** Adds a folder named `value` as the last inside `parent`. */
export function addFolder(
  workspace: Workspace,
  parent: string,
  value: string,
  words: FolderWords = FOLDER_WORDS,
): Failed | { ok: true; workspace: Workspace } {
  // "Essays/Notes" still makes both.
  const path = inFolder(parent, value);
  if (!value || !validFolder(value))
    return { ok: false, error: `Enter a valid ${words.folder} name.` };
  if (allFolders(workspace).some((f) => f.toLowerCase() === path.toLowerCase()))
    return { ok: false, error: `That ${words.folder} already exists.` };
  return {
    ok: true,
    workspace: withNewLast(workspace, {
      ...workspace,
      folders: [...new Set([...workspace.folders, ...folderPathsOf(path)])],
    }),
  };
}
