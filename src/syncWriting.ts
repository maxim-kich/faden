// What sync is given of the writing: it reads and changes it here, and nowhere
// else.
import { version as desktopVersion } from "../package.json";
import type { Session } from "./core/session";
import { setSparedVersions, versionRetention } from "./history";
import { uid } from "./id";
import { markdownEquivalent } from "./markdownPolicy";
import { onRead, pageHere, tellOtherTabs } from "./platform/otherTabs";
import {
  discardRestoreCopy,
  hasBatch,
  keepRestoreCopy,
  markRestoreCopyKept,
  newerSaved,
  newRestoreCopyId,
  outOfSpace,
  pruneRestoreCopies,
  saveWith,
} from "./platform/storage";
import { keepSending } from "./platform/sync/driver";
import { keepTelling } from "./platform/sync/news";
import { answerWith, tellNews } from "./syncNews";
import { onDevice } from "./core/account/answers";
import { hasNotes } from "./platform/syncHere";
import { freeTexts } from "./platform/sync/notes";
import { keepAll, removeOnly, storedInTrash, trash } from "./platform/trash";
import { deletedFiles, isTrace } from "./core/trashTrace";
import { convertedMarkdown } from "./richExtensions";
import { changesPage } from "./syncPage";
import { makeDoc } from "./workspace";

declare const __WEB_VERSION__: string;
const version =
  typeof __WEB_VERSION__ === "string" ? __WEB_VERSION__ : desktopVersion;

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
  const { quiet, isUnsaved, write, stop } = changesPage({
    session,
    page: pageHere,
    newer: newerSaved,
  });
  const onSaved = (tell: () => void) =>
    session.onSave(({ kind }) => {
      if (kind === "saved") tell();
    });
  const stopSending = keepSending({
    isBehind: async () => !!(await newerSaved()),
    stored: session.stored,
    trash: async () => deletedFiles(await storedInTrash()),
    forgetTrace: (id) => removeOnly(id, isTrace),
    newId: uid,
    now: Date.now,
    onSaved,
    days: versionRetention,
    spare: setSparedVersions,
    onRead,
    taking: {
      quiet,
      isUnsaved,
      hasBatch: async (set, id) => {
        const has = await hasBatch(set, id);
        // To the others it is as if this tab had saved.
        if (id && has === false) tellOtherTabs();
        return has;
      },
      write: (before, after, batch, deleted) =>
        write(
          before,
          after,
          batch,
          new Map([...deleted].map(([id, name]) => [id, onDevice(name)])),
        ),
      trash: { keep: keepAll, remove: trash.remove },
      copies: {
        newId: newRestoreCopyId,
        keep: keepRestoreCopy,
        count: (id) => markRestoreCopyKept(id).then(pruneRestoreCopies),
        drop: discardRestoreCopy,
      },
      // Only by what is kept: every device has to say the same.
      nameOf: (kept) =>
        kept.why === "original text"
          ? { name: "Original" }
          : {
              name: `From ${kept.device.split(",")[0]}`,
              description: "Changed on both devices",
            },
      isKept: (markdown) =>
        markdownEquivalent(markdown, convertedMarkdown(markdown)),
      blank: () => makeDoc("Untitled"),
      version,
    },
  });
  const news = keepTelling(
    {
      stored: session.stored,
      onSaved,
      now: Date.now,
      newCopyId: newRestoreCopyId,
    },
    tellNews,
  );
  answerWith(news.answers);
  return () => {
    news.stop();
    answerWith();
    tellNews(null);
    stop();
    stopSending();
  };
}
