// The keys of an account, and locking what sync carries, before it leaves the
// device. This is all of it that the app may use; the parts are in inner/.
// The formats are described in docs/development/encryption.md, and they can't
// change once somebody has data.
//
// Not connected to anything yet: no network, no storage. Only the browser's
// own cryptography is used (Web Crypto). Everything refused throws a
// KeysError with its reason.
import { AccountKey as Account } from "./inner/accountKey";
import { browserRandom } from "./inner/bytes";
import {
  lockItemWith,
  makeItemKeyWith,
  type Item,
  type ItemKey,
  type State,
} from "./inner/items";
import { makeRecoveryWith } from "./inner/recovery";

export { idFromHex, KeysError, toHex, type Reason } from "./inner/bytes";
export {
  itemId,
  openItem,
  openItemKey,
  type Content,
  type Deletion,
  type Item,
  type ItemKey,
  type State,
} from "./inner/items";
export {
  checkCode,
  checkRecovery,
  compareRecovery,
  openRecovery,
  type Recovery,
} from "./inner/recovery";
export type AccountKey = Account;

/** The key of a new account. */
export const makeAccountKey = () => Account.make(browserRandom);
/** The key this device has kept (`bytesToKeep`). */
export const accountKeyFrom = (kept: Uint8Array) => Account.from(kept);

/** A key for a new item, and the same locked, for the server. */
export const makeItemKey = (account: AccountKey, id: Uint8Array) =>
  makeItemKeyWith(account, id, browserRandom);

/** Locks `state` as version `version` of the item. Only the opened state says
 *  whether something is deleted; the server's word doesn't count. */
export const lockItem = (
  account: AccountKey,
  key: ItemKey,
  item: Item,
  version: number,
  state: State,
) => lockItemWith(account, key, item, version, state, browserRandom);

/** A new recovery key, after `before`: the newest locked account key this
 *  device knows, or null for an account's first. The code is for the writer
 *  only: it is never kept or sent. */
export const makeRecovery = (account: AccountKey, before: Uint8Array | null) =>
  makeRecoveryWith(account, before, browserRandom);
