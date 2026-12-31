// What a writer types to sign in, and what a link brings.
import { emailProblem } from "../waitlistForm";

/** The address in an invitation's link, `#sign-in=…`, or "" if it isn't a plain
 *  one. Anybody can make such a link, so nothing that could look like
 *  something else goes into the field. */
export function linkedAddress(link: string) {
  let address;
  try {
    address = decodeURIComponent(link);
  } catch {
    return "";
  }
  return /^[!-~]+$/.test(address) && !emailProblem(address) ? address : "";
}

export const sameAddress = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase();

/** The code from the email has two groups of four digits, and what adds a
 *  device two of three. */
export const CODE_GROUP = 4;
export const ADDING_GROUP = 3;
/** The digits, however they were typed or pasted. */
export const digitsOf = (typed: string, group: number) =>
  typed.replace(/\D/g, "").slice(0, 2 * group);
export const isWhole = (digits: string, group: number) =>
  digits.length === 2 * group;
/** In two groups, as they are shown. */
export const spaced = (digits: string, group: number) =>
  digits.length > group
    ? `${digits.slice(0, group)} ${digits.slice(group)}`
    : digits;
/** Where the caret stands in what is spaced, after so many digits. */
export const caretAfter = (digits: number, group: number) =>
  digits + (digits > group ? 1 : 0);

/** How many characters what was typed lacks of a whole recovery key, below 0
 *  if it has too many. */
export const missingOfKey = (typed: string) =>
  28 - typed.replace(/[^0-9a-z]/gi, "").length;

/** What may be a recovery key in a longer text, as in the downloaded file: its
 *  groups, or all of it in one piece, whatever stands between and around. */
export function keysIn(text: string) {
  const words = text
    .replace(/[\p{Cf}]/gu, "")
    .split(/[^0-9a-z]+/i)
    .filter(Boolean);
  const found = words.filter((word) => word.length === 28);
  for (let i = 0; i + 7 <= words.length; i++) {
    const groups = words.slice(i, i + 7);
    if (groups.every((group) => group.length === 4))
      found.push(groups.join("-"));
  }
  return found;
}

/** Whether what was typed is the last group of a recovery key, or all of it.
 *  Letters that are easily taken for a digit count as that digit. */
export function isLastGroup(typed: string, key: string) {
  const plain = (text: string) =>
    text
      .replace(/[\s\p{Pd}\u200b\ufeff]/gu, "")
      .toUpperCase()
      .replace(/O/g, "0")
      .replace(/[IL]/g, "1");
  const got = plain(typed);
  return got === plain(key) || got === plain(key.slice(-4));
}
