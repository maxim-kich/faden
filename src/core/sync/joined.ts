// What joining changes here, counted batch by batch as it comes in, to be told
// once all of it has (news.ts). It is stored with the notes, and like them it
// holds only if the writing of its batch was stored.
import type { WritingDoc } from "../../types";

/** Files, by their ids. */
type Changes = {
  /** They weren't here before. */
  came: ReadonlySet<string>;
  /** With the title each had here. */
  renamed: ReadonlyMap<string, string>;
  /** Different here and in the account: both texts were kept. */
  differed: ReadonlySet<string>;
  /** Deleted in the account, and here still. */
  back: ReadonlySet<string>;
};
export type Joined = {
  sum: Changes;
  /** What `sum` is once this batch is stored (`Expecting.batch`). */
  next?: { batch: string; sum: Changes };
  /** All has come in: the writer can be told. */
  done?: true;
};
export const nothingJoined = (): Joined => ({
  sum: {
    came: new Set(),
    renamed: new Map(),
    differed: new Set(),
    back: new Set(),
  },
});

/** `sum` with what a batch changes. `deleted`: the files of which it says that
 *  they were deleted; `met`: those with two texts that met. */
export function withBatch(
  { came, renamed, differed, back }: Changes,
  before: readonly WritingDoc[],
  after: readonly WritingDoc[],
  { deleted, met }: { deleted: Iterable<string>; met: Iterable<string> },
): Changes {
  const was = new Map(before.map((doc) => [doc.id, doc.title]));
  const is = new Map(after.map((doc) => [doc.id, doc.title]));
  const isHere = (id: string) => is.has(id) && was.has(id) && !came.has(id);
  const names = [...is].flatMap(([id, title]) =>
    isHere(id) && was.get(id) !== title ? [[id, was.get(id)!] as const] : [],
  );
  return {
    came: new Set([...came, ...[...is.keys()].filter((id) => !was.has(id))]),
    // The first name counts.
    renamed: new Map([...names, ...renamed]),
    differed: new Set([...differed, ...[...met].filter(isHere)]),
    back: new Set([...back, ...[...deleted].filter(isHere)]),
  };
}

/** Whether the batch it waits for was stored is known by now. */
export const settleJoined = (
  joined: Joined | undefined,
  isStored: boolean,
): Joined | undefined =>
  joined?.next ? { sum: isStored ? joined.next.sum : joined.sum } : joined;

/** All has come in. Nothing is kept if there is nothing to tell. */
export const allJoined = ({ sum }: Joined): Joined | undefined =>
  Object.values(sum).some(({ size }) => size) ? { sum, done: true } : undefined;

const isSet = (v: unknown) => v instanceof Set;
const isChanges = (v: unknown) => {
  const { came, renamed, differed, back } = (v ?? {}) as Changes;
  return [came, differed, back].every(isSet) && renamed instanceof Map;
};
export const isJoined = (v: { [name: string]: unknown }) => {
  const { sum, next } = v as Partial<Joined>;
  return (
    isChanges(sum) &&
    (next === undefined ||
      (typeof next?.batch === "string" && isChanges(next.sum)))
  );
};
