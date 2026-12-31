// What the rules of sync (src/sync/) call a unit, as a locked item for the
// server, and back. An item is locked for one version of one id: whatever the
// server gives for another is refused (src/keys/).
import {
  idFromHex,
  itemId,
  KeysError,
  lockItem,
  makeItemKey,
  openItem,
  openItemKey,
  toHex,
  type AccountKey,
  type Item,
  type State,
} from "../../keys/index";
import { readContent, UnitError } from "../../sync/format";
import type { Outgoing, Unit } from "../../sync/round";
import type { Fetched } from "./answers";

type Sent = Outgoing["unit"];

/** Which item a unit is. A deletion is a state of what it deletes. */
function itemOf(unit: Sent): Item {
  switch (unit.kind) {
    case "file":
      return { kind: "file", file: unit.file.id };
    case "deleted":
      return { kind: "file", file: unit.file };
    case "version":
      return { kind: "version", file: unit.file, version: unit.revision.id };
    case "cleared":
      return { kind: "version", file: unit.file, version: unit.version };
    case "list":
    case "settings":
      return { kind: unit.kind };
  }
}
function stateOf(unit: Sent): State {
  if (unit.kind === "deleted" || unit.kind === "cleared")
    return { deleted: true, deletion: unit.deletion };
  if (unit.kind === "file") return { deleted: false, content: unit.file };
  const { kind: _, ...content } = unit;
  return { deleted: false, content };
}
function unitOf({ item, ...state }: { item: Item } & State): Sent {
  if (state.deleted) {
    const { deletion } = state;
    if (item.kind === "file")
      return { kind: "deleted", file: item.file, deletion };
    if (item.kind === "version") {
      const { file, version } = item;
      return { kind: "cleared", file, version, deletion };
    }
    // `openItem` refuses every other one that is deleted.
    throw new KeysError("damaged");
  }
  // The rules don't know the words of a device yet, so to this app they come
  // from a newer one.
  if (item.kind === "words") throw new KeysError("newer-format");
  // Locked by a device of this writer, perhaps by a newer app.
  const { kind } = item;
  try {
    return kind === "file"
      ? { kind, file: readContent(kind, state.content) }
      : ({ ...readContent(kind, state.content), kind } as Sent);
  } catch (error) {
    throw error instanceof UnitError ? new KeysError(error.code) : error;
  }
}

export const bytesOf = (hex: string) =>
  Uint8Array.from(hex.match(/../g)!, (pair) => parseInt(pair, 16));

/** The id the server has for a unit. */
export const serverId = async (account: AccountKey, unit: Sent) =>
  toHex(await itemId(account, itemOf(unit)));
/** A key for an item that has none yet, locked. To be stored before the item
 *  is first sent: every later version is locked with it too. */
export const newItemKey = async (account: AccountKey, id: string) =>
  toHex((await makeItemKey(account, idFromHex(id))).locked);

/** `unit` as version `version`, locked with the item's own `key`. */
export async function lockUnit(
  account: AccountKey,
  id: string,
  key: string,
  unit: Sent,
  version: number,
) {
  const own = await openItemKey(account, idFromHex(id), bytesOf(key));
  return lockItem(account, own, itemOf(unit), version, stateOf(unit));
}
/** What the server gave for `id`, opened. A KeysError says why it can't be. */
export async function openUnit(
  account: AccountKey,
  id: string,
  { version, state, key, locked }: Fetched,
): Promise<Unit> {
  if (state === "emptied") return { kind: "emptied", id };
  const own = await openItemKey(account, idFromHex(id), bytesOf(key));
  return unitOf(await openItem(account, own, version, locked));
}
