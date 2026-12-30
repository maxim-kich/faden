// Locking what sync carries: a file, a version of a file, that one of them was
// deleted, the folder list, the settings, or the words written on a device. Each
// item has a key of its own, locked with the account key.
import type { AccountKey } from "./accountKey";
import {
  aesKey,
  BOX,
  checkFormat,
  exactly,
  fields,
  join,
  KeysError,
  lockBox,
  openBox,
  readU32,
  refuse,
  same,
  shortText,
  subtle,
  textOf,
  u32,
  u64,
  utf8,
  type Bytes,
  type Random,
} from "./bytes";

/** What is locked. A version needs its file's id too: version ids are unique
 *  only within one file. An account has one folder list and one item of
 *  settings, and each device one for its words. These are never deleted. */
export type Item =
  | { kind: "file"; file: string }
  | { kind: "version"; file: string; version: string }
  | { kind: "list" }
  | { kind: "settings" }
  /** `device`: the random name it has for this, not the one people see. */
  | { kind: "words"; device: string };
/** A file as `FileUnit` has it, a version as `VersionUnit`, the folder list as
 *  `ListUnit`, the settings as `SettingsUnit`, and the words of a device as
 *  `{ device, days: { [day]: { words, goal? } } }`. Only the ids are looked at
 *  here, that a list has its three arrays, and that `entries` and `days` are
 *  objects. */
export type Content = Record<string, unknown>;
/** All that is said about a deletion. None of it is the writer's text. */
export type Deletion = {
  /** The ids of the last sends the device knew, up to 20: whoever made one
   *  of them sees that it was known when the item was deleted. */
  sends: string[];
  /** When, as `toISOString` writes it. */
  at: string;
  /** The device's name. */
  device: string;
};
export type State =
  { deleted: false; content: Content } | { deleted: true; deletion: Deletion };

const FORMAT = 1;
const LOCKED_LIMIT = 10_000_000;
const UNPACKED_LIMIT = 64_000_000;
const PIECE = 16_384;
const ID_LIMIT = 1000;
export const NAME_LIMIT = 200;
const SENDS_LIMIT = 20;

// ---- Its id and its key ----

const KINDS = { file: 1, version: 2, list: 3, settings: 4, words: 5 };
/** How many parts each kind has, by its number. */
const PARTS = [-1, 1, 2, 0, 1, 1];
/** The one part the settings have. */
const SETTINGS = "settings";
const kindNumber = (item: Item) => KINDS[item.kind];
function parts(item: Item): string[] {
  switch (item.kind) {
    case "file":
      return [item.file];
    case "version":
      return [item.file, item.version];
    case "list":
      return [];
    case "settings":
      return [SETTINGS];
    case "words":
      return [item.device];
  }
}
/** Only a file and a version can be deleted. */
const canBeDeleted = (kind: number) => kind <= KINDS.version;

/** The id the server sees: the same from every device, and saying nothing. */
export async function itemId(account: AccountKey, item: Item): Promise<Bytes> {
  const name = fields(
    Uint8Array.of(kindNumber(item)),
    ...parts(item).map((part) => shortText(part, ID_LIMIT)),
  );
  return new Uint8Array(await subtle().sign("HMAC", account.ids, name)).slice(
    0,
    16,
  );
}

const keyBound = (account: AccountKey, id: Uint8Array) =>
  fields("faden/item-key/1", account.set, exactly(id, 16));

/** The key of one item. It knows which, so it can't lock another one. */
export class ItemKey {
  #id: Bytes;
  #set: Bytes;
  constructor(
    account: AccountKey,
    id: Uint8Array,
    readonly key: CryptoKey,
  ) {
    this.#id = exactly(id, 16);
    this.#set = account.set;
  }
  /** The id the server sees. */
  get id(): Bytes {
    return this.#id.slice();
  }
  isOf(account: AccountKey) {
    return same(this.#set, account.set);
  }
}

export async function makeItemKeyWith(
  account: AccountKey,
  id: Uint8Array,
  random: Random,
): Promise<{ key: ItemKey; locked: Bytes }> {
  const bound = keyBound(account, id);
  const bytes = random(32);
  const box = await lockBox(account.itemKeys, bound, bytes, random);
  return {
    key: new ItemKey(account, id, await aesKey(bytes)),
    locked: join(Uint8Array.of(FORMAT), box),
  };
}
export async function openItemKey(
  account: AccountKey,
  id: Uint8Array,
  locked: Uint8Array,
): Promise<ItemKey> {
  const bound = keyBound(account, id);
  checkFormat(locked, FORMAT);
  if (locked.length !== 1 + BOX + 32) refuse("damaged");
  const bytes = await openBox(account.itemKeys, bound, locked.slice(1));
  return new ItemKey(account, id, await aesKey(bytes));
}

// ---- What is in it ----

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A content belongs to its item: it has the same ids. */
function belongs(item: Item, content: unknown): content is Content {
  if (!isObject(content)) return false;
  switch (item.kind) {
    case "file":
      return content.id === item.file;
    case "version":
      return (
        content.file === item.file &&
        isObject(content.revision) &&
        content.revision.id === item.version
      );
    case "list":
      return [content.folders, content.places, content.sends].every(
        Array.isArray,
      );
    case "settings":
      return isObject(content.entries);
    case "words":
      return content.device === item.device && isObject(content.days);
  }
}

/** Exactly the three fields, so that no text can travel in a deletion. */
function isDeletion(value: unknown): value is Deletion {
  if (!isObject(value)) return false;
  if (Object.keys(value).sort().join() !== "at,device,sends") return false;
  const { sends, at, device } = value;
  return (
    Array.isArray(sends) &&
    sends.length <= SENDS_LIMIT &&
    sends.every(
      (s) => typeof s === "string" && /^[0-9A-Za-z-]{1,64}$/.test(s),
    ) &&
    typeof at === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(at) &&
    !Number.isNaN(Date.parse(at)) &&
    new Date(at).toISOString() === at &&
    isName(device)
  );
}
function isName(name: unknown) {
  try {
    return shortText(name as string, NAME_LIMIT).length > 0;
  } catch {
    return false;
  }
}

/** The JSON of `state`, checked as it will be read: making it can change a
 *  value, or leave it out. */
function jsonOf(item: Item, state: State): Bytes {
  if (state.deleted && !canBeDeleted(kindNumber(item))) refuse("bad-input");
  let json: string;
  let read: unknown;
  try {
    json = JSON.stringify(state.deleted ? state.deletion : state.content);
    read = JSON.parse(json);
  } catch {
    // Something JSON can't hold. What went wrong may quote it.
    return refuse("bad-input");
  }
  if (!(state.deleted ? isDeletion(read) : belongs(item, read)))
    refuse("bad-input");
  return utf8(json);
}

/** Browsers pack the same text into different bytes: never compare them. */
async function pack(bytes: Bytes): Promise<Bytes> {
  if (bytes.length > UNPACKED_LIMIT) refuse("too-large");
  if (typeof CompressionStream === "undefined") refuse("not-available");
  const packed = new Blob([bytes])
    .stream()
    .pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(packed).arrayBuffer());
}
/** Stops at the limit: a few kilobytes can unpack to gigabytes. So the packed
 *  bytes go in piece by piece, each once the one before has come out:
 *  WebKit unpacks all it is given at once. */
async function unpack(packed: Bytes): Promise<unknown> {
  if (typeof DecompressionStream === "undefined") refuse("not-available");
  const stream = new DecompressionStream("deflate-raw");
  const reader = stream.readable.getReader();
  const writer = stream.writable.getWriter();
  const feed = async () => {
    for (let at = 0; at < packed.length; at += PIECE)
      await writer.write(packed.slice(at, at + PIECE));
    await writer.close();
  };
  // What goes wrong here, the reader is told as well.
  feed().catch(() => {});
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > UNPACKED_LIMIT) {
        writer.abort().catch(() => {});
        return refuse("too-large");
      }
      chunks.push(value);
    }
    return JSON.parse(textOf(join(...chunks)));
  } catch (error) {
    // What went wrong may quote the text: only the reason goes on.
    return refuse(error instanceof KeysError ? error.reason : "damaged");
  }
}

// ---- Locking and opening ----

function itemBound(account: AccountKey, id: Bytes, version: number) {
  if (version === 0) refuse("bad-input");
  return fields("faden/item/1", account.set, id, u64(version));
}

export async function lockItemWith(
  account: AccountKey,
  key: ItemKey,
  item: Item,
  version: number,
  state: State,
  random: Random,
): Promise<Bytes> {
  // As they are now, whatever the caller does with them meanwhile.
  const { deleted } = state;
  const own = { ...item };
  const packed = await pack(jsonOf(own, state));
  return lockPacked(account, key, own, version, deleted, packed, random);
}
/** The part of it that gives the same bytes in every browser, for the fixed
 *  examples. */
export async function lockPacked(
  account: AccountKey,
  key: ItemKey,
  item: Item,
  version: number,
  deleted: boolean,
  packed: Bytes,
  random: Random,
): Promise<Bytes> {
  const id = await itemId(account, item);
  if (!key.isOf(account) || !same(key.id, id)) refuse("bad-input");
  const names = parts(item).map((part) => shortText(part, ID_LIMIT));
  const inside = join(
    Uint8Array.of(kindNumber(item), deleted ? 1 : 0, names.length),
    ...names.flatMap((name) => [u32(name.length), name]),
    packed,
  );
  if (1 + BOX + inside.length > LOCKED_LIMIT) refuse("too-large");
  const bound = itemBound(account, id, version);
  return join(
    Uint8Array.of(FORMAT),
    await lockBox(key.key, bound, inside, random),
  );
}

/** Opens what the server gave as version `version` of the item `key` belongs
 *  to. Another item, another version or a changed byte is refused. */
export async function openItem(
  account: AccountKey,
  key: ItemKey,
  version: number,
  locked: Uint8Array,
): Promise<{ item: Item } & State> {
  if (!key.isOf(account)) refuse("bad-input");
  const { id } = key;
  const bound = itemBound(account, id, version);
  checkFormat(locked, FORMAT);
  if (locked.length > LOCKED_LIMIT) refuse("too-large");
  if (locked.length < 1 + BOX) refuse("damaged");
  const inside = await openBox(key.key, bound, locked.slice(1));
  const { item, deleted, packed } = readInside(inside);
  if (!same(await itemId(account, item), id)) refuse("damaged");
  const content = await unpack(packed);
  if (deleted)
    return isDeletion(content)
      ? { item, deleted, deletion: content }
      : refuse("damaged");
  return belongs(item, content)
    ? { item, deleted, content }
    : refuse("damaged");
}
function readInside(inside: Bytes) {
  // What is missing is undefined, and more than nothing.
  const [kind, state, count] = inside;
  if (kind > KINDS.words || state > 1) refuse("newer-format");
  if (inside.length < 3) refuse("damaged");
  if (count !== PARTS[kind]) refuse("damaged");
  if (state === 1 && !canBeDeleted(kind)) refuse("damaged");
  const names: string[] = [];
  let at = 3;
  for (let i = 0; i < count; i++) {
    if (inside.length < at + 4) refuse("damaged");
    const length = readU32(inside, at);
    at += 4;
    if (!length || length > ID_LIMIT || inside.length < at + length)
      refuse("damaged");
    names.push(textOf(inside.subarray(at, at + length)));
    at += length;
  }
  return {
    item: itemOf(kind, names),
    deleted: state === 1,
    packed: inside.slice(at),
  };
}
function itemOf(kind: number, [first, second]: string[]): Item {
  switch (kind) {
    case KINDS.file:
      return { kind: "file", file: first };
    case KINDS.version:
      return { kind: "version", file: first, version: second };
    case KINDS.list:
      return { kind: "list" };
    case KINDS.settings:
      return first === SETTINGS ? { kind: "settings" } : refuse("damaged");
    case KINDS.words:
      return { kind: "words", device: first };
  }
  return refuse("damaged");
}
