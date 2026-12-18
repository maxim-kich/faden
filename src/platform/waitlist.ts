// Joining the waitlist: where the form goes, and who joined, kept on this
// device only. Never in the workspace, a backup or an export.
import {
  OFFLINE,
  readAnswer,
  readEntry,
  readStatus,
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

/** A new random key for one join: 32 bytes, in base64url. The server keeps
 *  only its hash. */
export function newWaitlistKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** Sends the (tidied) form, with the join's key. Never throws: no
 *  connection is an answer too. */
export async function sendToWaitlist(
  form: WaitlistForm,
  key: string,
): Promise<WaitlistAnswer> {
  let response: Response;
  try {
    response = await fetch(waitlistAddress(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...form, key }),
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

/** The least time between two questions to the server. */
export const ASK_EVERY = 60 * 1000;
let askedAt = -Infinity;

/** Asks the server whether the email of the entry joined on this device was
 *  confirmed, and keeps the answer. Only for an entry with a key and no
 *  answer yet, at most once a minute. Offline or an error changes nothing. */
export async function checkWaitlist(now = Date.now()) {
  const entry = joinedWaitlist();
  if (!entry?.key || entry.status || now - askedAt < ASK_EVERY) return;
  askedAt = now;
  let status: ReturnType<typeof readStatus>;
  try {
    const response = await fetch(`${waitlistAddress()}/status`, {
      headers: { "X-Waitlist-Key": entry.key },
      cache: "no-store",
    });
    status = readStatus(response.status, await response.json());
  } catch {
    return;
  }
  // Joined again meanwhile: that join's key decides.
  if (!status || status === "pending" || joinedWaitlist()?.key !== entry.key)
    return;
  rememberJoined({ ...entry, status });
}
