/** The storage from before records: loaded only when the move to records
 *  can't be made. */
import type { DesktopBridge } from "../desktop";
import type { Workspace } from "../types";
import { uid } from "../id";
import {
  DAMAGED,
  HISTORY_PREFIX,
  NEWER_FORMAT_SAVED,
  SAVE_ID_KEY,
  SAVED_ELSEWHERE,
  WORKSPACE_KEY,
  isNewerFormat,
  referencedRefs,
  saveId,
  transaction,
  type Snapshot,
  type StorageBackend,
} from "../historyStorage";

/**
 * IndexedDB in the browser: one key per record. Each read and each save is
 * one transaction, so another tab's save never lands in the middle of one.
 * Tabs, windows and an installed app on the same address share it.
 */
/**
 * A workspace as JSON with every object's keys in one order, so the same
 * values give the same text however they were put together. Arrays keep
 * their order.
 */
const asValue = (workspace: unknown) =>
  JSON.stringify(workspace, (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, (value as Record<string, unknown>)[k]]),
        )
      : value,
  );

export function browserBackend(): StorageBackend {
  const key = (ref: string) => HISTORY_PREFIX + ref;
  /** The save id (SAVE_ID_KEY) and the workspace (asValue) of the read the
   *  tab accepted or its last save. */
  let seen: string | undefined | typeof DAMAGED;
  let seenJson: string | undefined;
  return {
    read: () =>
      transaction<Snapshot & { id: unknown }>("readonly", (s, done, all) =>
        all([s.get(WORKSPACE_KEY), s.get(SAVE_ID_KEY)], ([workspace, id]) => {
          const refs = referencedRefs(workspace);
          all(
            refs.map((ref) => s.get(key(ref))),
            (records) =>
              done({
                workspace,
                history: new Map(refs.map((ref, i) => [ref, records[i]])),
                id,
              }),
          );
        }),
      ).then(({ id, ...snapshot }) => ({
        ...snapshot,
        accept: () => {
          seen = saveId(id);
          seenJson = asValue(snapshot.workspace);
        },
      })),
    commit: ({ workspace, put, remove, keep }) => {
      const json = asValue(workspace);
      return transaction<string | undefined>("readwrite", (s, done, all) => {
        const previous = s.get(WORKSPACE_KEY);
        const id = s.get(SAVE_ID_KEY);
        const present = keep.map(([ref]) => s.count(key(ref)));
        all([previous, id, ...present], ([saved, storedId, ...counts]) => {
          const savedId = saveId(storedId);
          // This tab may be older than the one that saved last. Checked
          // before anything is written or removed; the throw ends the
          // transaction, so no other tab can save in between.
          if (isNewerFormat(saved)) throw new Error(NEWER_FORMAT_SAVED);
          if (savedId !== seen) throw new Error(SAVED_ELSEWHERE);
          // The same workspace again (the app saves as it opens) keeps the
          // id, so a tab that only opened the writing doesn't put the others
          // behind. Any change, or a damaged id, gets a new one.
          const next =
            json === seenJson && savedId !== DAMAGED ? savedId : uid();
          if (next !== storedId) s.put(next, SAVE_ID_KEY);
          done(next);
          // A record another tab removed is written back from memory.
          keep.forEach(([ref, record], i) => {
            if (!counts[i]) s.put(record(), key(ref));
          });
          for (const [ref, record] of put) s.put(record, key(ref));
          s.put(workspace, WORKSPACE_KEY);
          // Whatever the replaced workspace named and this one doesn't is
          // no longer needed, whichever tab wrote it.
          const named = new Set(referencedRefs(workspace));
          for (const ref of new Set([...remove, ...referencedRefs(saved)]))
            if (!named.has(ref)) s.delete(key(ref));
        });
      }).then((id) => {
        seen = id;
        seenJson = json;
      });
    },
    savedElsewhere: () =>
      transaction<boolean>("readonly", (s, done, all) =>
        all([s.get(SAVE_ID_KEY)], ([id]) => done(saveId(id) !== seen)),
      ),
  };
}

/** The desktop app: workspace.json and one file per record under history/;
 *  or, when an automatic backup is newer, the newest that can be opened
 *  (versions inline). Read only when there are no records: before the move, or if
 *  the app's database was lost. */
export const desktopBackend = (
  bridge: DesktopBridge,
  validate: (value: unknown) => Workspace,
): StorageBackend => ({
  read: async () => {
    // The newest backup the move would take; past a damaged one, but never
    // past one a newer version of Faden wrote, which this one refuses.
    const backups = await bridge.newerBackups();
    const { moved } = backups.length
      ? await import("../store/prepare")
      : { moved: null };
    for (const backup of backups)
      if (isNewerFormat(backup) || moved!(backup, new Map(), validate))
        return { workspace: backup, history: new Map() };
    const { workspace, history } = await bridge.readSaved();
    return {
      workspace,
      history: new Map(
        history.map(([ref, value]) => [
          ref,
          value && typeof value === "object" && "error" in value
            ? new Error(String(value.error))
            : value,
        ]),
      ),
    };
  },
  commit: ({ workspace, put, remove }) =>
    bridge.commitWorkspace({ workspace, put, remove }),
});
