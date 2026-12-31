// What sync asks the server for (docs/maintainers/locked-files.md), each
// through a connection. Every call gives an answer and none throws. Not used
// by the app yet.
import {
  nextVersion,
  readItem,
  readPage,
  readRefusal,
  readSaved,
  type Fetched,
  type Page,
  type Refusal,
  type Space,
} from "../../core/sync/answers";
import { lockUnit, serverId } from "../../core/sync/items";
import type { Outgoing } from "../../sync/round";
import { KeysError, toHex, type Reason } from "../../keys/index";
import {
  askThrough,
  type Asked,
  type Connection,
  type Unsaid,
} from "../account/connection";

/** The most a locked item has, and about the most a page of the list has. */
const LARGEST = 10_000_000;
const PAGE = 2_000_000;

type Json = Record<string, unknown> | null;
export type Answer<T> = ({ is: "ok" } & T) | Refusal | Unsaid;

async function ask<T extends object>(
  by: Connection,
  [method, path, id]: [method: string, path: string, id?: string],
  /** The server's `restored`; null only for a first look. */
  restored: number | null,
  { headers, ...asked }: Asked,
  read: (said: {
    header(name: string): string | null;
    bytes: Uint8Array;
    json: Json;
  }) => T | null,
): Promise<Answer<T>> {
  const said = await askThrough(by, method, path, {
    ...asked,
    headers: {
      ...headers,
      ...(restored !== null && { "Faden-Restored": String(restored) }),
    },
  });
  if (said.is !== "said") return said;
  if (said.status !== 200) return readRefusal(said.status, said.json, id);
  const answer = read(said);
  return answer ? { is: "ok", ...answer } : { is: "not-available" };
}

/** What was saved after place `after`. Without `restored` only from the
 *  start: the answer says what it is. */
export const askChanges = (
  by: Connection,
  after: number,
  restored: number | null,
): Promise<Answer<Page>> =>
  ask(
    by,
    ["GET", `/changes?after=${after}`],
    restored,
    { expects: PAGE, most: PAGE },
    ({ json }) => readPage(json, after),
  );

/** The newest version of an item, which has about `size` bytes. */
export const fetchItem = (
  by: Connection,
  id: string,
  restored: number,
  size = LARGEST,
): Promise<Answer<Fetched>> =>
  ask(
    by,
    ["GET", `/items/${id}`, id],
    restored,
    { expects: Math.min(size, LARGEST), most: LARGEST },
    ({ header, bytes }) => readItem(header, bytes),
  );

type NotLocked = { is: "not-locked"; reason: Reason };
/** `unit` locked for the number it is sent with, and the id it goes to. The
 *  two are never apart: what goes out was locked for this connection's
 *  account, for this item and for this number. */
async function lockFor(
  by: Connection,
  unit: Outgoing["unit"],
  { base, restored, key }: { base: number; restored: number; key: string },
) {
  const version = nextVersion(base, restored);
  const id = await serverId(by.key, unit);
  const locked = await lockUnit(by.key, id, key, unit, version);
  const sum = await crypto.subtle.digest("SHA-256", locked);
  return { id, version, locked, sum: toHex(new Uint8Array(sum)) };
}
const notLocked = (error: unknown): NotLocked => ({
  is: "not-locked",
  reason: error instanceof KeysError ? error.reason : "failed",
});
const savedAs = (version: number) => (said: { json: Json }) => {
  const space = readSaved(said.json, version);
  return space && { ...space, version };
};
const asJson = (body: object): Asked => ({
  body: new TextEncoder().encode(JSON.stringify(body)),
  headers: { "Content-Type": "application/json" },
});
type Saved = Answer<Space & { version: number }> | NotLocked;

/**
 * Locks `unit` and saves it in place of version `base`. `key` is the item's
 * own, locked (`newItemKey`), and stored before this. The deletion of a file or
 * the clearing of a name: `versions` are the server's ids of the file's
 * versions, at most `NAMES`.
 *
 * `not-locked`: nothing was sent, and `reason` says why. After no answer it
 * may have been saved all the same.
 */
export async function saveUnit(
  by: Connection,
  unit: Outgoing["unit"],
  on: { base: number; restored: number; key: string },
  versions: readonly string[] = [],
): Promise<Saved> {
  let made: Awaited<ReturnType<typeof lockFor>>;
  try {
    made = await lockFor(by, unit, on);
  } catch (error) {
    return notLocked(error);
  }
  const { base, restored, key } = on;
  const { id, version, locked, sum } = made;
  if (unit.kind === "deleted" || unit.kind === "cleared")
    return ask(
      by,
      ["POST", `/items/${id}/delete`, id],
      restored,
      asJson({ base, version, key, locked: toHex(locked), versions }),
      savedAs(version),
    );
  return ask(
    by,
    ["PUT", `/items/${id}`, id],
    restored,
    {
      body: locked,
      headers: {
        "Content-Type": "application/octet-stream",
        "Faden-Base": String(base),
        "Faden-Version": String(version),
        "Faden-Key": key,
        "Faden-Sum": sum,
      },
    },
    savedAs(version),
  );
}

/** How many versions one request can name. */
export const NAMES = 1000;
/** Says which items are versions of file `id`: before its deletion, if they
 *  are more than that can name. */
export const nameVersions = (
  by: Connection,
  id: string,
  versions: readonly string[],
  restored: number,
): Promise<Answer<object>> =>
  ask(
    by,
    ["POST", `/items/${id}/versions`, id],
    restored,
    asJson({ versions }),
    ({ json }) => json,
  );
