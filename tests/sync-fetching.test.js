// What other devices sent, a batch at a time (src/platform/sync/fetching.ts),
// against the server's own code, and taken in by the rules (src/sync/).
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADA, codeIn } from "./account-site.js";
import { device, once, unanswered } from "./account-app.js";
import { site } from "./locked-files-site.js";
import { file, named } from "./sync-devices.js";

Object.defineProperty(globalThis.navigator, "locks", {
  configurable: true,
  value: { request: async (_name, _how, run) => run({}) },
});
Object.defineProperty(globalThis.navigator, "storage", {
  configurable: true,
  value: { estimate: async () => ({ quota: 1e12, usage: 0 }) },
});

const NOW = "2027-01-04T10:00:00.000Z";
const writingOf = (docs, folders = []) => ({
  version: 1,
  docs,
  folders,
  activeId: docs[0]?.id,
  settings: {},
  sources: [],
});
/** One device for all of these: each takes a second and much memory. */
let shared;
async function make() {
  const w = await site();
  const d = await device(w);
  await w.invite(ADA);
  await d.askForCode(ADA, w.now);
  await d.enterCode(codeIn((await w.sent()).at(-1).text), w.now);
  assert.equal((await (await d.newRecoveryKey()).save()).keys, "ready");
  const { connection: by } = await d.connection();
  return { w, d, by, rules: await d.rounds() };
}
/** `docs` are on the server, sent by a round. */
async function start(docs, folders = []) {
  const { w, d, by, rules } = await (shared ??= make());
  d.net = (_asked, go) => go();
  await d.openAbout(by.set);
  d.syncDb().stored = new Map();
  await d.switchSending(by.set, by.account, true);
  await w.db.prepare("DELETE FROM item").run();
  const none = "used = 0, rows_until = 0, bytes_until = 0";
  await w.db.prepare(`UPDATE account SET ${none}`).run();
  const memory = rules.begin();
  let count = 0;
  const s = {
    w,
    d,
    by,
    rules,
    writing: writingOf(docs, folders),
    trash: [],
    async send() {
      const here = {
        isBehind: async () => false,
        stored: () => s.writing,
        trash: async () => s.trash,
        forgetTrace: async () => {},
        spare: () => {},
        device: "Mac, Safari",
        newId: () => `send-${++count}`,
        now: () => w.now,
      };
      for (let i = 0; i < 40; i++) {
        const end = await rules.sendRound(here, memory);
        if (end.is === "again") continue;
        assert.equal(end.is, "done");
        d.asked.length = 0;
        return (await d.openNotes(by.set)).progress;
      }
      assert.fail("It never ends.");
    },
    idOf: (unit) => d.serverId(by.key, unit),
    /** Sent by another device, over version `base`. */
    async elsewhere(unit, base) {
      const id = await s.idOf(unit);
      const { key = await d.newItemKey(by.key, id) } = await d.fetchItem(
        ...[by, id, 0],
      );
      const said = await d.saveUnit(by, unit, { base, restored: 0, key });
      assert.equal(said.is, "ok");
      d.asked.length = 0;
    },
    async spoil(unit, set) {
      const id = await s.idOf(unit);
      const { db } = w;
      await db.prepare(`UPDATE item SET ${set} WHERE id = ?1`).bind(id).run();
    },
    /** How many items were fetched since the last look. */
    fetched() {
      const all = d.asked.splice(0).filter((x) => /^GET .*items/.test(x));
      return all.length;
    },
  };
  await s.send();
  return s;
}
/** Takes a batch in, as the app will. */
function take({ rules }, on, { incoming, keyOf }) {
  const batch = rules.planBatch({
    batch: "batch",
    workspace: on.writing,
    progress: on.p,
    incoming,
    keyOf,
    trashed: () => undefined,
    device: "iPhone",
    now: NOW,
    nameOf: ({ why }) => ({ name: why }),
    isKept: () => true,
    blank: () => file("blank", ""),
  });
  on.writing = batch.workspace;
  on.p = rules.finish(batch.progress, batch.workspace.docs);
}
/** Until nothing more comes. */
async function takeAll(s, on, from = s.rules.fetching(s.by, new Map())) {
  const batches = [];
  for (let i = 0; i < 40; i++) {
    let got = await from.next(on.p, on.writing.docs);
    if (!got) {
      // A version comes before its file, and is asked for once that is here.
      const keys = s.rules.missing(on.writing.docs, on.p);
      if (!keys.length) return batches;
      got = await from.named(keys, on.p, on.writing.docs);
      take(s, on, got);
      batches.push(got);
      continue;
    }
    assert.equal(got.is, "arrived", JSON.stringify(got));
    const cursor = on.p.cursor;
    take(s, on, got);
    assert.ok(on.p.cursor > cursor, "it gets on");
    batches.push(got);
  }
  assert.fail("It never ends.");
}
const empty = ({ rules }) => ({
  writing: writingOf([]),
  p: rules.noProgress(),
});
const said = ({ docs }) =>
  docs
    .map((x) => [x.id, x.title, x.markdown, x.folder, x.revisions?.length ?? 0])
    .sort(([a], [b]) => (a < b ? -1 : 1));
const chapters = () => [
  file("a", "It was night.", { revisions: [named("v1", "Night.")] }),
  file("b", "It was day.", { folder: "Part 1" }),
  file("c", "It rained."),
];
const aFile = (id) => ({ kind: "file", file: { id } });
const V1 = { kind: "version", file: "a", revision: { id: "v1" } };
/** The file as the server has it. */
const there = async (s, id) =>
  s.d.openUnit(
    s.by.key,
    await s.idOf(aFile(id)),
    await s.d.fetchItem(s.by, await s.idOf(aFile(id)), 0),
  );

test("all of it comes into an empty Faden, in batches of 50 at most", async () => {
  const many = Array.from({ length: 230 }, (_, i) =>
    file(`f${i}`, `Text ${i}.`, { folder: i % 2 ? "Part 1" : "" }),
  );
  const s = await start([...chapters(), ...many], ["Part 1"]);
  const on = empty(s);
  const batches = await takeAll(s, on);
  assert.deepEqual(said(on.writing), said(s.writing));
  // 233 files, a version and the list.
  assert.equal(s.fetched(), 235);
  for (const { incoming, keys, unread } of batches) {
    assert.ok(incoming.length <= 50);
    assert.equal(keys.size, incoming.length);
    assert.deepEqual(unread, []);
  }
  const all = new Map(batches.flatMap(({ keys }) => [...keys]));
  assert.deepEqual(all, (await s.d.openNotes(s.by.set)).keys);
});

test("what this device sent itself isn't fetched, and the list is read to its end", async () => {
  const s = await start(chapters(), ["Part 1"]);
  const on = { writing: s.writing, p: await s.send() };
  assert.ok([...on.p.versions.values()].some((v) => v.untold));
  await takeAll(s, on);
  assert.equal(s.fetched(), 0);
  assert.equal(on.writing, s.writing);
  assert.ok([...on.p.versions.values()].every((v) => !v.untold));
  // One change from elsewhere: that alone.
  const { file: a } = await there(s, "a");
  const more = { markdown: "It was dark.", updated: NOW, sends: ["x"] };
  await s.elsewhere({ kind: "file", file: { ...a, ...more } }, 1);
  await takeAll(s, on);
  assert.equal(s.fetched(), 1);
  assert.equal(on.writing.docs[0].markdown, "It was dark.");
});

test("one that doesn't come lets those before it come, and nothing is passed over", async () => {
  for (const away of [
    unanswered,
    () => new Response('{"error":"not-available"}', { status: 503 }),
  ]) {
    const s = await start(chapters(), ["Part 1"]);
    const { changes } = await s.d.askChanges(s.by, 0, 0);
    const third = changes[2].id;
    s.d.net = (asked, go) => (asked.endsWith(third) ? away(asked, go) : go());
    const on = empty(s);
    const from = s.rules.fetching(s.by, new Map());
    const first = await from.next(on.p, []);
    assert.equal(first.incoming.length, 2);
    take(s, on, first);
    assert.match(
      (await from.next(on.p, on.writing.docs)).is,
      /^(no-answer|not-available)$/,
    );
    s.d.net = (_asked, go) => go();
    await takeAll(s, on, from);
    assert.deepEqual(said(on.writing), said(s.writing));
  }
});

test("worked out again after a change here: only what is missing by then is fetched", async () => {
  const s = await start(chapters(), ["Part 1"]);
  const p = await s.send();
  const { file: b } = await there(s, "b");
  await s.elsewhere({ kind: "file", file: { ...b, sends: ["x"] } }, 1);
  s.fetched();
  const from = s.rules.fetching(s.by, new Map());
  const kinds = ({ incoming }) => incoming.map(({ unit }) => unit.kind).sort();
  const first = await from.next(p, s.writing.docs);
  const skipped = Array(4).fill("skipped");
  assert.deepEqual(kinds(first), ["file", ...skipped]);
  assert.equal(s.fetched(), 1);
  assert.deepEqual(kinds(await from.next(p, s.writing.docs)), kinds(first));
  assert.equal(s.fetched(), 0);
  // "c" is gone here, and nobody deleted it.
  const docs = s.writing.docs.filter(({ id }) => id !== "c");
  assert.deepEqual(kinds(await from.next(p, docs)), [
    ...["file", "file"],
    ...skipped.slice(1),
  ]);
  assert.equal(s.fetched(), 1);
});

test("what can't be read is passed over and told; the rest comes", async () => {
  const s = await start(chapters(), ["Part 1"]);
  const { file: a } = await there(s, "a");
  await s.elsewhere({ kind: "file", file: { ...a, title: 5 } }, 1);
  const on = empty(s);
  const batches = await takeAll(s, on);
  const idA = await s.idOf(aFile("a"));
  assert.deepEqual(
    batches.flatMap(({ unread }) => unread),
    [idA],
  );
  assert.deepEqual(on.writing.docs.map(({ id }) => id).sort(), ["b", "c"]);
  // Changed again, it comes.
  await s.elsewhere({ kind: "file", file: { ...a, sends: ["x"] } }, 2);
  await takeAll(s, on);
  assert.equal(on.writing.docs.length, 3);
});

test("if nothing can be read, or something is from a newer Faden, nothing comes", async () => {
  const docs = ["a", "b", "c", "d", "e"].map((id) => file(id, `Text ${id}.`));
  const s = await start(docs);
  const units = {};
  for (const { id } of docs) units[id] = await there(s, id);
  const { file: e } = units.e;
  await s.elsewhere({ kind: "file", file: { ...e, format: 2 } }, 1);
  const next = () =>
    s.rules.fetching(s.by, new Map()).next(s.rules.noProgress(), []);
  assert.deepEqual(await next(), { is: "newer" });
  for (const { id } of docs)
    await s.elsewhere(
      { kind: "file", file: { ...units[id].file, title: 5 } },
      id === "e" ? 2 : 1,
    );
  await s.spoil({ kind: "list" }, "seq = 9999");
  assert.deepEqual(await next(), { is: "damaged" });
});

test("a text the server let go of isn't fetched, and one it lost is passed over", async () => {
  const s = await start(chapters(), ["Part 1"]);
  const on = { writing: s.writing, p: await s.send() };
  // Its number stays, and it is told of anew.
  await s.spoil(V1, "state = 'emptied', save = '', size = 0, seq = 9998");
  await s.elsewhere(await there(s, "c"), 1);
  await s.spoil(aFile("c"), "save = 'feedfeedfeedfeedfeedfeedfeedfeed'");
  const from = s.rules.fetching(s.by, new Map());
  const got = await from.next(on.p, on.writing.docs);
  assert.equal(s.fetched(), 1);
  const { unit, rev } = got.incoming.at(-1);
  assert.deepEqual([unit.kind, rev], ["emptied", 1]);
  assert.equal(got.keyOf(unit.id), '["a","v1"]');
  take(s, on, got);
  assert.equal(on.p.versions.get('["a","v1"]').named, false);
  assert.deepEqual(got.unread, []);
  assert.equal(await from.next(on.p, on.writing.docs), null);
});

test("large texts come a few at a time", async () => {
  // Of words that can't be packed.
  const long = (id) => {
    const bytes = crypto.getRandomValues(new Uint8Array(60_000));
    const parts = Array.from({ length: 75 }, (_, i) =>
      Buffer.from(bytes.map((b) => b ^ (i * 3))).toString("base64"),
    );
    return file(id, parts.join(" "));
  };
  const s = await start([long("a"), long("b"), long("c")]);
  const on = empty(s);
  const sizes = (await takeAll(s, on)).map(({ incoming }) => incoming.length);
  assert.deepEqual(sizes, [2, 2]);
  assert.equal(on.writing.docs.length, 3);
});

test("what the rules ask for by its key comes, or is said to be nowhere", async () => {
  const s = await start(chapters(), ["Part 1"]);
  const p = await s.send();
  const docs = s.writing.docs.filter(({ id }) => id !== "b");
  const keys = [...s.rules.missing(docs, p), '["nowhere"]', "[]"];
  const from = s.rules.fetching(s.by, new Map());
  const got = await from.named(keys, p, docs);
  assert.deepEqual(got.none, ['["nowhere"]']);
  const kinds = got.incoming.map(({ unit }) => unit.kind);
  assert.deepEqual(kinds, ["file", "list"]);
  assert.ok(got.incoming.every(({ listed }) => !listed));
  assert.equal(got.keys.size, 2);
  const on = { writing: { ...s.writing, docs }, p };
  take(s, on, got);
  assert.deepEqual(said(on.writing), said(s.writing));
});

test("an older version than the list said isn't taken", async () => {
  const s = await start(chapters());
  const id = await s.idOf(aFile("a"));
  let old;
  s.d.net = async (_asked, go) => {
    const answer = await go();
    const bytes = await answer.clone().arrayBuffer();
    const { status, headers } = answer;
    old = () => new Response(bytes, { status, headers });
    return answer;
  };
  const was = await there(s, "a");
  s.d.net = (_asked, go) => go();
  await s.elsewhere(was, 1);
  s.d.net = (asked, go) => (asked.endsWith(id) ? old() : go());
  const from = s.rules.fetching(s.by, new Map());
  assert.deepEqual(await from.next(s.rules.noProgress(), []), {
    is: "damaged",
  });
});

test("what stops every request stops this one", async () => {
  const s = await start(chapters());
  const next = (p) => s.rules.fetching(s.by, new Map()).next(p, []);
  const p = s.rules.noProgress();
  assert.equal((await next({ ...p, restored: 3 })).is, "restored");
  s.d.net = once("GET", unanswered);
  assert.equal((await next(p)).is, "no-answer");
  const many = () => new Response('{"error":"too-many"}', { status: 429 });
  s.d.net = (asked, go) => (asked.includes("items") ? many() : go());
  assert.deepEqual(await next(p), { is: "wait", seconds: 60 });
});
