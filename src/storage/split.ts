/** Versions kept in records of their own, which the saved workspace names
 *  in each document's `historyRef`: the storage from before records, and
 *  the desktop app. Loaded only for those. */
import { migrateRevisions, validRevisions } from "../history";
import type { Commit, HistoryRecord, StorageBackend } from "../historyStorage";
import { uid } from "../id";
import type { Revision, Workspace } from "../types";

const historyError = (title: string, problem: string) =>
  new Error(
    `The version history of “${title}” ${problem}. Download a copy of what is saved before trying again.`,
  );

/** A document's versions from its record, or an error saying what is wrong. */
function readRecord(
  doc: { id: string; title: string },
  value: unknown,
): Revision[] | undefined {
  if (value instanceof Error) throw value;
  if (value === undefined || value === null)
    throw historyError(doc.title, "is missing");
  const record = value as Partial<HistoryRecord>;
  if (
    typeof value !== "object" ||
    record.version !== 1 ||
    record.docId !== doc.id ||
    !validRevisions(record.revisions)
  )
    throw historyError(doc.title, "cannot be read");
  return record.revisions!.length
    ? migrateRevisions(record.revisions!)
    : undefined;
}

export function split(backend: StorageBackend) {
  /** The record last committed (or loaded) for each document. */
  let written = new Map<string, { ref: string; revisions: Revision[] }>();

  /**
   * Saves the workspace, writing history only for documents whose versions
   * changed since the last save. Throws when the commit fails; the next
   * save then tries everything again.
   */
  async function save(w: Workspace): Promise<void> {
    const next = new Map(written);
    const commit: Commit = { workspace: w, put: [], remove: [], keep: [] };
    const docs = w.docs.map((d) => {
      const { revisions: all, historyRef: _, ...rest } = d;
      const revisions = all?.length ? all : undefined;
      const previous = written.get(d.id);
      if (!revisions) {
        if (previous) commit.remove.push(previous.ref);
        next.delete(d.id);
        return rest;
      }
      if (previous?.revisions === revisions) {
        commit.keep.push([
          previous.ref,
          () => ({ version: 1, docId: d.id, revisions }),
        ]);
        return { ...rest, historyRef: previous.ref };
      }
      const ref = uid();
      commit.put.push([ref, { version: 1, docId: d.id, revisions }]);
      if (previous) commit.remove.push(previous.ref);
      next.set(d.id, { ref, revisions });
      return { ...rest, historyRef: ref };
    });
    const ids = new Set(w.docs.map((d) => d.id));
    for (const [id, previous] of written)
      if (!ids.has(id)) {
        commit.remove.push(previous.ref);
        next.delete(id);
      }
    await backend.commit({ ...commit, workspace: { ...w, docs } });
    written = next;
  }

  /**
   * Puts every document's versions on `w`, read from `history`. Inline
   * versions (older workspaces) move to their own records first. A record
   * the workspace names but that is missing or unreadable stops the load
   * rather than quietly dropping versions.
   */
  async function load(w: Workspace, history: Map<string, unknown>) {
    const loaded = new Map<string, { ref: string; revisions: Revision[] }>();
    let inline = false;
    for (const d of w.docs) {
      const ref = d.historyRef;
      delete d.historyRef;
      if (d.revisions !== undefined) {
        // Versions inside the workspace win: they are what it was saved with.
        inline = true;
        if (!d.revisions.length) delete d.revisions;
        continue;
      }
      if (!ref) continue;
      const revisions = readRecord(d, history.get(ref));
      if (revisions) {
        d.revisions = revisions;
        loaded.set(d.id, { ref, revisions });
      }
    }
    written = loaded;
    // If moving inline versions out fails, the saved workspace still holds
    // them all: open it, and the app's next save retries (and shows the
    // problem if it fails again).
    if (inline && !backend.inline) await save(w).catch(() => {});
  }

  return { save, load };
}

/**
 * `w` as one file with every version inline, without validating it: the
 * copy to download when it can't be opened. History that can't be read
 * stays out; `unreadableHistory` says which files it belongs to, why, and
 * which record holds it.
 */
export function recoveryCopy(w: Workspace, history: Map<string, unknown>) {
  const unreadableHistory: {
    docId: string;
    title: string;
    ref: string;
    problem: string;
  }[] = [];
  const docs = w.docs.map((d) => {
    if (!d || typeof d.historyRef !== "string" || d.revisions !== undefined)
      return d;
    const { historyRef: ref, ...rest } = d;
    try {
      const revisions = readRecord(
        { id: String(d.id), title: String(d.title) },
        history.get(ref),
      );
      return revisions ? { ...rest, revisions } : rest;
    } catch (e) {
      unreadableHistory.push({
        docId: String(d.id),
        title: String(d.title),
        ref,
        problem: (e as Error).message,
      });
      // Still named, so a restore can tell these versions are missing.
      return d;
    }
  });
  return {
    ...w,
    docs,
    ...(unreadableHistory.length ? { unreadableHistory } : {}),
  };
}
