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

const CODE_LENGTH = 8;
/** The digits of a code, however they were typed or pasted. */
export const codeDigits = (typed: string) =>
  typed.replace(/\D/g, "").slice(0, CODE_LENGTH);
export const isWholeCode = (digits: string) => digits.length === CODE_LENGTH;
/** As in the email: two groups of four. */
export const spacedCode = (digits: string) =>
  digits.length > 4 ? `${digits.slice(0, 4)} ${digits.slice(4)}` : digits;
/** Where the caret stands in the spaced code, after so many digits. */
export const caretAfter = (digits: number) => digits + (digits > 4 ? 1 : 0);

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
