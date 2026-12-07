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
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a key is encrypted and read back; the key that encrypts can't be taken out", async () => {
  const store = memoryStore();
  X.useWrapStore(store);
  assert.equal(X.canEncrypt(), true);
  const sealed = await X.seal(KEY);
  assert.ok(X.isSealed(sealed));
  assert.ok(!sealed.includes(KEY));
  assert.ok(!sealed.includes("secret-test"));
  assert.equal(await X.unseal(sealed), KEY);
  // Each time anew: the same key never looks the same twice.
  assert.notEqual(await X.seal(KEY), sealed);
  const wrap = await store.get();
  assert.equal(wrap.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("raw", wrap));
  // A plain value (from before) reads as itself.
  assert.equal(await X.unseal("plain-key"), "plain-key");
  X.useWrapStore(null);
});

test("a key whose encrypting key is gone, or that was changed, can't be read: never read wrongly", async () => {
  X.useWrapStore(memoryStore());
  const sealed = await X.seal(KEY);
  // Changed by one character: AES-GCM refuses it.
  const [head, iv, data] = sealed.split(":");
  const flipped = `${data[0] === "A" ? "B" : "A"}${data.slice(1)}`;
  assert.equal(await X.unseal(`${head}:${iv}:${flipped}`), null);
  assert.equal(await X.unseal(`${head}:${iv}`), null);
  assert.equal(await X.unseal("v1:not:base64!"), null);
  // The site's data partly cleared: another store, without that key.
  X.useWrapStore(memoryStore());
  assert.equal(await X.unseal(sealed), null);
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
