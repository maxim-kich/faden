import { flagOn } from "./flags";
import { loadVoice } from "./platform/voice";

/**
 * Parts of the app behind a flag that its first render needs, so they can't
 * wait for `lazy`. The page requests them just before it, and only when
 * their flag is on. The published web app's service worker still downloads
 * them in the background on the first visit, whatever the flags: it keeps
 * every built file, so all of the app works offline.
 *
 * What is here never changes once the app has rendered, so a hook from a
 * part may be called only when the part is there.
 */
export const flagged: {
  comments?: typeof import("./Comments");
  /** Only when there is something to listen with. */
  dictation?: typeof import("./ui/dictationScreen");
} = {};

/** Loads them. Null when there is nothing to wait for. */
export function loadFlagged(): Promise<void> | null {
  const parts = [
    flagOn("comments") &&
      import("./Comments").then((part) => {
        flagged.comments = part;
      }),
    flagOn("dictation") &&
      loadVoice().then(async (found) => {
        if (found) flagged.dictation = await import("./ui/dictationScreen");
      }),
  ].filter((part) => !!part);
  if (!parts.length) return null;
  // Writing matters more than a flagged part: start without it.
  return Promise.all(
    parts.map((part) => part.catch((error) => console.error(error))),
  ).then(() => {});
}
