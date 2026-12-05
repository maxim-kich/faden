// Names and paths of files and folders. No React, no screen, no platform.
import { documentPath } from "../documentLinks";
import type { WritingDoc } from "../types";

export const folderName = (path: string) => path.split("/").at(-1)!;
export const inFolder = (parent: string, name: string) =>
  parent ? `${parent}/${name}` : name;
export function folderPathsOf(path: string) {
  return path
    .split("/")
    .filter(Boolean)
    .map((_, i, parts) => parts.slice(0, i + 1).join("/"));
}
export function validFolder(path: string) {
  return (
    !path ||
    (!path.startsWith("/") &&
      !path.includes("\\") &&
      path
        .split("/")
        .every(
          (p) =>
            p.trim() === p &&
            p !== "." &&
            p !== ".." &&
            !!p &&
            !/[<>:"|?*\u0000-\u001f]/.test(p),
        ))
  );
}
export function validTitle(title: string) {
  return (
    !!title.trim() &&
    !/[\\/<>:"|?*\u0000-\u001f]/.test(title) &&
    ![".", ".."].includes(title)
  );
}
export function collision(docs: WritingDoc[], candidate: WritingDoc) {
  return docs.some(
    (d) =>
      d.id !== candidate.id &&
      documentPath(d).toLowerCase() === documentPath(candidate).toLowerCase(),
  );
}
/** Makes a new document, as `makeDoc` in workspace.ts does. */
export type MakeDoc = (
  title?: string,
  folder?: string,
  markdown?: string,
) => WritingDoc;
/** `title`, or "title 2", "title 3"… if a file in `folder` has it. */
export function uniqueTitle(
  docs: WritingDoc[],
  title: string,
  folder: string,
  makeDoc: MakeDoc,
) {
  let next = title,
    count = 2;
  while (collision(docs, { ...makeDoc(next, folder), id: "candidate" }))
    next = `${title} ${count++}`;
  return next;
}
