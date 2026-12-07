// AI providers' keys, encrypted on this device (src/platform/aiSecrets.ts and
// how src/platform/ai.ts keeps them). Node's own WebCrypto; a store in
// memory stands in for IndexedDB, and a fake localStorage for the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const X = await loadTs("platform/aiSecrets.ts");
const S = await loadTs("platform/ai.ts");

const KEY = "sk-or-v1-secret-test-0123456789";

/** The key that encrypts, kept in memory as IndexedDB would keep it. */
function memoryStore() {
  let kept;
  return {
    get: async () => kept,
    add: async (key) => {
      if (kept) return false;
      kept = key;
      return true;
    },
  };
}
class FakeStorage {
  items = new Map();
  get length() {
    return this.items.size;
  }
  key(i) {
    return [...this.items.keys()][i] ?? null;
  }
  getItem(key) {
    return this.items.has(key) ? this.items.get(key) : null;
  }
  setItem(key, value) {
    this.items.set(key, String(value));
  }
  removeItem(key) {
    this.items.delete(key);
  }
}
/** Everything in storage, as one string: what a copy of it would hold. */
const raw = (storage) => JSON.stringify([...storage.items]);
/** Waits for work started without waiting (the encryption of plain keys). */
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

test("a key is encrypted and read back; the key that encrypts can't be taken out", async () => {
  const store = memoryStore();
  X.useWrapStore(store);
  assert.equal(X.canEncrypt(), true);
  const sealed = await X.seal(KEY, "openrouter");
  assert.ok(X.isSealed(sealed));
  assert.ok(!sealed.includes(KEY));
  assert.ok(!sealed.includes("secret-test"));
  assert.equal(await X.unseal(sealed, "openrouter"), KEY);
  // Bound to its provider: moved to another one, it can't be read.
  assert.equal(await X.unseal(sealed, "custom"), null);
  // A long paste is encrypted too, in pieces.
  const long = "k".repeat(200000);
  assert.equal(await X.unseal(await X.seal(long, "p"), "p"), long);
  // Each time anew: the same key never looks the same twice.
  assert.notEqual(await X.seal(KEY, "openrouter"), sealed);
  const wrap = await store.get();
  assert.equal(wrap.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("raw", wrap));
  // A plain value (from before) reads as itself.
  assert.equal(await X.unseal("plain-key", "openrouter"), "plain-key");
  X.useWrapStore(null);
});

test("a key whose encrypting key is gone, or that was changed, can't be read: never read wrongly", async () => {
  X.useWrapStore(memoryStore());
  const sealed = await X.seal(KEY, "openrouter");
  // Changed by one character: AES-GCM refuses it.
  const [head, iv, data] = sealed.split(":");
  const flipped = `${data[0] === "A" ? "B" : "A"}${data.slice(1)}`;
  assert.equal(await X.unseal(`${head}:${iv}:${flipped}`, "openrouter"), null);
  assert.equal(await X.unseal(`${head}:${iv}`, "openrouter"), null);
  assert.equal(await X.unseal("v1:not:base64!", "openrouter"), null);
  // The site's data partly cleared: another store, without that key.
  X.useWrapStore(memoryStore());
  assert.equal(await X.unseal(sealed, "openrouter"), null);
  X.useWrapStore(null);
});

test("keys are saved encrypted; plain keys from before are encrypted once and the plain copies removed", async () => {
  const storage = new FakeStorage();
  globalThis.localStorage = storage;
  X.useWrapStore(memoryStore());
  // As earlier versions left them: plain.
  storage.setItem("faden.ai.key", KEY);
  storage.setItem(
    "faden.ai.provider",
    JSON.stringify({ use: "custom", address: "https://a.example/v1" }),
  );
  storage.setItem("faden.ai.customKey", "other-plain-key");
  // Set up at once, before anything is decrypted or encrypted.
  assert.equal(S.aiDescribe(S.aiState().providers[1]).ready, true);
  await settle();
  // Encrypted under new names; nothing plain is left.
  assert.ok(X.isSealed(storage.getItem("faden.ai.secret.openrouter")));
  assert.ok(X.isSealed(storage.getItem("faden.ai.secret.custom")));
  assert.equal(storage.getItem("faden.ai.key"), null);
  assert.equal(storage.getItem("faden.ai.customKey"), null);
  assert.ok(!raw(storage).includes(KEY));
  assert.ok(!raw(storage).includes("other-plain-key"));
  assert.equal(await S.aiKey("openrouter"), KEY);
  assert.equal(await S.aiKey("custom"), "other-plain-key");
  assert.deepEqual(S.aiState().lost, []);
  assert.equal(S.aiState().plain, false);

  // Saved anew: encrypted, and only that.
  await S.saveAiKey("sk-or-v1-new-key-987");
  assert.ok(!raw(storage).includes("sk-or-v1-new-key-987"));
  assert.equal(await S.aiKey("openrouter"), "sk-or-v1-new-key-987");
  // An old tab writes a plain key again: read, and encrypted again. (One
  // typed there for a provider with an encrypted key replaces that one
  // the same way.)
  storage.setItem("faden.ai.key.zz", "typed-in-an-old-tab");
  S.saveAiProviders([
    ...S.aiState().providers,
    { id: "zz", kind: "openai", name: "", address: "https://z/v1", model: "m" },
  ]);
  S.aiState();
  await settle();
  assert.equal(storage.getItem("faden.ai.key.zz"), null);
  assert.equal(await S.aiKey("zz"), "typed-in-an-old-tab");

  // A provider made for a proofread sends the decrypted key.
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push(init.headers.Authorization);
    return { status: 200, text: async () => JSON.stringify({ data: {} }) };
  };
  try {
    await S.aiProvider("openrouter").checkKey();
  } finally {
    delete globalThis.fetch;
  }
  assert.deepEqual(sent, ["Bearer sk-or-v1-new-key-987"]);

  // Remove key: the encrypted copy goes.
  await S.saveAiKey(null);
  assert.equal(storage.getItem("faden.ai.secret.openrouter"), null);
  assert.equal(S.aiState().keys.openrouter, null);
  X.useWrapStore(null);
  delete globalThis.localStorage;
});

test("a saved key that can't be read any more shows as lost, sends nothing, and is replaced by typing it again", async () => {
  const storage = new FakeStorage();
  globalThis.localStorage = storage;
  X.useWrapStore(memoryStore());
  S.saveAiProviders([{ id: "openrouter", kind: "openrouter" }]);
  await S.saveAiKey(KEY);
  // The key that encrypted it is gone (site data partly cleared).
  X.useWrapStore(memoryStore());
  await S.aiCheckKeys();
  assert.deepEqual(S.aiState().lost, ["openrouter"]);
  assert.equal(S.aiInUse().ready, false);
  // A proofread would send nothing: there is no key.
  const sent = [];
  globalThis.fetch = async () => {
    sent.push(1);
    return { status: 200, text: async () => "{}" };
  };
  try {
    await assert.rejects(
      S.aiProvider("openrouter").checkKey(),
      (e) => e.kind === "no-key",
    );
  } finally {
    delete globalThis.fetch;
  }
  assert.equal(sent.length, 0);
  // Typed again: encrypted with the new key, and read.
  await S.saveAiKey(KEY);
  assert.deepEqual(S.aiState().lost, []);
  assert.equal(await S.aiKey("openrouter"), KEY);
  assert.ok(!raw(storage).includes(KEY));
  X.useWrapStore(null);
  delete globalThis.localStorage;
});

/** Encrypted the way preview builds did (v1): without the provider's id. */
async function sealV1(store, plain) {
  const key = await store.get();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(plain),
    ),
  );
  const b64 = (b) => Buffer.from(b).toString("base64");
  return `v1:${b64(iv)}:${b64(data)}`;
}

test("a key encrypted the old way (without its provider) is read once and stored again bound to it", async () => {
  const storage = new FakeStorage();
  globalThis.localStorage = storage;
  const store = memoryStore();
  X.useWrapStore(store);
  await X.seal("warm-up", "x"); // makes the key that encrypts
  storage.setItem(
    "faden.ai.providers",
    JSON.stringify([{ id: "openrouter", kind: "openrouter" }]),
  );
  storage.setItem("faden.ai.secret.openrouter", await sealV1(store, KEY));
  assert.equal(await S.aiKey("openrouter"), KEY);
  S.aiState();
  await settle();
  const again = storage.getItem("faden.ai.secret.openrouter");
  assert.ok(again.startsWith("v2:"));
  assert.equal(await S.aiKey("openrouter"), KEY);
  X.useWrapStore(null);
  delete globalThis.localStorage;
});

test("every plain key from before is encrypted or removed: none is left that no provider has", async () => {
  const storage = new FakeStorage();
  globalThis.localStorage = storage;
  X.useWrapStore(memoryStore());
  // The first version's other service, with no address: not in the list.
  storage.setItem(
    "faden.ai.provider",
    JSON.stringify({ use: "custom", address: "" }),
  );
  storage.setItem("faden.ai.customKey", "orphan-plain");
  // A key for a provider no longer in the list.
  storage.setItem("faden.ai.key.gone", "gone-plain");
  S.aiState();
  await settle();
  assert.equal(storage.getItem("faden.ai.customKey"), null);
  assert.equal(storage.getItem("faden.ai.key.gone"), null);
  // OpenRouter removed from the list; an old tab writes its key: removed.
  S.saveAiProviders([
    { id: "a1", kind: "openai", name: "", address: "https://a/v1", model: "m" },
  ]);
  storage.setItem("faden.ai.key", "old-tab-plain");
  S.aiState();
  await settle();
  assert.equal(storage.getItem("faden.ai.key"), null);
  assert.ok(!raw(storage).includes("plain"));
  X.useWrapStore(null);
  delete globalThis.localStorage;
});

test("where IndexedDB refuses while the page runs, the key is kept in plain text and the screen is told so; a browser with IndexedDB turned off can't encrypt", async () => {
  const storage = new FakeStorage();
  globalThis.localStorage = storage;
  // IndexedDB there, but it refuses (blocked, or the disk is full).
  X.useWrapStore({
    get: async () => {
      throw new DOMException("blocked", "UnknownError");
    },
    add: async () => {
      throw new DOMException("blocked", "UnknownError");
    },
  });
  S.saveAiProviders([{ id: "openrouter", kind: "openrouter" }]);
  await S.saveAiKey("sk-or-plain-zzz");
  assert.equal(storage.getItem("faden.ai.key"), "sk-or-plain-zzz");
  assert.equal(S.aiState().plain, true);
  assert.deepEqual(S.aiState().plainKeys, ["openrouter"]);
  assert.deepEqual(S.aiState().unsaved, []);
  assert.equal(await S.aiKey("openrouter"), "sk-or-plain-zzz");
  // IndexedDB turned off altogether (null): can't encrypt, from the start.
  X.useWrapStore(null);
  globalThis.indexedDB = null;
  try {
    assert.equal(X.canEncrypt(), false);
  } finally {
    delete globalThis.indexedDB;
  }
  delete globalThis.localStorage;
});

test("an OpenAI-compatible provider whose saved key can't be read is not in use, and nothing is sent to it", async () => {
  const storage = new FakeStorage();
  globalThis.localStorage = storage;
  X.useWrapStore(memoryStore());
  S.saveAiProviders([
    {
      id: "a1",
      kind: "openai",
      name: "Hosted",
      address: "https://h.example/v1",
      model: "m",
    },
  ]);
  await S.saveAiKey("hosted-key", "a1");
  assert.equal(S.aiInUse().ready, true);
  // The key that encrypted it is gone.
  X.useWrapStore(memoryStore());
  await S.aiCheckKeys();
  assert.deepEqual(S.aiState().lost, ["a1"]);
  assert.equal(S.aiInUse().ready, false);
  const sent = [];
  globalThis.fetch = async (url) => {
    sent.push(url);
    return { status: 200, text: async () => "{}" };
  };
  try {
    await assert.rejects(
      S.aiProvider("a1").complete({
        messages: [{ role: "user", content: "Teh" }],
      }),
      (e) => e.kind === "no-key" && /Enter it again/.test(e.message),
    );
    await assert.rejects(
      S.aiProvider("a1").models(),
      (e) => e.kind === "no-key",
    );
  } finally {
    delete globalThis.fetch;
  }
  assert.deepEqual(sent, []);
  X.useWrapStore(null);
  delete globalThis.localStorage;
});
