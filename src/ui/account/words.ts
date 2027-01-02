// What the account's screens say when something goes wrong: a few general
// sentences, and no others where one of them is true. Only the owner of Faden
// accepts what a writer reads.

export const NO_MORE_CODES =
  "No more codes for now. Try again in about 90 minutes.";
export const FAILED = "That didn’t work. Try again later.";
export const NOT_KEPT =
  "This browser can’t keep your sign-in. It may be a private window.";
export const WRONG_CODE =
  "That code doesn’t work. Check it, or ask for a new one.";
export const WRONG_KEY =
  "There’s a mistake in the key. Compare it with your copy.";
const CHANGED = "Something changed in another window. Reload the page.";

/** What to say of a problem that has no window of its own. */
export function problemWords({ is }: { is: string }) {
  switch (is) {
    case "no-answer":
      return "We can’t reach our server. Try again when you’re online.";
    case "not-kept":
      return NOT_KEPT;
    case "wrong-code":
    case "code-over":
      return WRONG_CODE;
    case "mistyped":
      return WRONG_KEY;
    case "newer":
    case "changed":
      return CHANGED;
    default:
      return FAILED;
  }
}

/** `left`: how many tries, if one was counted. */
export const wrongDigits = (left?: number) =>
  `Those aren’t the digits. Check what the new device shows now.${
    left ? ` ${left === 1 ? "1 try" : `${left} tries`} left.` : ""
  }`;

export const files = (count: number) =>
  count === 1 ? "1 file" : `${count} files`;

/** A file without a title. */
export const UNTITLED = "Untitled";
