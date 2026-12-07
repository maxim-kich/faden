// Proofreads kept across a reload (src/core/proofreadKeep.ts and `restore`
// in src/core/proofreadJobs.ts): what is written, what comes back, and the
// rules that keep it safe. A memory store stands for the device's, a fake
// provider for the model, and a second engine for the page after a reload.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const P = await loadTs("core/proofread.ts");
const J = await loadTs("core/proofreadJobs.ts");
const K = await loadTs("core/proofreadKeep.ts");

/** The device's store, in memory, copying what it is given. */
function memoryStore() {
  const map = new Map();
  return {
    map,
    put: async (id, record) => void map.set(id, structuredClone(record)),
    remove: async (id) => void map.delete(id),
  };
}

/** A provider that answers each request with `respond(blocks, signal)`
 *  and counts the requests. */
function fakeProvider(respond) {
  const asked = [];
  return {
    asked,
    provider: {
      name: "OpenRouter",
      checkKey: async () => ({ creditLeft: null }),
      async complete(request) {
        const blocks = JSON.parse(request.messages[1].content).blocks;
        asked.push(blocks);
        const data = await respond(blocks, request.signal);
        return { text: JSON.stringify(data), data, model: "fake" };
      },
    },
  };
}
/** Each block's "teh" made "the". */
const fixTeh = (blocks) => ({
  edits: blocks
    .filter((b) => b.text.includes("teh"))
    .map((b) => ({
      block: b.n,
      original: "teh",
      replacement: "the",
      context: "teh",
      kind: "spelling",
      reason: "Misspelled.",
    })),
});
/** Never answers; fails when aborted. */
const hang = (signal) =>
  new Promise((_, reject) =>
    signal.addEventListener("abort", () => reject(new Error("aborted"))),
  );
const settle = async () => {
  for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 0));
};
const env = (provider, extra = {}) => ({
  provider,
  hasKey: true,
  online: true,
  resume: true,
  ...extra,
});

function engine(store, extra) {
  // Records written as soon as anything changes (the app waits for the
  // writer to pause).
  const proofreads = J.createProofreads({ store, extra, quiet: 0 });
  const events = [];
  proofreads.subscribe((e) => events.push(e));
  return { proofreads, events };
}

/** A ready proofread of `md` with every "teh" suggested as "the". */
async function readyProofread(md, store = memoryStore()) {
  const { proofreads, events } = engine(store);
  const { provider } = fakeProvider(fixTeh);
  const started = proofreads.start({
    docId: "doc",
    markdown: md,
    range: null,
    provider,
    hasKey: true,
    online: true,
  });
  assert.equal(started.ok, true);
  await settle();
  assert.ok(events.some((e) => e.type === "ready"));
  return { proofreads, events, store, job: started.job };
}

test("waiting suggestions are kept, and come back as they were after a reload", async () => {
  const md = "One teh cat.\n\nTwo teh dogs.\n\nThree teh birds.";
  const { proofreads, store, job } = await readyProofread(md);
  const before = proofreads.suggestions("doc");
  assert.equal(before.length, 3);
  const record = store.map.get(job.id);
  assert.equal(record.v, K.KEPT_VERSION);
  assert.equal(record.kind, "ready");
  // Its text's fingerprint, never the text.
  assert.deepEqual(record.text, K.fingerprint(md));
  assert.ok(!JSON.stringify(record).includes("cat."));
  assert.equal(record.suggestions.length, 3);
  assert.equal(K.readKept(record, Date.now())?.id, job.id);
  // Nothing but the record of the proofread.
  assert.deepEqual([...store.map.keys()], [job.id]);

  // The page again, from what was kept.
  const after = engine(store);
  await after.proofreads.restore(
    K.readKept(store.map.get(job.id), Date.now()),
    md,
    env(fakeProvider(fixTeh).provider),
  );
  const restored = after.events.find((e) => e.type === "restored");
  assert.equal(restored.count, 3);
  assert.equal(restored.dropped, 0);
  assert.deepEqual(after.proofreads.suggestions("doc"), before);
  assert.equal(after.proofreads.jobs("doc")[0].status, "ready");
  // Accept and reject work as before, and what is kept follows.
  const [a, b, c] = after.proofreads.suggestions("doc");
  const made = after.proofreads.accept(a.id, md);
  assert.equal(made.after, "One the cat.\n\nTwo teh dogs.\n\nThree teh birds.");
  await settle();
  assert.deepEqual(
    store.map.get(job.id).suggestions.map((s) => s.id),
    [b.id, c.id],
  );
  assert.deepEqual(store.map.get(job.id).text, K.fingerprint(made.after));
  after.proofreads.reject(b.id);
  after.proofreads.reject(c.id);
  await settle();
  // All decided: nothing is kept.
  assert.equal(store.map.size, 0);
});

test("a kept proofread comes back only onto the very text it was kept for", async () => {
  const md = "One teh cat.\n\nTwo teh dogs.\n\nThree teh birds.";
  // Any change elsewhere, however small or far away: nothing comes back,
  // and nothing of it stays kept.
  for (const now of [
    md.replace("Two teh", "Two the"),
    `New line.\n\n${md}`,
    md.replace("birds", "bird"),
  ]) {
    const { store, job } = await readyProofread(md);
    const after = engine(store);
    await after.proofreads.restore(
      K.readKept(store.map.get(job.id), Date.now()),
      now,
      env(fakeProvider(fixTeh).provider),
    );
    assert.deepEqual(after.proofreads.suggestions("doc"), [], now);
    assert.ok(!after.events.some((e) => e.type === "restored"));
    await settle();
    assert.equal(store.map.size, 0, now);
  }
  // Only the line breaks and spaces at its very end may differ (one form
  // writes a final line break, the other doesn't).
  const { store, job } = await readyProofread(md);
  const after = engine(store);
  await after.proofreads.restore(
    K.readKept(store.map.get(job.id), Date.now()),
    `${md}\n`,
    env(fakeProvider(fixTeh).provider),
  );
  assert.equal(after.proofreads.suggestions("doc").length, 3);
});

test("a suggestion is never carried into another paragraph that reads the same", async () => {
  const md = "She read every day.\n\nShe read yesterday.";
  const store = memoryStore();
  const { proofreads } = engine(store);
  const { provider } = fakeProvider((blocks) => ({
    edits: blocks
      .filter((b) => b.text === "She read every day.")
      .map((b) => ({
        block: b.n,
        original: "read",
        replacement: "reads",
        context: "She read every",
        kind: "grammar",
        reason: "Every day: the present.",
      })),
  }));
  const { job } = proofreads.start({
    docId: "doc",
    markdown: md,
    range: null,
    provider,
    hasKey: true,
    online: true,
  });
  await settle();
  const record = K.readKept(store.map.get(job.id), Date.now());
  assert.equal(record.suggestions.length, 1);
  // The paragraphs swapped while the page was closed: "read" is still at
  // the kept place, now in the other sentence.
  const swapped = "She read yesterday.\n\nShe read every day.";
  const after = engine(store);
  await after.proofreads.restore(record, swapped, env(provider));
  assert.deepEqual(after.proofreads.suggestions("doc"), []);
  assert.equal(after.proofreads.acceptAll("doc", swapped), null);
  await settle();
  assert.equal(store.map.size, 0);
});

test("a record of another format, too old, or that doesn't hold up is not used", async () => {
  const md = "One teh cat.";
  const { store, job } = await readyProofread(md);
  const record = store.map.get(job.id);
  const now = Date.now();
  assert.ok(K.readKept(record, now));
  assert.equal(K.readKept({ ...record, v: 2 }, now), null);
  assert.equal(K.readKept({ ...record, v: undefined }, now), null);
  assert.equal(K.readKept("not a record", now), null);
  assert.equal(K.readKept(null, now), null);
  assert.equal(K.readKept({ ...record, kind: "other" }, now), null);
  assert.equal(
    K.readKept(record, record.savedAt + (K.KEPT_DAYS + 1) * 86400000),
    null,
  );
  // A suggestion whose words can't fit its place, or past the text.
  assert.equal(
    K.readKept(
      {
        ...record,
        suggestions: [{ ...record.suggestions[0], original: "cat!" }],
      },
      now,
    ),
    null,
  );
  assert.equal(
    K.readKept(
      {
        ...record,
        suggestions: [{ ...record.suggestions[0], from: 99, to: 102 }],
      },
      now,
    ),
    null,
  );
  assert.equal(K.readKept({ ...record, range: { from: 5, to: 2 } }, now), null);
  // The key is never in it.
  assert.ok(!JSON.stringify(record).includes("key"));
});

/** Three paragraphs, each sent in a request of its own. */
const long = ["Alpha", "Beta", "Gamma"]
  .map((name) => `${name} teh start. ${"word ".repeat(1400)}end.`)
  .join("\n\n");

/** A proofread of `long` reloaded after its first piece was answered. */
async function reloadedMidway() {
  const store = memoryStore();
  const first = engine(store);
  const { provider, asked } = fakeProvider((blocks, signal) =>
    blocks[0].text.startsWith("Alpha") ? fixTeh(blocks) : hang(signal),
  );
  const { job } = first.proofreads.start({
    docId: "doc",
    markdown: long,
    range: null,
    provider,
    hasKey: true,
    online: true,
  });
  await settle();
  // Alpha twice (each piece is read twice), Beta and Gamma once each.
  assert.equal(asked.length, 4);
  const kept = structuredClone(store.map.get(job.id));
  assert.equal(kept.kind, "running");
  assert.equal(kept.pieces, 3);
  assert.deepEqual(kept.done, [0]);
  assert.equal(kept.requests, 4);
  assert.equal(kept.most, P.maxRequests(3));
  assert.equal(kept.edits.length, 1);
  // The page goes: what it had in flight is lost with it.
  first.proofreads.cancel(job.id);
  await settle();
  store.map.set(job.id, kept);
  return { store, job, kept };
}

test("a proofread reloaded midway asks only the pieces not answered, and finishes", async () => {
  const { store, job, kept } = await reloadedMidway();
  const after = engine(store);
  const { provider, asked } = fakeProvider(fixTeh);
  await after.proofreads.restore(
    K.readKept(kept, Date.now()),
    long,
    env(provider),
  );
  await settle();
  // Only Beta and Gamma, each read twice.
  assert.deepEqual(asked.map((blocks) => blocks[0].text.slice(0, 5)).sort(), [
    "Beta ",
    "Beta ",
    "Gamma",
    "Gamma",
  ]);
  const ready = after.events.find((e) => e.type === "ready");
  assert.equal(ready.count, 3);
  assert.equal(ready.failed, null);
  assert.equal(
    after.proofreads.suggestions("doc").length,
    3,
    "the answered piece's suggestion is kept too",
  );
  // The requests made before count: 3 before, 2 since.
  const running = after.events.filter((e) => e.type === "restored");
  assert.equal(running[0].job.status, "running");
  assert.equal(running[0].job.piecesDone, 1);
  assert.equal(store.map.get(job.id).kind, "ready");
});

test("a proofread that went on too often, or made its most requests, ends with what it has", async () => {
  for (const change of [
    { resumes: K.MOST_RESUMES },
    { requests: P.maxRequests(3) },
  ]) {
    const { store, kept } = await reloadedMidway();
    const after = engine(store);
    const { provider, asked } = fakeProvider(fixTeh);
    await after.proofreads.restore(
      K.readKept({ ...kept, ...change }, Date.now()),
      long,
      env(provider),
    );
    await settle();
    assert.equal(asked.length, 0, JSON.stringify(change));
    const ready = after.events.find((e) => e.type === "ready");
    assert.equal(ready.count, 1);
    assert.deepEqual(ready.failed, { parts: 2, message: J.STOPPED_TEXT });
  }
});

test("the requests made are kept before each is sent, and a resume before it goes on", async () => {
  const { store, kept } = await reloadedMidway();
  const counts = [];
  const watching = {
    ...store,
    put: async (id, record) => {
      counts.push([record.requests, record.resumes]);
      return store.put(id, record);
    },
  };
  const after = engine(watching);
  const { provider } = fakeProvider((blocks) => {
    // When a request is sent, its count is already kept.
    assert.ok(counts.some(([n]) => n >= 5));
    return fixTeh(blocks);
  });
  await after.proofreads.restore(
    K.readKept(kept, Date.now()),
    long,
    env(provider),
  );
  await settle();
  // That it goes on is kept before anything is sent.
  assert.deepEqual(counts[0], [4, 1]);
  assert.ok(counts.some(([n]) => n === 8));
  // A store that refuses: nothing is sent, it ends with what it has.
  const refusing = {
    ...memoryStore(),
    put: async () => Promise.reject(new Error("full")),
  };
  const stuck = engine(refusing);
  const none = fakeProvider(fixTeh);
  await stuck.proofreads.restore(
    K.readKept(kept, Date.now()),
    long,
    env(none.provider),
  );
  await settle();
  assert.equal(none.asked.length, 0);
  assert.equal(stuck.events.find((e) => e.type === "ready").failed.parts, 2);
});

test("no key, offline or another tab: nothing is sent, and it says why", async () => {
  const cases = [
    [{ hasKey: false }, long, "AI proofreading isn’t set up in Settings → AI."],
    [{ online: false }, long, "Proofreading needs an internet connection."],
    [{ resume: false }, long, J.STOPPED_TEXT],
  ];
  for (const [extra, now, message] of cases) {
    const { store, kept } = await reloadedMidway();
    const after = engine(store);
    const { provider, asked } = fakeProvider(fixTeh);
    await after.proofreads.restore(
      K.readKept(kept, Date.now()),
      now,
      env(provider, extra),
    );
    await settle();
    assert.equal(asked.length, 0, message);
    const ready = after.events.find((e) => e.type === "ready");
    assert.deepEqual(ready.failed, { parts: 2, message });
    // What the answered piece found stands.
    assert.equal(after.proofreads.suggestions("doc").length, 1);
  }
  // A change anywhere, even in the answered piece: it doesn't come back.
  const { store, kept } = await reloadedMidway();
  const after = engine(store);
  const { provider, asked } = fakeProvider(fixTeh);
  const now = long.replace("Alpha teh start", "Alpha teh beginning");
  await after.proofreads.restore(
    K.readKept(kept, Date.now()),
    now,
    env(provider),
  );
  await settle();
  assert.equal(asked.length, 0);
  assert.deepEqual(after.proofreads.jobs("doc"), []);
  assert.equal(store.map.size, 0);
});

test("a cancelled proofread stays cancelled: nothing of it is kept", async () => {
  const store = memoryStore();
  const { proofreads } = engine(store);
  const { provider } = fakeProvider((_, signal) => hang(signal));
  const { job } = proofreads.start({
    docId: "doc",
    markdown: long,
    range: null,
    provider,
    hasKey: true,
    online: true,
  });
  await settle();
  assert.equal(store.map.get(job.id).kind, "running");
  proofreads.cancel(job.id);
  await settle();
  assert.equal(store.map.size, 0);
});

test("a proofread that finds nothing, or fails, leaves nothing kept", async () => {
  const store = memoryStore();
  const { proofreads } = engine(store);
  const go = (respond) =>
    proofreads.start({
      docId: "doc",
      markdown: "All is well.",
      range: null,
      provider: fakeProvider(respond).provider,
      hasKey: true,
      online: true,
    });
  go(() => ({ edits: [] }));
  await settle();
  assert.equal(store.map.size, 0);
  go(() => Promise.reject(new Error("down")));
  await settle();
  assert.equal(store.map.size, 0);
});

test("the screen's part of a ready proofread is kept with it", async () => {
  const store = memoryStore();
  let tally = { accepted: 2 };
  const { proofreads } = engine(store, () => tally);
  const { provider } = fakeProvider(fixTeh);
  const { job } = proofreads.start({
    docId: "doc",
    markdown: "One teh cat.\n\nTwo teh dogs.",
    range: null,
    provider,
    hasKey: true,
    online: true,
  });
  await settle();
  tally = { accepted: 3 };
  proofreads.keep(job.id);
  await settle();
  assert.deepEqual(store.map.get(job.id).extra, { accepted: 3 });
});

// --- After review: order, things already made, counts that can't be kept ---

const S = await loadTs("platform/proofreadStore.ts");

/** A database that applies each write in the order it is asked for, a
 *  moment later, as IndexedDB does. */
function fakeRecords() {
  const map = new Map();
  const later = (step) =>
    new Promise((resolve) => setTimeout(() => resolve(step()), 0));
  return {
    map,
    get: (id) => later(() => map.get(id)),
    set: (id, value) => later(() => void map.set(id, value)),
    del: (id) => later(() => void map.delete(id)),
    count: () => later(() => map.size),
    entries: () => later(() => [...map.entries()]),
  };
}
/** Web Locks that answer a moment later. */
function fakeLocks() {
  const held = new Set();
  return {
    held,
    request(name, options, callback) {
      return new Promise((resolve) =>
        setTimeout(() => {
          if (held.has(name)) return resolve(callback(null));
          held.add(name);
          Promise.resolve(callback({ name })).then(() => {
            held.delete(name);
            resolve();
          });
        }, 0),
      );
    },
  };
}

test("the device's store makes the writes to a record in the order they were asked for", async () => {
  const records = fakeRecords();
  const locks = fakeLocks();
  const flags = [];
  const kept = S.keptStore(records, locks, (on) => flags.push(on));
  const record = { v: 1, id: "a" };
  // Written, then at once written again and removed: as Accept all does
  // after leaving out a suggestion it couldn't place.
  void kept.store.put("a", record);
  void kept.store.put("a", { ...record, again: true });
  await kept.store.remove("a");
  await settle();
  assert.equal(records.map.size, 0);
  assert.equal(locks.held.size, 0, "its hold is let go");
  assert.equal(flags.at(-1), false, "nothing is kept");
  // Removed before its first write had its lock: the same.
  void kept.store.put("b", record);
  await kept.store.remove("b");
  await settle();
  assert.equal(records.map.size, 0);
  assert.equal(locks.held.size, 0);
  // Another tab's record is never written over.
  locks.held.add("faden-proofread-c");
  await kept.store.put("c", record);
  assert.equal(records.map.has("c"), false);
  assert.equal(await kept.hold("c"), "taken");
  // A write that fails doesn't stop what comes after it in the chain.
  let refuse = true;
  const flaky = {
    ...records,
    set: (id, value) => {
      if (refuse) {
        refuse = false;
        return Promise.reject(new Error("full"));
      }
      return records.set(id, value);
    },
  };
  const chained = S.keptStore(flaky, fakeLocks(), () => {});
  records.map.set("e", record);
  void chained.store.put("e", record).catch(() => {});
  await chained.store.remove("e");
  assert.equal(records.map.has("e"), false);
  // Without Web Locks nothing is kept, and nothing is read back.
  const plainRecords = fakeRecords();
  plainRecords.map.set("d", record);
  const plain = S.keptStore(plainRecords, undefined, () => {});
  await assert.rejects(plain.store.put("x", record));
  assert.equal(plainRecords.map.has("x"), false);
  assert.deepEqual(await plain.all(), []);
  assert.equal(await plain.hold("d"), "taken");
});

test("a record written again and again is written once per turn, the latest each time, never after its removal", async () => {
  const records = fakeRecords();
  let sets = 0;
  const counted = {
    ...records,
    set: (id, value) => {
      sets++;
      return records.set(id, value);
    },
  };
  const kept = S.keptStore(counted, fakeLocks(), () => {});
  const writes = [1, 2, 3, 4, 5].map((n) =>
    kept.store.put("a", { v: 1, id: "a", n }),
  );
  await Promise.all(writes);
  assert.deepEqual(records.map.get("a"), { v: 1, id: "a", n: 5 });
  assert.ok(sets <= 2, `${sets} writes`);
  // A write asked for after a removal comes after it.
  void kept.store.put("a", { v: 1, id: "a", n: 6 });
  void kept.store.remove("a");
  await kept.store.put("a", { v: 1, id: "a", n: 7 });
  assert.deepEqual(records.map.get("a"), { v: 1, id: "a", n: 7 });
  void kept.store.put("a", { v: 1, id: "a", n: 8 });
  await kept.store.remove("a");
  assert.equal(records.map.has("a"), false);
});

test("a suggestion accepted before its record was written again isn't brought back", async () => {
  // "Hello" → "Hello,": accepting it adds "," right after the words it
  // was for, which are the same as before.
  const md = "Hello world, and more words here.";
  const store = memoryStore();
  const { proofreads } = engine(store);
  // Only while the comma is missing: the second reading sees it made.
  const { provider } = fakeProvider((blocks) => ({
    edits: blocks[0].text.startsWith("Hello world")
      ? [
          {
            block: 1,
            original: "Hello",
            replacement: "Hello,",
            context: "Hello world",
            kind: "punctuation",
            reason: "Missing comma.",
          },
        ]
      : [],
  }));
  const { job } = proofreads.start({
    docId: "doc",
    markdown: md,
    range: null,
    provider,
    hasKey: true,
    online: true,
  });
  await settle();
  const before = K.readKept(structuredClone(store.map.get(job.id)), Date.now());
  assert.equal(before.suggestions.length, 1);
  const [s] = proofreads.suggestions("doc");
  // Accepted, and the page went before its record was written again.
  const made = proofreads.accept(s.id, md).after;
  assert.equal(made, "Hello, world, and more words here.");
  const after = engine(memoryStore());
  // The text isn't the one it was kept for: nothing comes back.
  await after.proofreads.restore(before, made, env(provider));
  assert.deepEqual(after.proofreads.suggestions("doc"), []);
  assert.ok(!after.events.some((e) => e.type === "restored"));
});

test("a count of requests that can't be kept stops the proofread; with no storage at all it runs unkept", async () => {
  // Kept at first, then the store fails: no more requests are sent. Four
  // parts, three asked at once; the store fails once they are out.
  const four = ["Alpha", "Beta", "Gamma", "Delta"]
    .map((name) => `${name} teh start. ${"word ".repeat(1400)}end.`)
    .join("\n\n");
  const failing = memoryStore();
  let broken = false;
  const store = {
    ...failing,
    put: async (id, record) => {
      if (broken) throw new Error("full");
      return failing.put(id, record);
    },
  };
  const first = engine(store);
  const { provider, asked } = fakeProvider(async (blocks) => {
    await settle();
    broken = true;
    return fixTeh(blocks);
  });
  first.proofreads.start({
    docId: "doc",
    markdown: four,
    range: null,
    provider,
    hasKey: true,
    online: true,
  });
  await settle();
  await settle();
  assert.equal(asked.length, 3);
  const ready = first.events.find((e) => e.type === "ready");
  assert.deepEqual(ready.failed, { parts: 1, message: J.UNCOUNTED_TEXT });
  assert.equal(ready.count, 3);

  // No storage at all (a private window, say): it runs as before.
  const none = J.createProofreads({
    quiet: 0,
    store: {
      put: async () => Promise.reject(new Error("none")),
      remove: async () => {},
    },
  });
  const events = [];
  none.subscribe((e) => events.push(e));
  const all = fakeProvider(fixTeh);
  none.start({
    docId: "doc",
    markdown: long,
    range: null,
    provider: all.provider,
    hasKey: true,
    online: true,
  });
  await settle();
  assert.equal(all.asked.length, 6);
  assert.equal(events.find((e) => e.type === "ready").count, 3);

  // A store that never answers: a record may still land later, so
  // nothing is sent, and the proofread ends within the wait, saying why.
  const stuck = J.createProofreads({
    store: { put: () => new Promise(() => {}), remove: async () => {} },
    keepWait: 20,
    quiet: 0,
  });
  const stuckEvents = [];
  stuck.subscribe((e) => stuckEvents.push(e));
  const slow = fakeProvider(fixTeh);
  stuck.start({
    docId: "doc",
    markdown: long,
    range: null,
    provider: slow.provider,
    hasKey: true,
    online: true,
  });
  await new Promise((r) => setTimeout(r, 100));
  await settle();
  assert.equal(slow.asked.length, 0);
  assert.equal(
    stuckEvents.find((e) => e.type === "failed").message,
    J.UNCOUNTED_TEXT,
  );

  // The first write lands, then the store stops answering: nothing more
  // is sent once a count can't be kept.
  const landed = memoryStore();
  let writes = 0;
  const half = J.createProofreads({
    store: {
      ...landed,
      put: (id, record) =>
        ++writes === 1 ? landed.put(id, record) : new Promise(() => {}),
    },
    keepWait: 20,
    quiet: 0,
  });
  const halfEvents = [];
  half.subscribe((e) => halfEvents.push(e));
  const halfModel = fakeProvider(fixTeh);
  const { job } = half.start({
    docId: "doc",
    markdown: long,
    range: null,
    provider: halfModel.provider,
    hasKey: true,
    online: true,
  });
  await new Promise((r) => setTimeout(r, 100));
  await settle();
  // Only the request whose count landed is sent; the kept count never
  // falls behind what was sent, so a reload can't send more than the most.
  assert.equal(halfModel.asked.length, 1);
  assert.ok(landed.map.get(job.id).requests >= halfModel.asked.length);
  assert.ok(
    halfEvents.some(
      (e) => e.type === "ready" && e.failed?.message === J.UNCOUNTED_TEXT,
    ),
  );
});

test("an unchanged reload brings back every suggestion, also those that take characters away", async () => {
  const pairs = [
    ["done..", "done."],
    ["Hello,", "Hello"],
    ["great!!", "great!"],
    ["things::", "things:"],
    ["text, ,", "text,"],
    ["pm.", "pm"],
  ];
  const md = pairs
    .map(([wrong]) => `It is ${wrong} So it goes on here.`)
    .join("\n\n");
  const store = memoryStore();
  const { proofreads } = engine(store);
  const { provider } = fakeProvider((blocks) => ({
    edits: blocks.flatMap((b) =>
      pairs
        .filter(([wrong]) => b.text.includes(wrong))
        .map(([wrong, right]) => ({
          block: b.n,
          original: wrong,
          replacement: right,
          context: `is ${wrong}`,
          kind: "punctuation",
          reason: "One is enough.",
        })),
    ),
  }));
  const { job } = proofreads.start({
    docId: "doc",
    markdown: md,
    range: null,
    provider,
    hasKey: true,
    online: true,
  });
  await settle();
  const count = proofreads.suggestions("doc").length;
  assert.equal(count, pairs.length);
  const after = engine(memoryStore());
  await after.proofreads.restore(
    K.readKept(store.map.get(job.id), Date.now()),
    md,
    env(provider),
  );
  const restored = after.events.find((e) => e.type === "restored");
  assert.equal(restored.count, pairs.length);
  assert.equal(restored.dropped, 0);

  // Those that add, once made while the page was closed, don't come back.
  for (const [before, original, replacement, now] of [
    ["Say ab here.", "ab", "ab ab", "Say ab ab here."],
    ["Say Hello world.", "Hello", "Hello,", "Say Hello, world."],
  ]) {
    const from = before.indexOf(original);
    const record = {
      v: K.KEPT_VERSION,
      kind: "ready",
      id: `made-${original}`,
      docId: "made",
      savedAt: Date.now(),
      text: K.fingerprint(before),
      form: "stored",
      whole: true,
      range: { from: 0, to: before.length },
      suggestions: [
        {
          id: "s",
          from,
          to: from + original.length,
          original,
          replacement,
          kind: "punctuation",
          reason: "Test.",
          syntax: false,
        },
      ],
      count: 1,
      stale: 0,
      failed: null,
      extra: null,
    };
    const made = engine(memoryStore());
    await made.proofreads.restore(
      K.readKept(record, Date.now()),
      now,
      env(provider),
    );
    assert.deepEqual(made.proofreads.suggestions("made"), [], replacement);
  }
});

test("a kept proofread doesn't come back over one the writer started on the same text since", async () => {
  const md = "One teh cat.\n\nTwo teh dogs.";
  const { store, job } = await readyProofread(md);
  const record = K.readKept(store.map.get(job.id), Date.now());
  // The page again: the writer starts a proofread before the kept one is
  // back (its lock was asked for once more a moment later).
  const after = engine(store);
  const started = after.proofreads.start({
    docId: "doc",
    markdown: md,
    range: null,
    provider: fakeProvider((_, signal) => hang(signal)).provider,
    hasKey: true,
    online: true,
  });
  assert.equal(started.ok, true);
  await after.proofreads.restore(
    record,
    md,
    env(fakeProvider(fixTeh).provider),
  );
  assert.deepEqual(
    after.proofreads.jobs("doc").map((j) => j.id),
    [started.job.id],
  );
  assert.equal(after.proofreads.suggestions("doc").length, 0);
  assert.ok(!after.events.some((e) => e.type === "restored"));
  await settle();
  assert.equal(store.map.has(job.id), false, "its record is let go");
  after.proofreads.cancel(started.job.id);
});

test("a grammar suggestion is kept and comes back like any other", async () => {
  const md = "She go to school.\n\nOne teh cat.";
  const store = memoryStore();
  const { proofreads } = engine(store);
  const { provider } = fakeProvider((blocks) => ({
    edits: blocks.flatMap((b) =>
      b.text.includes("She go to")
        ? [
            {
              block: b.n,
              original: "go",
              replacement: "goes",
              context: "She go to",
              kind: "grammar",
              reason: "The verb agrees with “she”.",
            },
          ]
        : fixTeh([b]).edits.map((e) => ({ ...e, block: b.n })),
    ),
  }));
  const { job } = proofreads.start({
    docId: "doc",
    markdown: md,
    range: null,
    provider,
    hasKey: true,
    online: true,
  });
  await settle();
  const record = K.readKept(store.map.get(job.id), Date.now());
  assert.deepEqual(
    record.suggestions.map((s) => s.kind),
    ["grammar", "spelling"],
  );
  const after = engine(memoryStore());
  await after.proofreads.restore(record, md, env(provider));
  assert.deepEqual(
    after.proofreads.suggestions("doc").map((s) => [s.kind, s.replacement]),
    [
      ["grammar", "goes"],
      ["spelling", "the"],
    ],
  );
  // A kind this version doesn't know: the record isn't used.
  assert.equal(
    K.readKept(
      {
        ...store.map.get(job.id),
        suggestions: [{ ...record.suggestions[0], kind: "style" }],
      },
      Date.now(),
    ),
    null,
  );
});

test("a running record that doesn't say the most requests it may make is dropped", async () => {
  const { kept } = await reloadedMidway();
  assert.ok(K.readKept(structuredClone(kept), Date.now()));
  const { most: _, ...before } = kept;
  assert.equal(K.readKept(structuredClone(before), Date.now()), null);
});

test("a reload between a piece's two readings keeps the first and doesn't send the second", async () => {
  const store = memoryStore();
  const first = engine(store);
  // Every first reading is answered; Alpha's second reading never is.
  const { provider, asked } = fakeProvider((blocks, signal) =>
    blocks[0].text.startsWith("Alpha the") ? hang(signal) : fixTeh(blocks),
  );
  const short = "Alpha teh start.";
  const { job } = first.proofreads.start({
    docId: "doc",
    markdown: short,
    range: null,
    provider,
    hasKey: true,
    online: true,
  });
  await settle();
  assert.deepEqual(
    asked.map((b) => b[0].text),
    ["Alpha teh start.", "Alpha the start."],
  );
  const kept = structuredClone(store.map.get(job.id));
  assert.deepEqual(kept.done, [0]);
  assert.deepEqual(
    kept.edits.map((e) => [e.original, e.replacement]),
    [["teh", "the"]],
  );
  assert.equal(kept.requests, 2);
  first.proofreads.cancel(job.id);
  await settle();

  const after = engine(memoryStore());
  const again = fakeProvider(fixTeh);
  await after.proofreads.restore(
    K.readKept(kept, Date.now()),
    short,
    env(again.provider),
  );
  await settle();
  assert.equal(again.asked.length, 0);
  assert.deepEqual(
    after.proofreads.suggestions("doc").map((s) => s.replacement),
    ["the"],
  );
});

test("records of the format before this one are dropped, notes too", async () => {
  const md = "One teh cat.";
  const { store, job } = await readyProofread(md);
  const record = store.map.get(job.id);
  const now = Date.now();
  assert.ok(K.readKept(record, now));
  const { form: _, ...noForm } = record;
  assert.equal(K.readKept(noForm, now), null);
  assert.equal(K.readKept({ ...noForm, writtenFrom: "x" }, now), null);
  const notice = {
    v: K.KEPT_VERSION,
    kind: "notice",
    id: "n",
    docId: "doc",
    savedAt: now,
    text: K.fingerprint(md),
    form: "stored",
    whole: true,
    range: { from: 0, to: md.length },
    notice: { kind: "clean", message: "" },
  };
  assert.ok(K.readKept(notice, now));
  // One rule for every kind: a note without its form or its text's
  // fingerprint is dropped, and so is one of the format that held the
  // text itself, or only its length.
  const { form: _f, ...noticeNoForm } = notice;
  assert.equal(K.readKept(noticeNoForm, now), null);
  const { text: _t, ...noticeNoText } = notice;
  assert.equal(K.readKept({ ...noticeNoText, length: md.length }, now), null);
  assert.equal(K.readKept({ ...notice, markdown: md }, now), null);
  assert.equal(K.readKept({ ...record, markdown: md }, now), null);
});

test("a tab takes a record up from what is stored once it holds its lock, never from what it read before", async () => {
  // Two tabs: one store, one set of locks.
  const records = fakeRecords();
  const locks = fakeLocks();
  const first = S.keptStore(records, locks, () => {});
  const second = S.keptStore(records, locks, () => {});
  await first.store.put("p", { v: 1, id: "p", requests: 3 });
  // The second tab reads it while the first still holds it: not its own.
  const [[, seen]] = await second.all();
  assert.equal(seen.requests, 3);
  assert.deepEqual(await second.claim("p"), { owned: "taken" });
  // The first sends more, then a change of view ends its proofread.
  await first.store.put("p", { v: 1, id: "p", requests: 5 });
  assert.deepEqual((await second.claim("p")).owned, "taken");
  await first.store.remove("p");
  await settle();
  // Its hold let go, the second tab finds nothing to bring back.
  assert.deepEqual(await second.claim("p"), {
    owned: "held",
    record: undefined,
  });
  // A tab that closes midway: the other reads the count as stored now,
  // not the one it saw before.
  await first.store.put("q", { v: 1, id: "q", requests: 3 });
  const [[, before]] = await second.all();
  assert.equal(before.requests, 3);
  await first.store.put("q", { v: 1, id: "q", requests: 6 });
  locks.held.delete("faden-proofread-q");
  assert.deepEqual(await second.claim("q"), {
    owned: "held",
    record: { v: 1, id: "q", requests: 6 },
  });
});

test("the record follows the text: an edit elsewhere before a reload keeps the suggestions", async () => {
  const md = "One teh cat.\n\nAll is well here.";
  const { proofreads, store, job } = await readyProofread(md);
  // The writer edits another paragraph, the file is saved, the page reloads.
  const edited = "One teh cat.\n\nAll is very well here, and more.";
  proofreads.edited("doc", edited);
  await settle();
  const record = K.readKept(store.map.get(job.id), Date.now());
  assert.deepEqual(record.text, K.fingerprint(edited));
  const after = engine(store);
  await after.proofreads.restore(
    record,
    edited,
    env(fakeProvider(fixTeh).provider),
  );
  const [s] = after.proofreads.suggestions("doc");
  assert.equal(edited.slice(s.from, s.to), "teh");
  // Typing into the suggestion's words drops it from the record too.
  const typed = "One tehh cat.\n\nAll is very well here, and more.";
  after.proofreads.edited("doc", typed);
  await settle();
  assert.equal(store.map.size, 0);
});

test("accepting one of two suggestions leaves the other kept on the new text", async () => {
  const md = "One teh cat.\n\nTwo teh dogs.";
  const { proofreads, store, job } = await readyProofread(md);
  const [first] = proofreads.suggestions("doc");
  const made = proofreads.accept(first.id, md).after;
  await settle();
  const record = K.readKept(store.map.get(job.id), Date.now());
  assert.deepEqual(record.text, K.fingerprint(made));
  assert.equal(record.suggestions.length, 1);
  assert.equal(
    made.slice(record.suggestions[0].from, record.suggestions[0].to),
    "teh",
  );
  const after = engine(store);
  await after.proofreads.restore(
    record,
    made,
    env(fakeProvider(fixTeh).provider),
  );
  assert.equal(
    after.proofreads.acceptAll("doc", made).after,
    "One the cat.\n\nTwo the dogs.",
  );
});

test("a running proofread whose text changed since it started sends nothing more after a reload, and its correction never lands elsewhere", async () => {
  // The reviewer's case: "One teh cat." is proofread above "Two teh dogs.";
  // the writer deletes the first paragraph and writes "One teh cat." in
  // place of the second, which was never selected.
  const md = "One teh cat.\n\nTwo teh dogs.";
  const store = memoryStore();
  const first = engine(store);
  const { provider } = fakeProvider((_, signal) => hang(signal));
  const { job } = first.proofreads.start({
    docId: "doc",
    markdown: md,
    range: { from: 0, to: "One teh cat.".length },
    provider,
    hasKey: true,
    online: true,
  });
  await settle();
  first.proofreads.edited("doc", "Two teh dogs.");
  first.proofreads.edited("doc", "One teh cat.");
  await settle();
  const kept = structuredClone(store.map.get(job.id));
  assert.deepEqual(kept.text, K.fingerprint("One teh cat."));
  assert.deepEqual(kept.started, K.fingerprint(md));
  first.proofreads.cancel(job.id);
  await settle();
  const after = engine(memoryStore());
  const again = fakeProvider(fixTeh);
  await after.proofreads.restore(
    K.readKept(kept, Date.now()),
    "One teh cat.",
    env(again.provider),
  );
  await settle();
  assert.equal(again.asked.length, 0);
  assert.deepEqual(after.proofreads.suggestions("doc"), []);
  const ended = after.events.find((e) => e.type === "failed");
  assert.equal(ended.message, J.RELOAD_EDITED_TEXT);
});

test("after an edit elsewhere, a reloaded running proofread keeps what it found and sends nothing more", async () => {
  const store = memoryStore();
  const first = engine(store);
  const { provider } = fakeProvider((blocks, signal) =>
    blocks[0].text.startsWith("Alpha") ? fixTeh(blocks) : hang(signal),
  );
  const { job } = first.proofreads.start({
    docId: "doc",
    markdown: long,
    range: null,
    provider,
    hasKey: true,
    online: true,
  });
  await settle();
  // Alpha is answered; the writer edits Gamma; the page goes.
  const edited = long.replace("Gamma teh start", "Gamma teh beginning");
  first.proofreads.edited("doc", edited);
  await settle();
  const kept = structuredClone(store.map.get(job.id));
  assert.deepEqual(kept.text, K.fingerprint(edited));
  assert.equal(kept.edits.length, 1);
  first.proofreads.cancel(job.id);
  await settle();
  const after = engine(memoryStore());
  const again = fakeProvider(fixTeh);
  await after.proofreads.restore(
    K.readKept(kept, Date.now()),
    edited,
    env(again.provider),
  );
  await settle();
  assert.equal(again.asked.length, 0);
  const [s] = after.proofreads.suggestions("doc");
  assert.equal(edited.slice(s.from, s.to), "teh");
  assert.equal(s.from, edited.indexOf("teh"));
  const ready = after.events.find((e) => e.type === "ready");
  assert.deepEqual(ready.failed, { parts: 1, message: J.RELOAD_EDITED_TEXT });
});

test("typing fifty characters with a suggestion waiting writes its record once", async () => {
  const records = memoryStore();
  let writes = 0;
  const store = {
    ...records,
    put: (id, record) => {
      writes++;
      return records.put(id, record);
    },
  };
  const proofreads = J.createProofreads({ store, quiet: 300 });
  const md = "One teh cat.\n\nAll is well.";
  proofreads.start({
    docId: "doc",
    markdown: md,
    range: null,
    provider: fakeProvider(fixTeh).provider,
    hasKey: true,
    online: true,
  });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(proofreads.suggestions("doc").length, 1);
  writes = 0;
  let text = md;
  for (let i = 0; i < 50; i++) {
    text += "x";
    proofreads.edited("doc", text);
    await new Promise((r) => setTimeout(r, 1));
  }
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(writes, 1);
  const [record] = records.map.values();
  assert.deepEqual(record.text, K.fingerprint(text));
});
