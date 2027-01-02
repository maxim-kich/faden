// The keys of an account, and locking what sync carries, before it leaves the
// device. This is all of it that the app may use; the parts are in inner/.
// The formats are described in docs/development/encryption.md, and they can't
// change once somebody has data.
//
// No network and no storage in here: platform/account/keys.ts has those for the
// account key. Only the browser's own cryptography is used (Web Crypto). Everything refused throws a
// KeysError with its reason.
import { AccountKey as Account } from "./inner/accountKey";
import { browserRandom, KeysError } from "./inner/bytes";
import { browserPair, NewDevice, OldDevice } from "./inner/pairing";
import {
  itemId as idOf,
  lockItemWith,
  makeItemKeyWith,
  openItem as open,
  openItemKey as openKey,
  type Item,
  type ItemKey,
  type State,
} from "./inner/items";
import {
  checkCode as readable,
  checkRecovery as proven,
  compareRecovery as compared,
  makeRecoveryWith,
  openRecovery as recovered,
} from "./inner/recovery";

export { idFromHex, KeysError, toHex, type Reason } from "./inner/bytes";
export type { Content, Deletion, Item, ItemKey, State } from "./inner/items";
export { sixDigits } from "./inner/pairing";
export type {
  Ended,
  NewDevice,
  NewDeviceReply,
  OldDevice,
  OldDeviceReply,
  Typed,
  Why,
} from "./inner/pairing";
export type { Recovery } from "./inner/recovery";
export type AccountKey = Account;

/** `run`, with every error a KeysError: what the browser itself throws is
 *  `failed`, and nothing else of it is passed on. */
const closed =
  <Given extends unknown[], Result>(
    run: (...given: Given) => Promise<Result>,
  ) =>
  async (...given: Given): Promise<Result> => {
    try {
      return await run(...given);
    } catch (error) {
      throw error instanceof KeysError ? error : new KeysError("failed");
    }
  };

/** The key of a new account. */
export const makeAccountKey = closed(() => Account.make(browserRandom));
/** The key this device has kept (`bytesToKeep`). */
export const accountKeyFrom = closed((kept: Uint8Array) => Account.from(kept));

/** The id the server sees: the same from every device, and saying nothing. */
export const itemId = closed(idOf);
/** A key for a new item, and the same locked, for the server. */
export const makeItemKey = closed((account: AccountKey, id: Uint8Array) =>
  makeItemKeyWith(account, id, browserRandom),
);
export const openItemKey = closed(openKey);

/** Locks `state` as version `version` of the item. Only the opened state says
 *  whether something is deleted; the server's word doesn't count. */
export const lockItem = closed(
  (
    account: AccountKey,
    key: ItemKey,
    item: Item,
    version: number,
    state: State,
  ) => lockItemWith(account, key, item, version, state, browserRandom),
);
/** Opens what the server gave as version `version` of the item `key` belongs
 *  to. Another item, another version or a changed byte is refused. */
export const openItem = closed(open);

/** A new recovery key, after `before`: the newest locked account key this
 *  device knows, or null for an account's first. The code is for the writer
 *  only: it is never kept or sent. */
export const makeRecovery = closed(
  (account: AccountKey, before: Uint8Array | null) =>
    makeRecoveryWith(account, before, browserRandom),
);
/** Refuses a code with a typing mistake, before anything is tried with it. */
export const checkCode = closed(readable);
/** The number of a locked account key, once it is proven to be this account's.
 *  What is refused here is never to be kept. */
export const checkRecovery = closed(proven);
/** What the server has, against what this device has: `newer` is to be taken;
 *  for `older` the server gets this device's. `different` has the same number
 *  and other bytes: two devices each made one. */
export const compareRecovery = closed(compared);
/** Opens the account key of a key set with the code. */
export const openRecovery = closed(recovered);

const chance = { random: browserRandom, pair: browserPair };
/**
 * The new device's side of adding it.
 *
 * - Only for a press of Add this device, never by itself: each start gives a
 *   dishonest server one more try.
 * - `account` is the account's id from this device's own sign-in, and `now`
 *   its own clock.
 * - Call `stop()` for No and Cancel, when the page is left and after ten
 *   minutes. If this start is still running then, stop what it gives.
 * - The digits are a secret: on the screen, and nowhere else.
 *
 * docs/development/encryption.md has the whole list.
 */
export const startNewDevice = closed(
  (given: { account: Uint8Array; name: string; now: number }) =>
    NewDevice.start(given, chance),
);
/**
 * The old device's side. The same holds as for the new one, and:
 *
 * - Each new device needs a press of Add a device and a pairing of its own.
 * - `recovery` is the newest locked account key this device has stored.
 * - The name in `ready` may come from the server: show it as plain text, on
 *   one line and apart from the text around it.
 */
export const startOldDevice = closed(
  (given: {
    account: Uint8Array;
    key: AccountKey;
    recovery: Uint8Array;
    now: number;
  }) => OldDevice.start(given, chance),
);
