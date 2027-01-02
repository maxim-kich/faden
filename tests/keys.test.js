// The keys and what they lock (src/keys/), in Node. The same cases run in the
// browsers: tests/browser/keys.spec.ts.
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { loadTs } from "./load-ts.js";
import { cases } from "./keys-cases.js";
import { pairingCases } from "./keys-pairing-cases.js";

const parts = ["bytes", "accountKey", "items", "recovery", "cpace", "pairing"];
const files = [...parts.map((part) => `inner/${part}`), "index"];
const keys = Object.assign(
  {},
  ...(await Promise.all(files.map((file) => loadTs(`keys/${file}.ts`)))),
);
const examples = JSON.parse(
  readFileSync(new URL("keys-examples.json", import.meta.url), "utf8"),
);
for (const { name, run } of [...cases, ...pairingCases])
  test(name, () => run(keys, examples, "node"));

test("without Web Crypto or packing, it says so", async (t) => {
  const without = async (name, run) => {
    const had = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {
      value: undefined,
      configurable: true,
    });
    try {
      await t.assert.rejects(run, { reason: "not-available" });
    } finally {
      Object.defineProperty(globalThis, name, had);
    }
  };
  const account = await keys.makeAccountKey();
  const file = { kind: "file", file: "one" };
  const id = await keys.itemId(account, file);
  const { key } = await keys.makeItemKey(account, id);
  const state = { deleted: false, content: { id: "one" } };
  const lock = () => keys.lockItem(account, key, file, 1, state);
  const locked = await lock();
  await without("crypto", () => keys.accountKeyFrom(new Uint8Array(32)));
  await without("crypto", () => keys.makeAccountKey());
  const device = { account: new Uint8Array(3), now: 1 };
  const { locked: recovery } = await keys.makeRecovery(account, null);
  const old = await keys.startOldDevice({ ...device, key: account, recovery });
  const { send, digits } = await keys.startNewDevice({
    ...device,
    name: "iPhone",
  });
  await old.receive(send, 1);
  // In the middle of a pairing it isn't the message's fault.
  await without("crypto", async () => {
    t.assert.deepEqual(await old.type(digits, 1), {
      is: "ended",
      why: "failed",
    });
    await keys.makeAccountKey();
  });
  await without("CompressionStream", lock);
  await without("DecompressionStream", () =>
    keys.openItem(account, key, 1, locked),
  );
});

test("the folder list as sync makes it is locked and opens as it was", async (t) => {
  const { listHere, listUnit, NO_LIST, readList, sameList } =
    await loadTs("sync/folders.ts");
  const account = await keys.makeAccountKey();
  const item = { kind: "list" };
  const id = await keys.itemId(account, item);
  const { key } = await keys.makeItemKey(account, id);
  const writing = {
    docs: [
      { id: "one", folder: "Früh/Old" },
      { id: "two", folder: "" },
    ],
    folders: ["Früh", "Früh/Old", "Empty"],
    order: { "": ["/Früh", "two", "/Empty"] },
    scrollFolders: ["Früh"],
  };
  const { list } = listHere(writing, NO_LIST, {
    isGone: () => false,
    unlisted: () => false,
    newId: (path) => `id of ${path}`,
  });
  t.assert.equal(list.places.size, 2);
  for (const [said, sends] of [
    [list, ["a1-B2", "c3"]],
    [NO_LIST, []],
  ]) {
    const content = listUnit(said, sends);
    const state = { deleted: false, content };
    const locked = await keys.lockItem(account, key, item, 1, state);
    const opened = await keys.openItem(account, key, 1, locked);
    t.assert.deepEqual(opened, { item, ...state });
    t.assert.ok(sameList(readList(opened.content), said));
  }
});

test("the app uses only src/keys/index.ts", async (t) => {
  const src = new URL("../src/", import.meta.url);
  for (const file of readdirSync(src, { recursive: true })) {
    if (!/\.tsx?$/.test(file) || /^keys[\\/]/.test(file)) continue;
    const text = readFileSync(new URL(file, src), "utf8");
    t.assert.doesNotMatch(text, /["'][^"'\n]*keys\/inner/, file);
  }
});
