// Waiting suggestions kept across a reload (src/core/proofreadKeep.ts, and
// `restore` and `reform` in src/core/proofreadJobs.ts): what is written,
// and that each comes back only onto its very line. A memory store stands
// for the device's, a fake provider for the model, and a second engine for
// the page after a reload.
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

/** A provider that answers each request with `respond(sentences,
 *  signal)`, the sentences it was sent ([{ n, text }]), and counts the
 *  requests. */
function fakeProvider(respond) {
  const asked = [];
  return {
    asked,
    provider: {
      name: "OpenRouter",
      checkKey: async () => ({ creditLeft: null }),
      async complete(request) {
        const sentences = JSON.parse(request.messages[1].content).sentences;
        asked.push(sentences);
        const data = await respond(sentences, request.signal);
        return { text: JSON.stringify(data), data, model: "fake" };
      },
    },
  };
}
/** A model that returns each sentence `fix` changes, as it changed it. */
const fixing = (fix) => (sentences) => ({
  fixes: sentences.flatMap((s) => {
    const text = fix(s.text);
    return text === s.text ? [] : [{ n: s.n, text }];
  }),
});
/** Each sentence's "teh" made "the". */
const fixTeh = fixing((text) => text.replace(/\bteh\b/g, "the"));
const settle = async () => {
  for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 0));
};
function engine(store) {
  // Records written as soon as anything changes (the app waits for the
  // writer to pause).
  const proofreads = J.createProofreads({ store, quiet: 0 });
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

/** The record kept for "doc", once written. */
async function record(store) {
  await settle();
  return store.map.get("doc");
}

test("waiting suggestions are kept with their lines, and come back where they were after a reload", async () => {
  const md = "One teh cat.\n\nTwo teh dogs.\n\nThree teh birds.";
  const { proofreads, store } = await readyProofread(md);
  const kept = await record(store);
  assert.equal(kept.v, K.KEPT_VERSION);
  assert.deepEqual(kept.lines, [
    "One teh cat.",
    "Two teh dogs.",
    "Three teh birds.",
  ]);
  assert.equal(kept.suggestions.length, 3);
  // The text itself is never in it, only the lines the suggestions are in.
  assert.ok(!JSON.stringify(kept).includes("\n\n"));
  const before = proofreads
    .suggestions("doc")
    .map(({ from, to, id }) => ({ from, to, id }));

  // The page after a reload: a new engine, the same store.
  const { proofreads: after, events } = engine(store);
  const raw = K.readKept(kept, Date.now());
  assert.ok(raw);
  assert.equal(after.restore("doc", md, raw), 0);
  assert.deepEqual(
    after.suggestions("doc").map(({ from, to, id }) => ({ from, to, id })),
    before,
  );
  const restored = events.filter((e) => e.type === "restored");
  assert.equal(restored.length, 1);
  assert.equal(restored[0].count, 3);
  assert.equal(restored[0].job.whole, true);
  assert.equal(after.jobs("doc")[0].status, "ready");
});

test("a suggestion goes back only onto its very line: a changed line drops it, and an edit elsewhere doesn't", async () => {
  const md = "One teh cat.\n\nTwo teh dogs.";
  const { store } = await readyProofread(md);
  const kept = K.readKept(await record(store), Date.now());
  // A paragraph added before, and the second line changed.
  const now = "New start.\n\nOne teh cat.\n\nTwo teh dogs, too.";
  const { proofreads: after } = engine(store);
  assert.equal(after.restore("doc", now, kept), 1);
  const [s] = after.suggestions("doc");
  assert.equal(now.slice(s.from, s.to), "teh");
  assert.equal(s.from, now.indexOf("teh"));
});

test("a line that is there twice drops its suggestion: its place is never guessed", async () => {
  const md = "A teh end.\n\nOther line.";
  const { store } = await readyProofread(md);
  const kept = K.readKept(await record(store), Date.now());
  const { proofreads: after } = engine(store);
  assert.equal(after.restore("doc", "A teh end.\n\nA teh end.", kept), 1);
  assert.equal(after.suggestions("doc").length, 0);
  assert.equal(after.jobs("doc").length, 0);
  // Nothing left to keep: the record goes.
  await settle();
  assert.equal(store.map.has("doc"), false);
});

test("a line found only inside a longer line doesn't count", () => {
  const record = {
    lines: ["teh"],
    suggestions: [
      {
        id: "s",
        jobId: "j",
        whole: true,
        line: 0,
        at: 0,
        original: "teh",
        replacement: "the",
        kind: "spelling",
        reason: "",
        syntax: false,
      },
    ],
  };
  assert.equal(K.placeKept(record, "A teh B").placed.length, 0);
  assert.equal(K.placeKept(record, "Intro\nteh\nEnd").placed[0].from, 6);
  assert.equal(
    K.placeKept({ ...record, lines: [""] }, "\n\n").placed.length,
    0,
  );
});

test("a change of form places the suggestions again by their lines, keeping their proofread", async () => {
  // The source's "_" written as "*" by the visual editor: another text.
  const md = "_Title_\n\nOne teh cat.\n\n_Two_ teh dogs.";
  const { proofreads, job } = await readyProofread(md);
  const ids = proofreads.suggestions("doc").map((s) => s.id);
  const now = "*Title*\n\nOne teh cat.\n\n*Two* teh dogs.\n";
  assert.equal(proofreads.reform("doc", now), 1);
  const left = proofreads.suggestions("doc");
  assert.deepEqual(
    left.map((s) => s.id),
    [ids[0]],
  );
  assert.equal(now.slice(left[0].from, left[0].to), "teh");
  assert.equal(proofreads.jobs("doc")[0].id, job.id);
  // It goes on as before: accepted on the new text.
  const done = proofreads.accept(left[0].id, now);
  assert.equal(done.after, "*Title*\n\nOne the cat.\n\n*Two* teh dogs.\n");
});

test("accepting or rejecting the last suggestion removes the record; one of two leaves the other kept", async () => {
  const md = "One teh cat.\n\nTwo teh dogs.";
  const { proofreads, store } = await readyProofread(md);
  const [a, b] = proofreads.suggestions("doc");
  const done = proofreads.accept(a.id, md);
  const kept = await record(store);
  assert.equal(kept.suggestions.length, 1);
  assert.deepEqual(kept.lines, ["Two teh dogs."]);
  proofreads.edited("doc", done.after);
  proofreads.reject(b.id);
  await settle();
  assert.equal(store.map.has("doc"), false);
});

test("a running proofread is never kept", async () => {
  const store = memoryStore();
  const { proofreads } = engine(store);
  const { provider } = fakeProvider(
    (_, signal) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("aborted"))),
      ),
  );
  proofreads.start({
    docId: "doc",
    markdown: "One teh cat.",
    range: null,
    provider,
    hasKey: true,
    online: true,
  });
  await settle();
  assert.equal(store.map.size, 0);
  proofreads.cancel(proofreads.jobs("doc")[0].id);
});

test("a record of another format, too old, or that doesn't hold up is not used", () => {
  const now = Date.now();
  const good = {
    v: K.KEPT_VERSION,
    docId: "doc",
    savedAt: now,
    lines: ["One teh cat."],
    suggestions: [
      {
        id: "s",
        jobId: "j",
        whole: false,
        line: 0,
        at: 4,
        original: "teh",
        replacement: "the",
        kind: "spelling",
        reason: "",
        syntax: false,
      },
    ],
  };
  assert.ok(K.readKept(good, now));
  assert.equal(K.readKept({ ...good, v: 1 }, now), null);
  assert.equal(
    K.readKept({ ...good, savedAt: now - (K.KEPT_DAYS + 1) * 864e5 }, now),
    null,
  );
  const bad = (change) => ({
    ...good,
    suggestions: [{ ...good.suggestions[0], ...change }],
  });
  assert.equal(K.readKept(bad({ line: 1 }), now), null);
  assert.equal(K.readKept(bad({ at: 11 }), now), null);
  assert.equal(K.readKept(bad({ kind: "style" }), now), null);
  assert.equal(K.readKept(null, now), null);
});

test("a selection's proofread comes back covering the lines of its suggestions", async () => {
  const md = "First teh.\n\nSecond teh.\n\nThird line.";
  const store = memoryStore();
  const { proofreads } = engine(store);
  const { provider } = fakeProvider(fixTeh);
  proofreads.start({
    docId: "doc",
    markdown: md,
    range: { from: 12, to: md.length },
    provider,
    hasKey: true,
    online: true,
  });
  await settle();
  const kept = K.readKept(await record(store), Date.now());
  const { proofreads: after } = engine(store);
  after.restore("doc", md, kept);
  const [job] = after.jobs("doc");
  assert.equal(job.whole, false);
  assert.deepEqual(job.range, { from: 12, to: 23 });
  // A new proofread may start beside it, not on it.
  assert.equal(
    after.check("doc", md, { from: 0, to: 5 }, { hasKey: true, online: true }),
    null,
  );
  assert.equal(
    after.check("doc", md, { from: 13, to: 16 }, { hasKey: true, online: true })
      .kind,
    "waiting",
  );
});
