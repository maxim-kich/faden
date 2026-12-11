// Which folders are Scrolls: those the writer switched on in a folder's
// menu, and every folder inside one of them. Folders go by path, as the
// file panel keeps them; the switches are kept with the writing, in
// `Workspace.scrollFolders`.
import { parentOf } from "../treeOrder";
import type { Workspace } from "../types";

/**
 * The switched-on folder that makes `folder` a Scroll: `folder` itself, or
 * the nearest folder above it in `marks`. Null for a plain folder.
 */
export function scrollMarkOf(
  folder: string,
  marks: readonly string[],
): string | null {
  for (let at = folder; at; at = parentOf(at))
    if (marks.includes(at)) return at;
  return null;
}

/** The nearest switched-on folder strictly above `folder`, whose switch
 *  makes it a Scroll whatever its own; null if none. */
export const scrollMarkAbove = (folder: string, marks: readonly string[]) =>
  scrollMarkOf(parentOf(folder), marks);

/** Whether `folder` opens as a Scroll. */
export const isScrollFolder = (folder: string, marks: readonly string[]) =>
  scrollMarkOf(folder, marks) !== null;

/** The workspace with these folders switched on; missing when none. */
export function withScrollFolders<W extends Pick<Workspace, "scrollFolders">>(
  w: W,
  folders: readonly string[],
): W {
  const { scrollFolders: _, ...rest } = w;
  return (
    folders.length ? { ...rest, scrollFolders: [...new Set(folders)] } : rest
  ) as W;
}

/** Switches `folder` on or off as a Scroll. */
export const setScrollFolder = (w: Workspace, folder: string, on: boolean) =>
  withScrollFolders(w, [
    ...(w.scrollFolders ?? []).filter((f) => f !== folder),
    ...(on ? [folder] : []),
  ]);
