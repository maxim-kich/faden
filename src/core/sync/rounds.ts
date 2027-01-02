// What the screens are told of the rounds while sync is on: how far it is, and
// what can't go (src/core/sync/news.ts has the rest).
import { fileKey, versionKey } from "../../sync/progress";
import type { Progress } from "../../sync/progress";
import { isUntouched } from "../../sync/round";
import type { WritingDoc } from "../../types";
import type { End, Why } from "./sending";

/** How the last round went that says something. Times are in ms. */
export type Round =
  /** The server has all there is, and this device too. */
  | { is: "done"; checked: number }
  /** `sent` of `of` files are on the server. Without them, nobody knows yet, or
   *  only changes go. */
  | { is: "sending"; sent?: number; of?: number }
  | { is: "no-answer" }
  /** The server takes no more until then. */
  | { is: "wait"; until: number }
  /** In bytes. What is new stays here; changes to the rest go on. */
  | { is: "full"; used: number; limit: number }
  /** For longer than a moment. */
  | { is: "other-tab" }
  /** Sync can't go on by itself: this browser keeps nothing or can't lock, an
   *  update is needed, or for another reason. */
  | { is: "not-kept" | "no-crypto" | "newer" | "damaged" };
/** Why a file or one of its named versions isn't sent: it is too large, the
 *  server didn't take it, or what the server has of it can't be read. */
export type Left = {
  why: Exclude<Why, "full">;
  what: "file" | "version";
};

const MINUTE = 60_000;

/** What is told after `end`, if it was `before` that round. "same": the round
 *  goes on, as good as. `last`: the end before it. */
export function roundAfter(
  before: Round | null,
  end: End,
  last: End["is"] | undefined,
  now: number,
): Round | null | "same" {
  switch (end.is) {
    case "done":
      return { is: "done", checked: now };
    case "full":
      return { is: "full", used: end.used, limit: end.limit };
    case "no-answer":
    case "not-available":
      return { is: "no-answer" };
    case "again":
      return "same";
    // It is over before anybody has read it.
    case "wait":
      if (end.seconds * 1000 <= MINUTE) return "same";
      return { is: "wait", until: now + end.seconds * 1000 };
    // It is told once a minute at most: with two tabs that is nothing once.
    case "elsewhere":
      return last === "elsewhere" ? { is: "other-tab" } : before;
    case "not-kept":
    case "no-crypto":
    case "newer":
      return { is: end.is };
    case "damaged":
    case "not-empty":
    case "another-device":
    case "restored":
      return { is: "damaged" };
    // A question and what stopped it are told beside this; the rest is over in
    // a moment, or the keys' own matter.
    default:
      return before;
  }
}

/** How many files the server has, of those that go there. Null once it has
 *  them all: then only changes go. */
export function countSent(
  docs: readonly WritingDoc[],
  { files }: Progress,
  left: ReadonlyMap<string, Why>,
) {
  const go = docs.filter(
    (doc) =>
      files.has(doc.id) || !(isUntouched(doc) || left.has(fileKey(doc.id))),
  );
  const sent = go.filter(({ id }) => files.has(id)).length;
  return sent < go.length ? { sent, of: go.length } : null;
}

/** Each file here that can't go as a whole, once. */
export const leftIn = (
  docs: readonly WritingDoc[],
  left: ReadonlyMap<string, Why>,
): (Left & { doc: WritingDoc })[] =>
  !left.size
    ? []
    : docs.flatMap((doc) => {
        const of = (key: string, what: Left["what"]) => {
          const why = left.get(key);
          return why && why !== "full" ? [{ doc, why, what }] : [];
        };
        return [
          ...of(fileKey(doc.id), "file"),
          ...(doc.revisions ?? []).flatMap(({ id }) =>
            of(versionKey(doc.id, id), "version"),
          ),
        ].slice(0, 1);
      });
