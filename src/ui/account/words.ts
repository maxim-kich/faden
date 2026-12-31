// What the account's screens say when something goes wrong. Only the owner of
// Faden accepts what a writer reads.
import type { Problem } from "../../core/account/answers";

/** Accepted. */
export const NO_MORE_CODES =
  "No more codes for now. Try again in about 90 minutes.";
export const CODE_OVER = "This code no longer works. Ask for a new one.";

/** Proposals, not accepted yet: all of them are here. So are those for an
 *  address that is missing or not complete (`emailProblem`), which are the
 *  waitlist's words. */
const OPEN = {
  offline: "We can’t reach our server. Try again when you’re online.",
  failed: "That didn’t work. Try again later.",
  notKept: "This browser can’t keep you signed in. It may be a private window.",
  newer: "A newer Faden signed in here. Reload the page to update.",
  damaged: "Your sign-in on this device can’t be read.",
  oneLeft: "That isn’t the code. 1 try left.",
};
export const EIGHT_DIGITS = "The code has 8 digits.";
export const NOT_SIGNED_OUT = "Signing out didn’t work. Try again.";

export const wrongCode = (left: number) =>
  left === 1 ? OPEN.oneLeft : `That isn’t the code. ${left} tries left.`;

export function problemWords({ is }: Problem) {
  switch (is) {
    case "no-answer":
      return OPEN.offline;
    case "not-kept":
      return OPEN.notKept;
    case "newer":
      return OPEN.newer;
    case "damaged":
      return OPEN.damaged;
    default:
      return OPEN.failed;
  }
}
