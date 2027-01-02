// Bringing a file back from the trash (trash.ts). Apart from it, so that it
// loads only when it is first used.
import { uid } from "../id";
import { allFolders, docKey, withNewLast } from "../treeOrder";
import type { Workspace, WritingDoc } from "../types";
import { uniqueTitle, type MakeDoc } from "./names";
import type { Session } from "./session";
import { inWriting, isTrashEntry, type Trash, type TrashEntry } from "./trash";

/** The file of `entry` as it is brought back. A version that got its name only
 *  after this entry has it in a later one of the same file (`entries`): it
 *  keeps it. Else it would count as one whose name the writer cleared, and be
 *  gone after a while, on every device. */
export function withLaterNames(
  { id, deletedAt, doc }: TrashEntry,
  entries: readonly TrashEntry[],
): WritingDoc {
  const later = entries
    .filter((e) => e.id !== id && e.doc.id === doc.id)
    .filter((e) => e.deletedAt >= deletedAt)
    .sort((a, b) => b.deletedAt - a.deletedAt);
  const revisions = doc.revisions?.map((v) => {
    if (v.name) return v;
    const last = later
      .flatMap((e) => e.doc.revisions ?? [])
      .find((x) => x.id === v.id && x.markdown === v.markdown);
    if (!last?.name) return v;
    const { name, description } = last;
    return { ...v, name, ...(description && { description }) };
  });
  return revisions?.some((v, i) => v !== doc.revisions![i])
    ? { ...doc, revisions }
    : doc;
}

/** `file` back in the writing: in its old folder, or at the top level if
 *  that is gone. It keeps its id unless a file has it (then it gets
 *  `spare`, by which its entry knows it), and its link to a
 *  file on disk unless a file has that; a name that is taken gets a number.
 *  It has its old place in the folder if the order still knows it, or comes
 *  last. */
export function withFileBack(
  w: Workspace,
  file: WritingDoc,
  makeDoc: MakeDoc,
  spare = uid(),
): { workspace: Workspace; doc: WritingDoc } {
  const folder = allFolders(w).includes(file.folder) ? file.folder : "";
  const doc: WritingDoc = {
    ...file,
    id:
      [file.id, spare].find((id) => w.docs.every((d) => d.id !== id)) ?? uid(),
    title: uniqueTitle(w.docs, file.title, folder, makeDoc),
    folder,
  };
  if (doc.fileHandle && w.docs.some((d) => d.fileHandle === doc.fileHandle)) {
    delete doc.fileHandle;
    delete doc.fileHash;
  }
  const next = { ...w, docs: [...w.docs, doc] };
  const placed =
    w.order &&
    Object.hasOwn(w.order, folder) &&
    w.order[folder].includes(docKey(doc.id));
  return { workspace: placed ? next : withNewLast(w, next), doc };
}

/**
 * Brings entry `id` back into the writing, and once that is stored takes it
 * out of the trash. `check` reads the stored file, and throws if it is damaged.
 * `stored`: all that is in the trash.
 * Throws with what to tell the writer.
 */
export async function bringBack(
  id: string,
  {
    session,
    trash,
    stored,
    check,
    makeDoc,
  }: {
    session: Session;
    trash: Trash;
    stored: () => Promise<unknown[]>;
    check: (doc: WritingDoc) => WritingDoc;
    makeDoc: MakeDoc;
  },
): Promise<WritingDoc> {
  const entry = await trash.read(id);
  if (!entry) throw new Error("That file is no longer in the trash.");
  const entries = (await stored().catch((): unknown[] => []))
    .filter(isTrashEntry)
    .flatMap((e) => {
      if (e.doc.id !== entry.doc.id) return [];
      try {
        return [{ ...e, doc: check(e.doc) }];
      } catch {
        // A damaged one says nothing of this one.
        return [];
      }
    });
  const file = withLaterNames({ ...entry, doc: check(entry.doc) }, entries);
  // The deletion itself is stored first: until then the storage still holds
  // the file as this tab knew it, and would refuse the one from the trash.
  if (!(await session.save()))
    throw new Error(
      session.saveFailure() || "Your latest changes couldn’t be saved.",
    );
  session.flush();
  const w = session.get()!;
  // Back already: pressed twice, or never deleted.
  const there = w.docs.find((d) => inWriting([d], { id, doc: file }));
  let doc = there;
  if (!doc) {
    const back = withFileBack(w, file, makeDoc, id);
    doc = back.doc;
    session.set(back.workspace);
  }
  // Not stored: it is in the writing here, and stays in the trash too.
  if (!(await session.save())) throw new Error(session.saveFailure());
  await trash.remove(id).catch(() => {});
  return doc;
}
