// Settings → AI's switch, on this device: whether AI proofreading is on.
// Off, the app shows no proofread button and Settings → AI shows only the
// switch. Kept in localStorage beside the providers (ai.ts), never in the
// writing's settings, and small, so the first load can read it without
// loading ai.ts.
//
// Stored as "on" or "off". Until the writer uses the switch nothing is
// stored, and it reads as off, unless this device has anything of
// Settings → AI from before the switch came (a key, a provider, a model):
// a writer who already set AI up keeps it.

// New name: see tests/kept-names.test.js.
export const AI_ON_KEY = "faden.ai.on";

const listeners = new Set<() => void>();
// The choice this tab made, when storage refused to keep it: it counts
// until the page closes.
let refused: boolean | null = null;

function setUpBefore() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (name?.startsWith("faden.ai.") && name !== AI_ON_KEY) return true;
    }
  } catch {
    // Unreadable storage: nothing from before.
  }
  return false;
}

/** Whether AI proofreading is on, on this device. */
export function aiOn(): boolean {
  if (refused !== null) return refused;
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(AI_ON_KEY);
  } catch {
    return false;
  }
  return stored === "on" ? true : stored === "off" ? false : setUpBefore();
}

/** Whether storage refused to keep the last choice: the screen says so. */
export const aiOnUnsaved = () => refused !== null;

/** Turns AI proofreading on or off. A save storage refuses still counts
 *  here until the page closes, and aiOnUnsaved says so. */
export function setAiOn(on: boolean) {
  try {
    localStorage.setItem(AI_ON_KEY, on ? "on" : "off");
    refused = null;
  } catch {
    refused = on;
  }
  listeners.forEach((notify) => notify());
}

let listening = false;
/** Calls `notify` when the switch changes, in this tab or another. */
export function subscribeAiOn(notify: () => void) {
  if (!listening && typeof addEventListener === "function") {
    listening = true;
    addEventListener("storage", (event: StorageEvent) => {
      if (event.key !== null && !event.key.startsWith("faden.ai.")) return;
      if (event.key === AI_ON_KEY) refused = null;
      listeners.forEach((n) => n());
    });
  }
  listeners.add(notify);
  return () => void listeners.delete(notify);
}
