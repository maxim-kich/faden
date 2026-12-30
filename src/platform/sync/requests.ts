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

type Answer<T> = ({ is: "ok" } & T) | Refusal | Unsaid;

async function ask<T extends object>(
  by: Connection,
  [method, path, id]: [method: string, path: string, id?: string],
  /** The server's `restored`; null only for a first look. */
  restored: number | null,
  { headers, ...asked }: Asked,
  read: (said: {
    header(name: string): string | null;
    bytes: Uint8Array;
    json: Record<string, unknown> | null;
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

/**
 * Locks `unit` and saves it in place of version `base`. The two are never
 * apart: what goes out was locked for this connection's account, for this item
 * and for the number it is sent with. `key` is the item's own, locked
 * (`newItemKey`), and stored before this.
 *
 * `not-locked`: nothing was sent, and `reason` says why. After no answer it
 * may have been saved all the same.
 */
export async function saveUnit(
  by: Connection,
  unit: Outgoing["unit"],
  { base, restored, key }: { base: number; restored: number; key: string },
): Promise<
  Answer<Space & { version: number }> | { is: "not-locked"; reason: Reason }
> {
  const version = nextVersion(base, restored);
  let id: string;
  let locked: Uint8Array<ArrayBuffer>;
  let sum: ArrayBuffer;
  try {
    id = await serverId(by.key, unit);
    locked = await lockUnit(by.key, id, key, unit, version);
    sum = await crypto.subtle.digest("SHA-256", locked);
  } catch (error) {
    const reason = error instanceof KeysError ? error.reason : "failed";
    return { is: "not-locked", reason };
  }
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
        "Faden-Sum": toHex(new Uint8Array(sum)),
      },
    },
    ({ json }) => {
      const space = readSaved(json, version);
      return space && { ...space, version };
    },
  );
}
