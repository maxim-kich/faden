// The AI providers' keys, encrypted on this device. A key for AES-GCM is
// made once with WebCrypto as non-extractable and kept in IndexedDB (a
// CryptoKey can be stored there; its bytes can never be read by any
// script); each provider's key is encrypted with it and only the result is
// kept, in localStorage (src/platform/ai.ts).
//
// What this gives: the key isn't in plain text in localStorage, so not in a
// storage export, in front of anything that reads only localStorage, or in
// a casual look at the browser's files. What it doesn't: the browser keeps
// the key that encrypts in the same place (Chromium, Electron and Firefox
// keep its bytes in the profile; Safari wraps it with a key in the
// Keychain), so it doesn't protect against someone with a copy of the
// browser's data. And a script running in this app's own address can still
// ask the browser to decrypt, as the app itself does to send the key to the
// provider; the content security policy is what guards against that. If
// the browser's data for this site is partly cleared, the encrypted keys
// can't be read any more: the writer enters them again.
//
// Nothing here runs at start: it is opened on the first key saved or read.

/** Where the key that encrypts is kept: an IndexedDB database of its own.
 *  New names: see tests/kept-names.test.js. */
export const SECRETS_DB = "faden-ai";
const STORE = "keys";
const WRAP = "wrap";

/** How the key that encrypts is kept: by default in IndexedDB. Tests (and
 *  later perhaps the desktop app) give another. */
export type WrapStore = {
  get(): Promise<CryptoKey | undefined>;
  /** Adds it unless one is there already; false when one was. */
  add(key: CryptoKey): Promise<boolean>;
};

let store: WrapStore | null = null;
let wrapping: Promise<CryptoKey | null> | null = null;

/** Uses another place for the key that encrypts (tests). */
export function useWrapStore(next: WrapStore | null) {
  store = next;
  wrapping = null;
  broken = false;
}

/** Whether this browser can encrypt keys: WebCrypto (in a secure page) and
 *  IndexedDB, or a store given instead. */
export function canEncrypt() {
  return (
    !broken &&
    typeof crypto === "object" &&
    typeof crypto.subtle?.encrypt === "function" &&
    (!!store || (typeof indexedDB === "object" && indexedDB !== null))
  );
}

// IndexedDB is there but refuses (turned off, blocked, a private window):
// this page can't encrypt after all, and says so.
let broken = false;

function request<T>(r: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

const idbStore: WrapStore = {
  async get() {
    const db = await openDb();
    try {
      return (await request(
        db.transaction(STORE).objectStore(STORE).get(WRAP),
      )) as CryptoKey | undefined;
    } finally {
      db.close();
    }
  },
  async add(key) {
    const db = await openDb();
    try {
      await request(
        db.transaction(STORE, "readwrite").objectStore(STORE).add(key, WRAP),
      );
      return true;
    } catch (e) {
      if (e instanceof DOMException && e.name === "ConstraintError")
        return false;
      throw e;
    } finally {
      db.close();
    }
  },
};

function openDb() {
  const open = indexedDB.open(SECRETS_DB, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(STORE);
  return request(open);
}

/** The key that encrypts, made when `make` and there is none yet; null
 *  when there is none, or it can't be had. Two tabs making one at once end
 *  up with the same one: the second keeps the first's. */
function wrapKey(make: boolean): Promise<CryptoKey | null> {
  const from = store ?? idbStore;
  const find = async () => {
    try {
      const found = await from.get();
      if (found || !make) return found ?? null;
      const key = await crypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
      return (await from.add(key)) ? key : ((await from.get()) ?? null);
    } catch {
      broken = true;
      return null;
    }
  };
  if (!wrapping || make)
    wrapping = find().then((key) => {
      // Not found: ask again next time, it may be made meanwhile.
      if (!key) wrapping = null;
      return key;
    });
  return wrapping;
}

// v2: the provider's id is bound to the encrypted key (AES-GCM's associated
// data), so it can't be moved to another provider. v1, from preview builds,
// has no id: read once and stored again as v2 (src/platform/ai.ts).
const PREFIX = "v2:";
const OLD = "v1:";
/** Base64, a piece at a time: a long key is too many arguments for one
 *  call. */
const b64 = (bytes: Uint8Array) => {
  let text = "";
  for (let at = 0; at < bytes.length; at += 4096)
    text += String.fromCharCode(...bytes.subarray(at, at + 4096));
  return btoa(text);
};
const bytesOf = (text: string) =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** Whether a stored value is an encrypted key (else it is a plain one,
 *  from before, or from a browser that can't encrypt). */
export const isSealed = (stored: string) =>
  stored.startsWith(PREFIX) || stored.startsWith(OLD);

/** Whether a stored value is encrypted the old way, to store again. */
export const isOldSeal = (stored: string) => stored.startsWith(OLD);

/** The key of provider `id`, encrypted. Fails when it can't be. */
export async function seal(plain: string, id: string): Promise<string> {
  const key = await wrapKey(true);
  if (!key) throw new Error("No key to encrypt with.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(id) },
      key,
      new TextEncoder().encode(plain),
    ),
  );
  return `${PREFIX}${b64(iv)}:${b64(data)}`;
}

/** The key a sealed value holds, or null when it can't be read: the key
 *  that encrypted it is gone, or the value was changed (AES-GCM refuses it,
 *  it is never read wrongly). */
export async function unseal(
  sealed: string,
  id: string,
): Promise<string | null> {
  if (!isSealed(sealed)) return sealed || null;
  const old = isOldSeal(sealed);
  const [iv, data] = sealed.slice(PREFIX.length).split(":");
  const key = await wrapKey(false);
  if (!key || !iv || !data) return null;
  try {
    return new TextDecoder().decode(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: bytesOf(iv),
          ...(old ? {} : { additionalData: new TextEncoder().encode(id) }),
        },
        key,
        bytesOf(data),
      ),
    );
  } catch {
    return null;
  }
}
