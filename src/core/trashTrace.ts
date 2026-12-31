// What stays of a file that is deleted for good where somebody signed in: only
// its id and times, so that sync can still tell the server. It has no words and
// is no entry of the trash any more: every version of Faden leaves it alone.
import { isTrashEntry, type TrashEntry } from "./trash";

export type Trace = {
  version: 1;
  /** The entry's. */
  id: string;
  deletedAt: number;
  /** The file, and when it was last written. */
  gone: { id: string; updated: string };
};
export const traceOf = ({ id, deletedAt, doc }: TrashEntry): Trace => ({
  version: 1,
  id,
  deletedAt,
  gone: { id: doc.id, updated: doc.updated },
});
export const isTrace = (value: unknown): value is Trace => {
  const { gone, deletedAt } = (value ?? {}) as Partial<Trace>;
  return (
    typeof deletedAt === "number" &&
    typeof gone?.id === "string" &&
    typeof gone.updated === "string"
  );
};
/** What sync has to know of all that was deleted, by what the trash stores. */
export const deletedFiles = (stored: readonly unknown[]) => [
  ...stored.filter(isTrashEntry),
  ...stored
    .filter(isTrace)
    .map(({ id, deletedAt, gone }) => ({ doc: gone, deletedAt, trace: id })),
];
