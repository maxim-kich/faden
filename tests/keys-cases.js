// What src/keys/ must do, in one list for two runners: Node
// (tests/keys.test.js) and the three browsers (tests/browser/keys.spec.ts).
// So nothing here may need either of them. The fixed examples come from a
// second implementation, tests/keys-examples.py.

export const bytes = (hex) =>
  Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
export const hex = (data) =>
  Array.from(new Uint8Array(data), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
const count = (length, start = 0) =>
  Uint8Array.from({ length }, (_, i) => start + i);
/** Gives these bytes, one after another, where random ones are asked for. */
export const giving =
  (...list) =>
  (length) => {
    const next = list.shift();
    if (next?.length !== length) throw new Error(`asked for ${length} bytes`);
    return next;
  };
export const changed = (data, at) => {
  const copy = data.slice();
  copy[at] ^= 1;
  return copy;
};

export function equal(actual, expected, what = "") {
  const [a, b] = [actual, expected].map((v) =>
    v instanceof Uint8Array ? hex(v) : JSON.stringify(v),
  );
  if (a !== b) throw new Error(`${what}: ${a} isn't ${b}`);
}
/** `run` is refused for `reason`, and its error says nothing else. */
export async function refused(reason, run, what = reason) {
  let error;
  try {
    await run();
  } catch (e) {
    error = e;
  }
  if (!error) throw new Error(`${what}: not refused`);
  if (error.reason !== reason || error.message !== reason || error.cause)
    throw new Error(`${what}: ${error} instead of ${reason}`);
}

/** Packed by the browser, piece by piece. */
const deflated = async (pieces) =>
  new Uint8Array(
    await new Response(
      new Blob(pieces)
        .stream()
        .pipeThrough(new CompressionStream("deflate-raw")),
    ).arrayBuffer(),
  );

const FILE = { kind: "file", file: "one" };
const VERSION = { kind: "version", file: "one", version: "two" };
const LIST = { kind: "list" };
const SETTINGS = { kind: "settings" };
const WORDS = { kind: "words", device: "one" };
/** Which item an example is, by its kind and its parts. */
const itemOf = (name, [first, second]) => {
  if (name.endsWith("folder list")) return LIST;
  if (name.endsWith("settings")) return SETTINGS;
  if (name.endsWith("words")) return { kind: "words", device: first };
  return second
    ? { kind: "version", file: first, version: second }
    : { kind: "file", file: first };
};
const text = (id, markdown = "It was raining.") => ({
  deleted: false,
  content: { id, markdown },
});
const gone = (more = {}) => ({
  deleted: true,
  deletion: {
    sends: ["a1", "b2"],
    at: "2026-12-28T14:20:00.000Z",
    device: "iPhone, Safari",
    ...more,
  },
});
/** An account, a file in it and its key. */
async function start({ makeAccountKey, itemId, makeItemKey }) {
  const account = await makeAccountKey();
  const id = await itemId(account, FILE);
  return { account, id, ...(await makeItemKey(account, id)) };
}

/** Each `run` gets all of src/keys/ in one object, its inner parts too, and
 *  the examples. */
export const cases = [
  {
    name: "published examples: HKDF (RFC 5869) and AES-256-GCM (McGrew and Viega)",
    async run(k) {
      const long = (from, to) => count(to - from + 1, from);
      for (const [secret, salt, info, output] of [
        [
          new Uint8Array(22).fill(0x0b),
          long(0, 0x0c),
          long(0xf0, 0xf9),
          "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
        ],
        [
          new Uint8Array(22).fill(0x0b),
          undefined,
          new Uint8Array(),
          "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8",
        ],
      ])
        equal(await k.hkdf(secret, info, 42, salt), bytes(output), "HKDF");
      const key = await k.aesKey(
        bytes(
          "feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308",
        ),
      );
      const bound = bytes("feedfacedeadbeeffeedfacedeadbeefabaddad2");
      const inside = bytes(
        "d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39",
      );
      const nonce = "cafebabefacedbaddecaf888";
      const box = bytes(
        `${nonce}522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f66276fc6ece0f4e1768cddf8853bb2d551b`,
      );
      equal(await k.lockBox(key, bound, inside, giving(bytes(nonce))), box);
      equal(await k.openBox(key, bound, box), inside);
    },
  },
  {
    name: "fields, numbers and ids have the bytes the examples have",
    async run(k, x) {
      for (const { of, bytes: b } of x.fields)
        equal(k.fields(...of), bytes(b), `fields ${of}`);
      equal(k.u32(0xfffffffe), bytes("fffffffe"));
      equal(k.u64(2 ** 53 - 1), bytes("001fffffffffffff"));
      for (const n of [-1, 0.5, NaN, 2 ** 53, "1"]) {
        await refused("bad-input", () => k.u32(n), `u32 ${n}`);
        await refused("bad-input", () => k.u64(n), `u64 ${n}`);
      }
      await refused("bad-input", () => k.u32(2 ** 32));
      equal(k.toHex(count(16, 250)), "fafbfcfdfeff00010203040506070809");
      equal(k.idFromHex("fafbfcfdfeff00010203040506070809"), count(16, 250));
      for (const no of ["", "FAFBFCFDFEFF00010203040506070809", "0".repeat(33)])
        await refused("bad-input", () => k.idFromHex(no), no);
    },
  },
  {
    name: "one account key always gives the same keys and ids",
    async run(k, x) {
      const { account: a, items } = x;
      const account = await k.accountKeyFrom(bytes(a.key));
      equal(account.bytesToKeep(), bytes(a.key));
      equal(account.set, bytes(a.set), "key set");
      // If this one changes, the server takes nothing more for the account.
      equal(account.proofForServer(), bytes(a.serverProof), "server proof");
      const sign = (key) => crypto.subtle.sign("HMAC", key, count(3));
      for (const name of ["ids", "proofs"])
        equal(
          hex(await sign(account[name])),
          hex(await sign(await k.hmacKey(bytes(a[name])))),
          name,
        );
      const box = await k.lockBox(
        account.itemKeys,
        count(1),
        count(2),
        count.bind(null, 12),
      );
      equal(
        await k.openBox(await k.aesKey(bytes(a.itemKeys)), count(1), box),
        count(2),
      );
      // If one of these ever changes, every file is on the server twice.
      const [file, version] = items.version.parts;
      equal(
        await k.itemId(account, { kind: "file", file }),
        bytes(items.file.id),
      );
      equal(
        await k.itemId(account, { kind: "version", file, version }),
        bytes(items.version.id),
      );
    },
  },
  {
    name: "an account key doesn't show its bytes",
    async run(k) {
      const key = count(32, 65);
      const account = await k.accountKeyFrom(key);
      const shown = `${JSON.stringify(account)} ${account} ${Object.values(account)}`;
      if (shown.includes("65,66,67") || shown.includes('"0":65'))
        throw new Error("the key can be seen");
      // Nor can the caller's array change it afterwards.
      key.fill(0);
      account.bytesToKeep().fill(0);
      const { set } = account;
      account.set.fill(0);
      equal(account.set, set);
      equal(account.bytesToKeep(), count(32, 65));
      const proof = account.proofForServer();
      account.proofForServer().fill(0);
      equal(account.proofForServer(), proof);
      for (const part of [account.ids, account.itemKeys, account.proofs])
        equal(part.extractable, false);
      await refused("bad-input", () => k.accountKeyFrom(count(31)));
    },
  },
  {
    name: "every kind of item is locked as in the examples, and opens",
    async run(k, x) {
      const account = await k.accountKeyFrom(bytes(x.account.key));
      const id = bytes(x.itemKey.id);
      const made = await k.makeItemKeyWith(
        account,
        id,
        giving(bytes(x.itemKey.key), bytes(x.itemKey.nonce)),
      );
      equal(made.locked, bytes(x.itemKey.locked), "item key");
      const opened = await k.openItemKey(account, id, made.locked);
      equal(opened.key.extractable, false);
      equal(opened.id, id);
      for (const [name, e] of Object.entries(x.items)) {
        const item = itemOf(name, e.parts);
        equal(await k.itemId(account, item), bytes(e.id), name);
        const { key } = await k.makeItemKeyWith(
          account,
          bytes(e.id),
          giving(bytes(x.itemKey.key), bytes(x.itemKey.nonce)),
        );
        const locked = await k.lockPacked(
          account,
          key,
          item,
          e.version,
          e.deleted,
          bytes(e.packed),
          giving(bytes(x.nonce)),
        );
        equal(locked, bytes(e.locked), name);
        const json = JSON.parse(e.json);
        equal(
          await k.openItem(account, key, e.version, locked),
          e.deleted
            ? { item, deleted: true, deletion: json }
            : { item, deleted: false, content: json },
          name,
        );
      }
    },
  },
  {
    name: "what is locked here opens here, and is never the same twice",
    async run(k) {
      const { account, key: fileKey } = await start(k);
      const other = await k.makeItemKey(
        account,
        await k.itemId(account, VERSION),
      );
      const content = { file: "one", revision: { id: "two", name: "Früh 😀" } };
      const list = await k.makeItemKey(account, await k.itemId(account, LIST));
      // Fields beside the three are for sync to judge, not checked here.
      const folders = { folders: [], places: [], sends: ["a"], more: 1 };
      const entries = { entries: { a: null, ["__proto__"]: 1 }, more: 1 };
      const days = { device: "one", days: { "2026-12-30": {} }, more: 1 };
      const [settings, words] = await Promise.all(
        [SETTINGS, WORDS].map(async (item) =>
          k.makeItemKey(account, await k.itemId(account, item)),
        ),
      );
      for (const [item, key, state] of [
        [FILE, fileKey, text("one", "x\ud83d\ufeff\u0000")],
        [FILE, fileKey, gone({ sends: [] })],
        [VERSION, other.key, { deleted: false, content }],
        [VERSION, other.key, gone()],
        [LIST, list.key, { deleted: false, content: folders }],
        [SETTINGS, settings.key, { deleted: false, content: entries }],
        [WORDS, words.key, { deleted: false, content: days }],
      ]) {
        const locked = await k.lockItem(account, key, item, 3, state);
        equal(await k.openItem(account, key, 3, locked), {
          item,
          ...state,
        });
        const again = await k.lockItem(account, key, item, 3, state);
        if (hex(again.slice(1, 13)) === hex(locked.slice(1, 13)))
          throw new Error("a nonce was used twice");
      }
    },
  },
  {
    name: "another account, item, version or key doesn't open",
    async run(k) {
      const { account, id, key, locked: lockedKey } = await start(k);
      const locked = await k.lockItem(account, key, FILE, 5, text("one"));
      await k.openItem(account, key, 5, locked);
      const stranger = await k.makeAccountKey();
      const version = await k.itemId(account, VERSION);
      const no = (run) => refused("cannot-open", run);
      const ofVersion = (await k.makeItemKey(account, version)).key;
      const another = (await k.makeItemKey(account, id)).key;
      const strange = (await k.makeItemKey(stranger, id)).key;
      // The right bytes as a key, but for another item or account.
      const asVersion = new k.ItemKey(account, version, key.key);
      const asStranger = new k.ItemKey(stranger, id, key.key);
      await no(() => k.openItem(account, key, 4, locked));
      await no(() => k.openItem(account, key, 6, locked));
      await no(() => k.openItem(account, ofVersion, 5, locked));
      await no(() => k.openItem(account, another, 5, locked));
      await no(() => k.openItem(account, asVersion, 5, locked));
      await no(() => k.openItem(stranger, strange, 5, locked));
      await no(() => k.openItem(stranger, asStranger, 5, locked));
      // A key says whose it is, so a mix-up is noticed before.
      const mixed = (run) => refused("bad-input", run);
      await mixed(() => k.openItem(stranger, key, 5, locked));
      await mixed(() => k.lockItem(stranger, key, FILE, 5, text("one")));
      await mixed(() => k.lockItem(account, ofVersion, FILE, 5, text("one")));
      await no(() => k.openItemKey(stranger, id, lockedKey));
      await no(() => k.openItemKey(account, version, lockedKey));
    },
  },
  {
    name: "every single changed byte is refused",
    async run(k) {
      const { account, id, key, locked: lockedKey } = await start(k);
      const locked = await k.lockItem(account, key, FILE, 5, gone());
      const first = await k.makeRecovery(account, null);
      const recovery = await k.makeRecovery(account, first.locked);
      const reason = (i) => (i ? "cannot-open" : "damaged");
      for (const [data, open, why] of [
        [locked, (b) => k.openItem(account, key, 5, b), reason],
        [lockedKey, (b) => k.openItemKey(account, id, b), reason],
        [recovery.locked, (b) => k.checkRecovery(account, b), () => "damaged"],
        [
          recovery.locked,
          (b) => k.openRecovery(recovery.code, account.set, b),
          (i) => (i && i < 65 ? "cannot-open" : "damaged"),
        ],
      ]) {
        await open(data);
        for (let i = 0; i < data.length; i++)
          await refused(why(i), () => open(changed(data, i)), `byte ${i}`);
        // A newer format is told apart, however long it is.
        const newer = data.slice();
        newer[0] = 2;
        await refused("newer-format", () => open(newer));
        await refused("newer-format", () => open(newer.slice(0, 1)));
        await refused("damaged", () => open(data.slice(0, 0)));
        await refused("damaged", () => open(data.slice(0, 20)));
      }
      const longer = (data) => k.join(data, count(1));
      await refused("damaged", () =>
        k.openItemKey(account, id, longer(lockedKey)),
      );
      await refused("damaged", () =>
        k.checkRecovery(account, longer(recovery.locked)),
      );
    },
  },
  {
    name: "what is locked rightly but made wrongly is refused",
    async run(k, x, where) {
      const account = await k.accountKeyFrom(bytes(x.account.key));
      const key = await k.openItemKey(
        account,
        bytes(x.refusedId),
        bytes(x.itemKey.locked),
      );
      for (const e of x.refused) {
        // Node ignores what follows a packed text. The app never runs there.
        if (e.where && e.where !== where) continue;
        const its = e.id ? new k.ItemKey(account, bytes(e.id), key.key) : key;
        await refused(
          e.reason,
          () => k.openItem(account, its, x.refusedVersion, bytes(e.locked)),
          e.name,
        );
      }
    },
  },
  {
    name: "an item changed right after the call is locked as it was",
    async run(k) {
      const { account, key } = await start(k);
      const item = { ...FILE };
      const state = text("one");
      const locking = k.lockItem(account, key, item, 1, state);
      item.file = "another";
      state.deleted = true;
      state.content.id = "another";
      equal(await k.openItem(account, key, 1, await locking), {
        item: FILE,
        ...text("one"),
      });
    },
  },
  {
    name: "a failure of the browser's own is told as one, by every function",
    async run(k) {
      const { account, id, key, locked: lockedKey } = await start(k);
      const locked = await k.lockItem(account, key, FILE, 1, text("one"));
      const { code, locked: box } = await k.makeRecovery(account, null);
      const device = { account: count(3), now: 1 };
      for (const [method, name, ...given] of [
        ["importKey", "makeAccountKey"],
        ["importKey", "accountKeyFrom", count(32)],
        ["sign", "itemId", account, FILE],
        ["encrypt", "makeItemKey", account, id],
        ["importKey", "openItemKey", account, id, lockedKey],
        ["encrypt", "lockItem", account, key, FILE, 1, text("one")],
        ["sign", "openItem", account, key, 1, locked],
        ["digest", "checkCode", code],
        ["sign", "makeRecovery", account, null],
        ["verify", "checkRecovery", account, box],
        ["verify", "compareRecovery", account, box, box],
        ["importKey", "openRecovery", code, account.set, box],
        ["generateKey", "startNewDevice", { ...device, name: "iPhone" }],
        [
          "verify",
          "startOldDevice",
          { ...device, key: account, recovery: box },
        ],
      ]) {
        const { subtle } = crypto;
        Object.defineProperty(subtle, method, {
          configurable: true,
          value: async () => {
            throw new DOMException("It rained.", "OperationError");
          },
        });
        try {
          await refused("failed", () => k[name](...given), name);
        } finally {
          delete subtle[method];
        }
        await k[name](...given);
      }
    },
  },
  {
    name: "nothing wrong is locked in the first place",
    async run(k) {
      const { account, id, key } = await start(k);
      const lock = (item, version, state) => () =>
        k.lockItem(account, key, item, version, state);
      const no = (run, what) => refused("bad-input", run, what);
      for (const version of [0, -1, 1.5, 2 ** 53, undefined])
        await no(lock(FILE, version, text("one")), `version ${version}`);
      for (const name of ["", "a\ud83d", "\udc00", "x".repeat(1001)])
        await no(lock({ kind: "file", file: name }, 1, text(name)), "an id");
      await no(lock(FILE, 1, text("two")), "another file's content");
      await no(lock(VERSION, 1, text("one")), "a file as a version");
      for (const more of [
        { text: "It was raining." },
        { sends: Array(21).fill("a") },
        { sends: ["It was"] },
        { sends: [""] },
        { at: "yesterday" },
        { at: "2026-13-28T14:20:00.000Z" },
        { at: "2026-02-30T14:20:00.000Z" },
        { device: "" },
        { device: "é".repeat(101) },
        { device: undefined },
        { sends: Array(3) },
        { device: 5n },
        { toJSON: () => ({}) },
      ])
        await no(lock(FILE, 1, gone(more)), Object.keys(more).join());
      const list = await k.makeItemKey(account, await k.itemId(account, LIST));
      const folders = { folders: [], places: [], sends: [] };
      const lockList = (state) => () =>
        k.lockItem(account, list.key, LIST, 1, state);
      await lockList({ deleted: false, content: folders })();
      await no(lockList(gone()), "a deleted folder list");
      for (const field of Object.keys(folders))
        for (const value of [undefined, {}, "", null])
          await no(
            lockList({
              deleted: false,
              content: { ...folders, [field]: value },
            }),
            `a folder list with ${value} as ${field}`,
          );
      await no(lockList(text("one")), "a file as the folder list");
      const name = { device: "one" };
      for (const [item, good, bad] of [
        [SETTINGS, { entries: {} }, [{}, { entries: [] }, { entries: null }]],
        [
          WORDS,
          { ...name, days: {} },
          [
            name,
            { days: {} },
            { ...name, days: [] },
            { ...name, days: null },
            { device: "two", days: {} },
          ],
        ],
      ]) {
        const its = await k.makeItemKey(account, await k.itemId(account, item));
        const lockIt = (state) => () =>
          k.lockItem(account, its.key, item, 1, state);
        await lockIt({ deleted: false, content: good })();
        await no(lockIt(gone()), `deleted ${item.kind}`);
        for (const content of [...bad, { id: "one" }])
          await no(
            lockIt({ deleted: false, content }),
            `${item.kind}: ${JSON.stringify(content)}`,
          );
      }
      await no(() => k.itemId(account, { ...WORDS, device: "" }), "no name");
      const circle = { id: "one" };
      circle.circle = circle;
      for (const content of [
        circle,
        { id: "one", big: 1n },
        { id: "one", toJSON: () => ({ id: "two" }) },
        { id: "one", toJSON: () => undefined },
      ])
        await no(lock(FILE, 1, { deleted: false, content }), "not JSON");
      await no(() => k.makeItemKey(account, id.slice(1)));
      // A leading byte order mark belongs to an id like any other character.
      const marked = { kind: "file", file: "\ufeffone" };
      const its = await k.makeItemKey(account, await k.itemId(account, marked));
      const locked = await k.lockItem(
        account,
        its.key,
        marked,
        1,
        text("\ufeffone"),
      );
      const opened = await k.openItem(account, its.key, 1, locked);
      equal(opened.item, marked);
    },
  },
  {
    name: "each limit is where it is said to be",
    async run(k) {
      const { account, key } = await start(k);
      const lock = (state) => k.lockItem(account, key, FILE, 1, state);
      const opens = async (state) => {
        const { item, ...opened } = await k.openItem(
          account,
          key,
          1,
          await lock(state),
        );
        equal(item, FILE);
        return opened;
      };
      // A deletion's fields.
      for (const more of [
        { sends: Array(20).fill("a".repeat(64)) },
        { device: "é".repeat(100) },
      ])
        equal(await opens(gone(more)), gone(more));
      for (const more of [
        { sends: Array(21).fill("a") },
        { sends: ["a".repeat(65)] },
        { device: `${"é".repeat(100)}a` },
      ])
        await refused("bad-input", () => lock(gone(more)));
      // An id.
      const long = { kind: "file", file: "é".repeat(500) };
      await k.itemId(account, long);
      await refused("bad-input", () =>
        k.itemId(account, { ...long, file: `${long.file}a` }),
      );
      // Locked: 10,000,000 bytes, of which 39 aren't the packed content.
      const packed = (length) =>
        k.lockPacked(
          account,
          key,
          FILE,
          1,
          false,
          new Uint8Array(length).fill(255),
          k.browserRandom,
        );
      const most = await packed(10_000_000 - 39);
      equal(most.length, 10_000_000);
      await refused("damaged", () => k.openItem(account, key, 1, most));
      await refused("too-large", () => packed(10_000_000 - 38));
      await refused("too-large", () =>
        k.openItem(account, key, 1, k.join(most, count(1))),
      );
      // Unpacked: 64,000,000 bytes, of which 26 aren't the text.
      const zeros = "0".repeat(64_000_000 - 26);
      const { content } = await opens(text("one", zeros));
      equal(content.markdown === zeros, true);
      await refused("too-large", () => lock(text("one", `${zeros}0`)));
      const over = await k.lockPacked(
        account,
        key,
        FILE,
        1,
        false,
        await deflated(['{"id":"one","markdown":"', zeros, '0"}']),
        k.browserRandom,
      );
      await refused("too-large", () => k.openItem(account, key, 1, over));
    },
  },
  {
    name: "unpacking stops soon after the limit, however much there is",
    async run(k) {
      const { account, key } = await start(k);
      // 400 MB of zeros in 400 kB. A text this long is never made here.
      const mega = new Uint8Array(1_000_000).fill(48);
      const packed = await deflated(Array(400).fill(mega));
      const bomb = await k.lockPacked(
        account,
        key,
        FILE,
        1,
        false,
        packed,
        k.browserRandom,
      );
      // How much the browser's unpacker was given, and what came out of it.
      const Real = DecompressionStream;
      let given = 0;
      let out = 0;
      globalThis.DecompressionStream = class {
        constructor(format) {
          const real = new Real(format);
          const writer = real.writable.getWriter();
          const reader = real.readable.getReader();
          this.writable = new WritableStream({
            write(piece) {
              given += piece.length;
              return writer.write(piece);
            },
            close: () => writer.close(),
            abort: (why) => writer.abort(why),
          });
          this.readable = new ReadableStream(
            {
              async pull(to) {
                const { done, value } = await reader.read();
                if (done) return to.close();
                out += value.length;
                to.enqueue(value);
              },
            },
            { highWaterMark: 0 },
          );
        }
      };
      try {
        await refused("too-large", () => k.openItem(account, key, 1, bomb));
      } finally {
        globalThis.DecompressionStream = Real;
      }
      // 64 MB are 62 kB packed: four pieces, and one on its way.
      if (given > 100_000 || out > 90_000_000)
        throw new Error(`${given} bytes went in, ${out} came out`);
    },
  },
  {
    name: "a content or a header cut anywhere is refused",
    async run(k, x) {
      const account = await k.accountKeyFrom(bytes(x.account.key));
      const { key } = await k.makeItemKey(account, bytes(x.itemKey.id));
      const { parts, packed } = x.items.file;
      const item = { kind: "file", file: parts[0] };
      const whole = bytes(packed);
      for (let length = 0; length < whole.length; length++) {
        const cut = await k.lockPacked(
          account,
          key,
          item,
          1,
          false,
          whole.slice(0, length),
          k.browserRandom,
        );
        await refused(
          "damaged",
          () => k.openItem(account, key, 1, cut),
          `the content after ${length}`,
        );
      }
      const locked = bytes(x.items.file.locked);
      for (let length = 0; length < 40; length++)
        await refused(
          length < 29 ? "damaged" : "cannot-open",
          () => k.openItem(account, key, 1, locked.slice(0, length)),
          `the locked item after ${length}`,
        );
    },
  },
  {
    name: "a recovery key is written as in the examples, and read however it is typed",
    async run(k, x) {
      for (const { key, code } of x.codes) {
        equal(await k.writeCode(bytes(key)), code);
        await k.checkCode(code);
      }
      const account = await k.accountKeyFrom(bytes(x.account.key));
      const locked = bytes(x.recovery.first);
      const { code } = x.recovery;
      const open = (typed) => k.openRecovery(typed, account.set, locked);
      for (const typed of [
        code,
        code.toLowerCase(),
        code.replaceAll("-", ""),
        ` ${code.replaceAll("-", " ")}\r\n`,
        code.replaceAll("-", " \u2013 \u00a0"),
        code.replaceAll("-", "\u2011").replaceAll("1", "l"),
        code.replaceAll("1", "I").replaceAll("0", "o"),
      ])
        equal((await open(typed)).account.bytesToKeep(), bytes(x.account.key));
      // Every separator there is, and what lies next to them.
      const span = (from, to = from) =>
        Array.from({ length: to - from + 1 }, (_, i) =>
          String.fromCharCode(from + i),
        );
      for (const separator of [
        ...span(0x09, 0x0d),
        ...span(0x2000, 0x200b),
        ...span(0x2010, 0x2015),
        ..."\u0020\u002d\u00a0\u00ad\u2028\u2029\u202f\u2060\u2212\u3000\ufe63\ufeff\uff0d",
      ])
        await k.checkCode(code.replaceAll("-", separator));
      for (const no of "\u0008\u000e\u001f!,._/+\u200c\u200d\u200f\u2016\u202a\u205f\u2061\u3001")
        await refused(
          "code-character",
          () => k.checkCode(code.replaceAll("-", no)),
          `U+${no.charCodeAt(0).toString(16)}`,
        );
      const zeros = x.codes[1].code;
      await k.checkCode(zeros.replaceAll("0", "O").replaceAll("1", "i"));
      for (const [reason, typed] of [
        ["code-character", code.replace("S", "U")],
        ["code-character", code.replace("S", "u")],
        ["code-character", code.replace("S", "*")],
        // They look like S and K, and turn into them as capitals.
        ["code-character", code.replace("S", "\u017f")],
        ["code-character", code.replace("S", "\u212a")],
        ["code-short", code.slice(0, -1)],
        ["code-short", ""],
        ["code-long", `${code}1`],
      ]) {
        await refused(reason, () => k.checkCode(typed), typed);
        await refused(reason, () => open(typed), typed);
      }
    },
  },
  {
    name: "a wrong character or two swapped ones in a recovery key are noticed",
    async run(k, x) {
      const code = x.recovery.code.replaceAll("-", "");
      const all = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
      const wrong = [];
      for (let i = 0; i < code.length; i++) {
        for (const c of all)
          if (c !== code[i])
            wrong.push(code.slice(0, i) + c + code.slice(i + 1));
        if (i && code[i] !== code[i - 1])
          wrong.push(
            code.slice(0, i - 1) + code[i] + code[i - 1] + code.slice(i + 1),
          );
      }
      let missed = 0;
      for (const typed of wrong)
        await k.checkCode(typed).then(
          () => missed++,
          (e) => equal(e.reason, "code-mistyped"),
        );
      // About one in 4,000 can't be noticed: 12 bits of checksum.
      if (missed > 3) throw new Error(`${missed} of ${wrong.length} missed`);
    },
  },
  {
    name: "the account key is locked with a recovery key as in the examples",
    async run(k, x) {
      const account = await k.accountKeyFrom(bytes(x.account.key));
      const { key, nonce, code, first, last } = x.recovery;
      for (const [number, expected] of [
        [1, first],
        [2 ** 32 - 1, last],
      ]) {
        const made = await k.makeNumbered(
          account,
          number,
          giving(bytes(key), bytes(nonce)),
        );
        equal(made.locked, bytes(expected));
        equal([made.code, made.number], [code, number]);
        const opened = await k.openRecovery(code, account.set, made.locked);
        equal(opened.account.bytesToKeep(), bytes(x.account.key));
        equal(opened.number, number);
        equal(await k.checkRecovery(account, made.locked), number);
      }
    },
  },
  {
    name: "each new recovery key follows the one before, once that is checked",
    async run(k, x) {
      const account = await k.accountKeyFrom(bytes(x.account.key));
      const one = await k.makeRecovery(account, null);
      const two = await k.makeRecovery(account, one.locked);
      equal([one.number, two.number], [1, 2]);
      const almost = await k.makeNumbered(
        account,
        2 ** 32 - 2,
        k.browserRandom,
      );
      const last = await k.makeRecovery(account, almost.locked);
      equal(last.number, 2 ** 32 - 1);
      await refused("last-number", () => k.makeRecovery(account, last.locked));
      // "None yet" has to be said: it starts again at number 1.
      await refused("bad-input", () => k.makeRecovery(account, undefined));
      const stranger = bytes(x.recovery.otherAccount);
      await refused("damaged", () => k.makeRecovery(account, stranger));
      await refused("damaged", () =>
        k.makeRecovery(account, changed(one.locked, 80)),
      );
      // A newer kind may have another code: it is told before the code is read.
      const newer = one.locked.slice();
      newer[0] = 2;
      await refused("newer-format", () =>
        k.openRecovery("a newer kind of code", account.set, newer),
      );
    },
  },
  {
    name: "only the right recovery key opens, and only its own account",
    async run(k, x) {
      const account = await k.accountKeyFrom(bytes(x.account.key));
      const old = await k.makeRecovery(account, null);
      const now = await k.makeRecovery(account, old.locked);
      await refused("cannot-open", () =>
        k.openRecovery(old.code, account.set, now.locked),
      );
      // An old one passed off as the newest: its number is bound.
      const renumbered = old.locked.slice();
      renumbered[4] = 2;
      await refused("cannot-open", () =>
        k.openRecovery(old.code, account.set, renumbered),
      );
      await refused("damaged", () => k.checkRecovery(account, renumbered));
      const other = await k.accountKeyFrom(bytes(x.otherAccount));
      const theirs = bytes(x.recovery.otherAccount);
      await k.openRecovery(x.recovery.code, other.set, theirs);
      await refused("cannot-open", () =>
        k.openRecovery(x.recovery.code, account.set, theirs),
      );
      await refused("damaged", () => k.checkRecovery(account, theirs));
    },
  },
  {
    name: "a signed-in device takes only a newer recovery key it can check",
    async run(k) {
      const account = await k.makeAccountKey();
      const one = await k.makeRecovery(account, null);
      const two = await k.makeRecovery(account, one.locked);
      const twin = await k.makeRecovery(account, one.locked);
      const compare = (mine, theirs) =>
        k.compareRecovery(account, mine.locked, theirs.locked);
      equal(await compare(one, two), "newer");
      equal(await compare(two, two), "same");
      equal(await compare(two, one), "older");
      equal(await compare(two, twin), "different");
      // Made-up bytes with the highest number, which would lock the writer
      // out for good if a device took them.
      const made = crypto.getRandomValues(new Uint8Array(97));
      made.set([1, 255, 255, 255, 255]);
      await refused("damaged", () => compare(one, { locked: made }));
      const none = two.locked.slice();
      none.fill(0, 1, 5);
      await refused("damaged", () => compare(one, { locked: none }));
    },
  },
];
