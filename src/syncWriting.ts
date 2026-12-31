// What sync is given of the writing: it reads it here, and nowhere else.
import type { Session } from "./core/session";
import { setSparedVersions, versionRetention } from "./history";
import { uid } from "./id";
import { newerSaved, outOfSpace, saveWith } from "./platform/storage";
import { keepSending } from "./platform/sync/driver";
import { hasNotes } from "./platform/sync/here";
import { freeTexts } from "./platform/sync/notes";
import { storedInTrash, trash } from "./platform/trash";
import { deletedFiles } from "./core/trashTrace";

/** Sync's texts give way to the writing. Whether there were any, as far as the
 *  browser says so soon: a save waits for it. */
const makeRoom = () =>
  Promise.race([
    hasNotes(true)
      .then((has) => has && freeTexts())
      .catch(() => false),
    new Promise<false>((done) => setTimeout(done, 3000, false)),
  ]);

export function syncWriting(session: Session) {
  saveWith((save) => async (workspace) => {
    try {
      await save(workspace);
    } catch (error) {
      if (!outOfSpace(error) || !(await makeRoom())) throw error;
      // After a save that failed, Firefox may refuse the next one too.
      await save(workspace).catch(() => save(workspace));
    }
  });
  return keepSending({
    isBehind: async () => !!(await newerSaved()),
    stored: session.stored,
    trash: async () => deletedFiles(await storedInTrash()),
    forgetTrace: trash.remove,
    newId: uid,
    now: Date.now,
    onSaved: (tell) =>
      session.onSave(({ kind }) => {
        if (kind === "saved") tell();
      }),
    days: versionRetention,
    spare: setSparedVersions,
  });
}
