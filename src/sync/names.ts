// Two files of one name in one folder: links go by name, so once both are
// there, nobody can tell which one a link means. The ids decide which of them
// is renamed, so every device picks the same. The device that gave that one its
// name renames it before it takes the other in, while its links are still
// clear. Until then the others show two files of one name, which the app
// allows.
import { collision, uniqueTitle } from "../core/names";
import { rewriteDocumentLinks } from "../documentLinks";
import { derivedId } from "../id";
import type { WritingDoc } from "../types";

/**
 * A file to rename before `after` may take the place of `before`, and its new
 * title. `after` has only files whose place is known; `wasPlaced`: whether it
 * was before. `isOurs`: whether this device gave the file its name and
 * place. An empty file (`isUntouched`) always gives way.
 */
export function namesake({
  before,
  after,
  isUntouched,
  wasPlaced,
  isOurs,
}: {
  before: readonly WritingDoc[];
  after: readonly WritingDoc[];
  isUntouched: (doc: WritingDoc) => boolean;
  wasPlaced: (file: string) => boolean;
  isOurs: (file: string) => boolean;
}): { file: string; title: string } | undefined {
  const old = new Map(before.map((d) => [d.id, d]));
  const paths = new Map<string, WritingDoc[]>();
  const isEmpty = (d: WritingDoc) => !d.markdown && isUntouched(d);
  for (const d of after) {
    // The Welcome, which doesn't travel.
    if (d.markdown && isUntouched(d)) continue;
    const key = JSON.stringify([d.folder, d.title.replace(/\.md$/i, "")]);
    const same = paths.get(key.toLowerCase());
    if (same) same.push(d);
    else paths.set(key.toLowerCase(), [d]);
  }
  for (const same of [...paths.values()].filter((x) => x.length > 1))
    for (const d of same) {
      const was = old.get(d.id);
      if (!isOurs(d.id)) continue;
      const other = same.find((o) => {
        const givesWay = isEmpty(o) && isOurs(o.id);
        if (isEmpty(d) !== givesWay) return isEmpty(d);
        const there = old.get(o.id);
        // Two that the writer had already are left alone.
        const had =
          was &&
          there &&
          wasPlaced(d.id) &&
          wasPlaced(o.id) &&
          collision([there], was);
        return o.id < d.id && !had;
      });
      if (!other) continue;
      const taken = before.flatMap((o) =>
        o.folder === was?.folder ? { ...o, folder: d.folder } : [],
      );
      const title = uniqueTitle(
        [...after, ...taken],
        d.title,
        d.folder,
        (title, folder) => ({ ...d, title: title!, folder: folder! }),
      );
      return { file: d.id, title };
    }
}

/** `docs` with a file renamed and the links to it, as the app does it. One of
 *  the same name that lies beside it without a known place is no target of a
 *  link yet. The times and ids are the same each time. */
export function withTitle(
  docs: WritingDoc[],
  file: string,
  title: string,
  now: string,
): WritingDoc[] {
  const before = docs.find((d) => d.id === file)!;
  const linked = docs.filter((d) => d === before || !collision([d], before));
  const renamed = new Map(
    rewriteDocumentLinks(linked, before, { ...before, title }).map((d) => [
      d.id,
      d,
    ]),
  );
  return docs.map((old) => {
    const d = renamed.get(old.id) ?? old;
    if (d.markdown === old.markdown) return d;
    const id = derivedId("links", d.id, file, title, old.markdown);
    const had = old.revisions ?? [];
    return {
      ...d,
      // Nothing was written: it isn't the later one of two.
      updated: old.updated,
      revisions: had.some((v) => v.id === id)
        ? had
        : [
            ...had,
            { id, markdown: old.markdown, at: old.updated, captured: now },
          ],
    };
  });
}
