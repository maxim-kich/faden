// What sync sends and gets: the app's connection, its requests and the locked
// items, against the server's own code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADA, codeIn } from "./account-site.js";
import { device, lost, once, unanswered } from "./account-app.js";
import { site } from "./locked-files-site.js";
import { loadTs } from "./load-ts.js";

const { nextVersion, readPage, readRefusal } = await loadTs(
  "core/sync/answers.ts",
);

const FILE = {
  kind: "file",
  file: {
    format: 1,
    id: "a",
    title: "Chapter 1",
    markdown: "It was night.",
    comments: [],
    updated: "2027-01-04T10:00:00.000Z",
    editedOn: "Mac, Safari",
    sends: ["one"],
  },
};
const deletion = {
  sends: ["one"],
  at: "2027-01-04T10:00:00.000Z",
  device: "Mac, Safari",
};
const UNITS = [
  FILE,
  { kind: "deleted", file: "a", deletion },
  {
    kind: "version",
    format: 1,
    file: "a",
    revision: { id: "v", markdown: "Night.", at: deletion.at, name: "Draft" },
  },
  { kind: "cleared", file: "a", version: "v", deletion },
  { kind: "list", format: 1, folders: [], places: [["a", ""]], sends: ["two"] },
  { kind: "settings", format: 1, entries: { dailyGoal: 500, later: ["kept"] } },
];

async function signIn(d, email = ADA) {
  await d.w.invite(email);
  await d.askForCode(email, d.w.now);
  const code = codeIn((await d.w.sent()).at(-1).text);
  assert.deepEqual(await d.enterCode(code, d.w.now), { is: "ok" });
}
/** A site, and a device whose keys the server took. */
async function start() {
  const w = await site();
  const d = await device(w);
  await signIn(d);
  const { save } = await d.newRecoveryKey();
  assert.equal((await save()).keys, "ready");
  d.asked.length = 0;
  return { w, d };
}
async function connect(d) {
  const got = await d.connection();
  assert.equal(got.is, "ok");
  return got.connection;
}
/** Locks a unit and saves it. */
async function send(d, by, unit = FILE, base = 0, restored = 0, key) {
  const id = await d.serverId(by.key, unit);
  key ??= await d.newItemKey(by.key, id);
  const save = { base, restored, key };
  return { id, key, answer: await d.saveUnit(by, unit, save) };
}

test("a file goes to the server locked, and comes back as it was", async () => {
  const { w, d } = await start();
  const by = await connect(d);
  const first = await d.askChanges(by, 0, null);
  assert.deepEqual([first.is, first.restored, first.changes], ["ok", 0, []]);
  const { id, key, answer } = await send(d, by);
  assert.equal(answer.is, "ok");
  const [, { bytes }] = [...w.files].find(([name]) => name.includes(id));
  assert.ok(bytes.length > 100 && !bytes.includes("Chapter"));

  const page = await d.askChanges(by, 0, 0);
  assert.deepEqual(
    page.changes.map((c) => [c.id, c.version, c.key]),
    [[id, 1, key]],
  );
  const got = await d.fetchItem(by, id, 0, page.changes[0].size);
  assert.equal(got.is, "ok");
  assert.deepEqual(await d.openUnit(by.key, id, got), FILE);
  // The same key again for the next version.
  const next = { ...FILE, file: { ...FILE.file, markdown: "It was day." } };
  assert.equal((await send(d, by, next, 1, 0, key)).answer.is, "ok");
  assert.deepEqual(
    await d.openUnit(by.key, id, await d.fetchItem(by, id, 0)),
    next,
  );
});

test("every kind of unit is the same after it was locked", async () => {
  const { d } = await start();
  const by = await connect(d);
  const ids = [];
  for (const unit of UNITS) {
    const id = await d.serverId(by.key, unit);
    const key = await d.newItemKey(by.key, id);
    const locked = await d.lockUnit(by.key, id, key, unit, 3);
    const given = { version: 3, state: "there", key, locked };
    assert.deepEqual(await d.openUnit(by.key, id, given), unit);
    // Another version than it was locked for.
    await assert.rejects(
      d.openUnit(by.key, id, { ...given, version: 4 }),
      /cannot-open/,
    );
    ids.push(id);
  }
  // A deletion has the id of what it deletes.
  assert.equal(ids[0], ids[1]);
  assert.equal(ids[2], ids[3]);
  assert.equal(new Set(ids).size, 4);
  const none = { version: 2, state: "emptied", key: "", locked: null };
  assert.deepEqual(await d.openUnit(by.key, ids[2], none), {
    kind: "emptied",
    id: ids[2],
  });
});

test("a unit of a newer app is told from a damaged one", async () => {
  const { d } = await start();
  const by = await connect(d);
  const id = await d.serverId(by.key, FILE);
  const key = await d.newItemKey(by.key, id);
  for (const [more, reason] of [
    [{ format: 2 }, "newer-format"],
    [{ colour: "red" }, "newer-format"],
    [{ title: 5 }, "damaged"],
  ]) {
    const unit = { ...FILE, file: { ...FILE.file, ...more } };
    const locked = await d.lockUnit(by.key, id, key, unit, 1);
    const given = { version: 1, state: "there", key, locked };
    await assert.rejects(d.openUnit(by.key, id, given), { reason });
  }
});

test("the words of a device are left for a newer app", async () => {
  const { d } = await start();
  const { key: account } = await connect(d);
  const item = { kind: "words", device: "one" };
  const content = { device: "one", days: {} };
  const id = await d.locks.itemId(account, item);
  const { key, locked: itsKey } = await d.locks.makeItemKey(account, id);
  const state = { deleted: false, content };
  const locked = await d.locks.lockItem(account, key, item, 1, state);
  const { toHex } = d.locks;
  const given = { version: 1, state: "there", key: toHex(itsKey), locked };
  await assert.rejects(d.openUnit(account, toHex(id), given), {
    reason: "newer-format",
  });
});

test("no connection without a sign-in and keys the server took", async () => {
  const w = await site();
  const d = await device(w);
  const why = async () => (await d.connection()).is;
  assert.equal(await why(), "nobody");
  await signIn(d);
  assert.equal(await why(), "unconfirmed");
  // The first keys are stored here, and never reach the server.
  const { save } = await d.newRecoveryKey();
  d.net = once("PUT /keys", lost);
  assert.equal((await save()).keys, "waiting");
  assert.equal(await why(), "unconfirmed");
  // They do, and the answer is lost.
  d.net = once("PUT /keys", unanswered);
  await d.checkKeys();
  assert.equal(await why(), "unconfirmed");
  d.net = (_asked, go) => go();
  assert.equal((await d.checkKeys()).keys, "ready");
  assert.equal(await why(), "ok");

  // Named by the server, and not checked yet that they are the same.
  const taken = (is) => (kept) => ({
    ...kept,
    keys: new Map([...kept.keys].map(([s, k]) => [s, { ...k, taken: is }])),
  });
  await d.change(taken(false));
  assert.equal(await why(), "unconfirmed");
  await d.change(taken(true));

  // A second device of the account, before it has the keys.
  const fresh = await device(w);
  await signIn(fresh);
  await fresh.checkKeys();
  assert.equal((await fresh.connection()).is, "needed");

  // A newer recovery key that waits is no reason to stop.
  const { save: again } = await d.newRecoveryKey();
  d.net = once("PUT /keys", lost);
  assert.equal((await again()).keys, "waiting");
  assert.equal(await why(), "ok");

  // The server signs it out: the keys stay, and there is no connection.
  await w.db.prepare("DELETE FROM session").run();
  assert.equal((await d.checkKeys()).is, "signed-out");
  assert.equal(await why(), "signed-out");
  assert.equal((await d.readStore()).keys.size, 1);
});

test("keys that another account left here are never used", async () => {
  const { w, d } = await start();
  const [[set, keys]] = [...(await d.readStore()).keys];
  await d.signOut();
  await signIn(d, "bob@example.com");
  // As if signing out had left them.
  await d.change((kept) => ({
    ...kept,
    session: { ...kept.session, set },
    keys: new Map([[set, keys]]),
  }));
  assert.equal((await d.connection()).is, "needed");
  assert.equal(w.files.size, 1, "only the name of the site");
});

test("signed out here: nothing more is sent, and what is under way ends", async () => {
  const { w, d } = await start();
  const by = await connect(d);
  let sending;
  const under = new Promise((resolve) => (sending = resolve));
  d.net = (asked, go) => {
    if (!asked.startsWith("PUT /api/sync")) return go();
    sending();
    return new Promise(() => {});
  };
  const upload = send(d, by);
  await under;
  await d.signOut();
  // At once, and not only when its time is over.
  const late = new Promise((resolve) => setTimeout(resolve, 10_000, "late"));
  const ended = await Promise.race([upload, late]);
  assert.deepEqual(ended.answer, { is: "changed" });
  assert.ok(by.over.aborted);
  const before = d.asked.length;
  assert.deepEqual(await d.askChanges(by, 0, 0), { is: "changed" });
  assert.equal(d.asked.length, before);
  assert.equal(w.files.size, 1);
});

test("nothing is sent through a connection that was ended", async () => {
  const { d } = await start();
  const by = await connect(d);
  by.end();
  assert.deepEqual(await d.askChanges(by, 0, 0), { is: "changed" });
  assert.deepEqual(d.asked, []);
});

test("an answer for a sign-in that is over counts for nothing", async () => {
  const { d } = await start();
  const by = await connect(d);
  const token = (await d.readStore()).session.token;
  d.net = once("PUT /api/sync", async (_asked, go) => {
    const answer = await go();
    // In another tab, which this one hasn't heard of.
    const { stored } = d.db();
    stored.set("session", { ...stored.get("session"), token: "f".repeat(64) });
    return answer;
  });
  assert.deepEqual((await send(d, by)).answer, { is: "changed" });
  // Nor does an old connection ever use the new token.
  assert.deepEqual(await d.askChanges(by, 0, 0), { is: "changed" });
  assert.notEqual((await d.readStore()).session.token, token);
});

test("signed out by the server: the token goes and the keys stay", async () => {
  const { w, d } = await start();
  const by = await connect(d);
  await w.db.prepare("DELETE FROM session").run();
  assert.deepEqual(await d.askChanges(by, 0, 0), { is: "signed-out" });
  const kept = await d.readStore();
  assert.equal(kept.session.token, null);
  assert.equal(kept.keys.size, 1);
  assert.ok(by.over.aborted);
});

test("the account has other keys by now: the connection is over", async () => {
  for (const [column, value] of [
    ["key_set", "0".repeat(32)],
    ["proof_hash", "0".repeat(64)],
  ]) {
    const { w, d } = await start();
    const by = await connect(d);
    await w.db.prepare(`UPDATE account SET ${column} = ?1`).bind(value).run();
    assert.deepEqual(await d.askChanges(by, 0, 0), { is: "other-keys" });
    assert.ok(by.over.aborted);
    assert.equal((await d.readStore()).keys.size, 1);
  }
});

test("no answer, and one that isn't the server's, decide nothing", async () => {
  const { d } = await start();
  const by = await connect(d);
  d.net = lost;
  assert.deepEqual(await d.askChanges(by, 0, 0), { is: "no-answer" });
  for (const [body, status] of [
    ["<h1>Welcome to the hotel</h1>", 200],
    ["<h1>Sign in</h1>", 401],
    ['{"error":"not-available"}', 503],
  ]) {
    d.net = async () => new Response(body, { status });
    assert.deepEqual(await d.askChanges(by, 0, 0), { is: "not-available" });
    assert.deepEqual(await d.fetchItem(by, "0".repeat(32), 0), {
      is: "not-available",
    });
  }
  assert.ok(!by.over.aborted);
  assert.ok((await d.readStore()).session.token);
});

test("a browser that can't work out the sum gives an answer too", async (t) => {
  const { d } = await start();
  const by = await connect(d);
  t.mock.method(crypto.subtle, "digest", async () => {
    throw new DOMException("No memory.", "OperationError");
  });
  assert.deepEqual((await send(d, by)).answer, {
    is: "not-locked",
    reason: "failed",
  });
  assert.deepEqual(d.asked, []);
  t.mock.restoreAll();
  assert.equal((await send(d, by)).answer.is, "ok");
});

test("what can't be locked for this account isn't sent", async () => {
  const { w, d } = await start();
  const { key } = await send(d, await connect(d));
  // Another item's key, and then the key of another account's item.
  const other = { ...FILE, file: { ...FILE.file, id: "b" } };
  const no = { is: "not-locked", reason: "cannot-open" };
  const by = await connect(d);
  d.asked.length = 0;
  assert.deepEqual((await send(d, by, other, 0, 0, key)).answer, no);
  await d.signOut();
  await signIn(d, "bob@example.com");
  assert.equal((await (await d.newRecoveryKey()).save()).keys, "ready");
  const bob = await connect(d);
  assert.deepEqual((await send(d, bob, FILE, 0, 0, key)).answer, no);
  assert.ok(!d.asked.some((asked) => asked.includes("/api/sync")));
  assert.equal((await w.rows("item")).length, 1);
});

test("ended at any moment of a request: it is over at once", async () => {
  const { d } = await start();
  for (let moment = 0; moment < 120; moment++) {
    const by = await connect(d);
    d.net = () => new Promise(() => {});
    const late = new Promise((resolve) => setTimeout(resolve, 5000, "late"));
    const asked = d.askChanges(by, 0, 0);
    for (let i = 0; i < moment; i++) await null;
    by.end();
    assert.deepEqual(await Promise.race([asked, late]), { is: "changed" });
  }
});

test("an answer without an end isn't read to its end", async () => {
  const { d } = await start();
  const by = await connect(d);
  let pieces = 0;
  const endless = () =>
    new ReadableStream({
      pull: (to) => (pieces++, to.enqueue(new Uint8Array(1_000_000))),
    });
  d.net = async () => new Response(endless());
  assert.deepEqual(await d.askChanges(by, 0, 0), { is: "no-answer" });
  assert.ok(pieces < 6);
  assert.deepEqual((await send(d, by)).answer, { is: "no-answer" });
  assert.ok(pieces < 12);
});

test("without cryptography that is said, not that the server is away", async (t) => {
  const { d } = await start();
  t.mock.method(crypto.subtle, "importKey", async () => {
    throw new DOMException("No.", "OperationError");
  });
  assert.deepEqual(await d.connection(), { is: "no-crypto" });
});

test("a large file has more time, and none waits for ever", async (t) => {
  const { d } = await start();
  const by = await connect(d);
  let asking;
  for (const [size, seconds] of [
    [0, 30],
    [10_000_000, 530],
    // The server's word: no longer for that.
    [4.3e10, 530],
  ]) {
    const under = new Promise((resolve) => (asking = resolve));
    d.net = () => {
      asking();
      return new Promise(() => {});
    };
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let answer;
    const asked = d.fetchItem(by, "0".repeat(32), 0, size);
    asked.then((a) => (answer = a));
    await under;
    t.mock.timers.tick(seconds * 1000 - 1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(answer, undefined);
    t.mock.timers.tick(1);
    assert.deepEqual(await asked, { is: "no-answer" });
    t.mock.timers.reset();
  }
  assert.ok(!by.over.aborted);
});

test("what the server refuses is told with what it says", async () => {
  const { w, d } = await start();
  const by = await connect(d);
  const { id, key } = await send(d, by);
  const again = (await send(d, by, FILE, 0, 0, key)).answer;
  assert.deepEqual([again.is, again.version], ["newer", 1]);
  assert.ok(again.size > 29);
  assert.deepEqual(await d.fetchItem(by, "0".repeat(32), 0), { is: "gone" });

  const names = [...w.files.keys()].filter((name) => name.includes(id));
  names.forEach((name) => w.files.delete(name));
  assert.deepEqual(await d.fetchItem(by, id, 0), { is: "lost", version: 1 });
  // So it is sent again on that version.
  assert.equal((await send(d, by, FILE, 1, 0, key)).answer.is, "ok");

  await w.db.prepare("UPDATE account SET used = 100000000").run();
  const list = UNITS.at(-1);
  assert.deepEqual((await send(d, by, list)).answer, {
    is: "full",
    used: 100000000,
    limit: 100000000,
  });
});

test("a server that was restored: its number comes first", async () => {
  const { w, d } = await start();
  await w.db.prepare("UPDATE site SET restored = 1").run();
  const bytes = Buffer.from('{"site":"live","restored":1}');
  w.files.set("site", { ...w.files.get("site"), bytes });
  const by = await connect(d);
  assert.deepEqual(await d.askChanges(by, 0, 0), {
    is: "restored",
    restored: 1,
  });
  assert.equal((await d.askChanges(by, 0, null)).restored, 1);
  assert.equal((await send(d, by, FILE, 0, 1)).answer.is, "ok");
  assert.equal(nextVersion(0, 1), 2 ** 32);
  assert.equal(nextVersion(2 ** 32, 1), 2 ** 32 + 1);
  assert.equal(nextVersion(4, 0), 5);
});

test("only complete answers are taken", () => {
  const item = {
    id: "0".repeat(32),
    version: 1,
    seq: 1,
    state: "there",
    key: "0".repeat(122),
    size: 100,
    at: 1,
  };
  const page = {
    restored: 0,
    changes: [item],
    next: 1,
    more: false,
    used: 1000,
    limit: 100000000,
  };
  assert.ok(readPage(page, 0));
  for (const wrong of [
    null,
    { ...page, next: -1 },
    // It would be read for ever.
    { ...page, next: 0, more: true },
    { ...page, restored: "0" },
    { ...page, used: null },
    { ...page, changes: [{ ...item, key: "" }] },
    { ...page, changes: [{ ...item, state: "new" }] },
    { ...page, changes: [null] },
    { ...page, changes: [{ ...item, version: 0 }] },
    {
      ...page,
      changes: Array.from({ length: 201 }, (_, i) => ({ ...item, seq: i + 1 })),
    },
    // Out of order, twice, or read before.
    { ...page, changes: [3, 2].map((seq) => ({ ...item, seq })) },
    { ...page, changes: [2, 2].map((seq) => ({ ...item, seq })) },
    { ...page, changes: [{ ...item, seq: 0 }] },
    // No version number could follow.
    { ...page, restored: 2 ** 21 },
  ])
    assert.equal(readPage(wrong, 0), null);
  const no = { is: "not-available" };
  assert.ok(readPage({ ...page, restored: 2 ** 21 - 1 }, 0));
  assert.deepEqual(readRefusal(409, { error: "newer" }), no);
  const newer = (item, id) => readRefusal(409, { error: "newer", item }, id);
  assert.equal(newer(item, item.id).is, "newer");
  assert.deepEqual(newer({ ...item, version: 0 }, item.id), no);
  assert.deepEqual(newer(item, "1".repeat(32)), no);
  assert.deepEqual(
    readRefusal(409, { error: "restored", restored: 2 ** 21 }),
    no,
  );
  assert.deepEqual(readRefusal(429, { error: "later" }), no);
  assert.deepEqual(readRefusal(413, { error: "full" }), no);
  assert.deepEqual(readRefusal(200, { error: "today", seconds: 1 }), no);
  assert.deepEqual(readRefusal(429, { error: "today", seconds: 60 }), {
    is: "today",
    seconds: 60,
  });
});
