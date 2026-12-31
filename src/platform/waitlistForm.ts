// Joining the waitlist. Loads with its window.
import {
  OFFLINE,
  readAnswer,
  type WaitlistAnswer,
  type WaitlistForm,
} from "../core/waitlistForm";
import { waitlistAddress } from "./waitlist";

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
