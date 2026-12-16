// Joining the waitlist: where the form goes, and who joined, kept on this
// device only. Never in the workspace, a backup or an export.
import {
  OFFLINE,
  readAnswer,
  readEntry,
  type WaitlistAnswer,
  type WaitlistEntry,
  type WaitlistForm,
} from "../core/waitlist";
import { desktop } from "../desktop";

// New name: see tests/kept-names.test.js.
export const WAITLIST_KEY = "faden.waitlist";

/** The desktop app's page is faden://app, so it sends to the live web app;
 *  the web app sends to its own server, so staging and previews reach
 *  theirs. */
export const WAITLIST_ADDRESS = "https://writer.fdn.md/api/waitlist";
export const waitlistAddress = () =>
  desktop ? WAITLIST_ADDRESS : "/api/waitlist";

/** Sends the (tidied) form. Never throws: no connection is an answer too. */
export async function sendToWaitlist(
  form: WaitlistForm,
): Promise<WaitlistAnswer> {
  let response: Response;
  try {
    response = await fetch(waitlistAddress(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(form),
    });
  } catch {
    return { kind: "problem", message: OFFLINE };
  }
  const body: unknown = await response.json().catch(() => null);
  return readAnswer(response.status, body);
}

let joined: WaitlistEntry | null | undefined;
const listeners = new Set<() => void>();

/** Who joined on this device, or null. */
export function joinedWaitlist(): WaitlistEntry | null {
  if (joined === undefined) {
    try {
      joined = readEntry(
        JSON.parse(localStorage.getItem(WAITLIST_KEY) ?? "null"),
      );
    } catch {
      joined = null;
    }
  }
  return joined;
}

export function onWaitlistChange(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Remembers who joined. False when this device wouldn't keep it (a
 *  private window, say): it holds until the page closes. */
export function rememberJoined(entry: WaitlistEntry): boolean {
  joined = entry;
  for (const listener of listeners) listener();
  try {
    localStorage.setItem(WAITLIST_KEY, JSON.stringify(entry));
    return true;
  } catch {
    return false;
  }
}
