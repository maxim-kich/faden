// Whether sync ever noted anything on this device: all that a start with
// accounts loads of sync, and each restore.

/** Its name: ./sync/notes.ts, which loads only once it is needed. */
const NOTES: typeof import("./sync/notes").SYNC_DATABASE = "faden-sync";
/** Opens no database, and a browser that can't tell says `unsure`. */
export async function hasNotes(unsure: boolean) {
  const all = await indexedDB.databases?.().catch(() => null);
  return all ? all.some(({ name }) => name === NOTES) : unsure;
}
