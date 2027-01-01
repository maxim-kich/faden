// What the account's screens say when something goes wrong. Only the owner of
// Faden accepts what a writer reads.
import type { Problem } from "../../core/account/answers";

export const NO_MORE_CODES =
  "No more codes for now. Try again in about 90 minutes.";
export const CODE_OVER = "This code no longer works. Ask for a new one.";

const WORDS = {
  offline: "We can’t reach our server. Try again when you’re online.",
  failed: "That didn’t work. Try again later.",
  notKept: "This browser can’t keep you signed in. It may be a private window.",
  newer: "A newer Faden signed in here. Reload the page to update.",
  damaged: "Your sign-in on this device can’t be read.",
  oneLeft: "That isn’t the code. 1 try left.",
};
export const EIGHT_DIGITS = "The code has 8 digits.";
export const KEY_NOT_KEPT =
  "This browser can’t keep your key, so nothing was sent. It may be a private window.";
export const NOT_ADDED =
  "This browser can’t keep your keys, so this device wasn’t added. It may be a private window.";
export const SIX_DIGITS = "Type all six digits.";
export const NOT_SIGNED_OUT = "Signing out didn’t work. Try again.";

export const FAILED = WORDS.failed;
export const files = (count: number) =>
  count === 1 ? "1 file" : `${count} files`;

export const wrongCode = (left: number) =>
  left === 1 ? WORDS.oneLeft : `That isn’t the code. ${left} tries left.`;

export const wrongDigits = (left: number) =>
  `Those aren’t the digits. Check what the new device shows now. ${left === 1 ? "1 try" : `${left} tries`} left.`;

/** Under the field for the recovery key. `missing`: how many characters. */
export function keyWords({ is }: { is: string }, missing: number) {
  switch (is) {
    case "code-short":
      return missing === 1
        ? "1 character is missing."
        : `${missing} characters are missing.`;
    case "code-long":
      return missing === -1
        ? "1 character too many."
        : `${-missing} characters too many.`;
    case "code-character":
      return "A recovery key has only letters and digits, and never a U.";
    case "code-mistyped":
      return "There’s a typing mistake. Compare each group with your copy.";
    case "not-kept":
      return NOT_ADDED;
    default:
      return problemWords({ is } as Problem);
  }
}

export function problemWords({ is }: Problem) {
  switch (is) {
    case "no-answer":
      return WORDS.offline;
    case "not-kept":
      return WORDS.notKept;
    case "newer":
      return WORDS.newer;
    case "damaged":
      return WORDS.damaged;
    default:
      return WORDS.failed;
  }
}
