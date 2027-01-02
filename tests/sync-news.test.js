// What the screens are told of sync (src/core/sync/news.ts), and what joining
// changes (src/core/sync/joined.ts), as plain rules. tests/sync-driver.test.js
// has the answers, stored on a device.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
import { file } from "./sync-devices.js";

const { newsOf, questionOf, says } = await loadTs("core/sync/news.ts");
const { roundAfter, countSent, leftIn } = await loadTs("core/sync/rounds.ts");
const { noProgress, fileKey, versionKey } = await loadTs("sync/progress.ts");
const J = await loadTs("core/sync/joined.ts");

const PHONE = "d1";
const about = { account: "a", on: true, started: true, counter: 1 };
const kept = (more = {}) => ({ about, cursor: 5, restored: 0, ...more });
const standing = (more, end = null, docs = []) =>
  newsOf(kept(more), PHONE, end, docs)?.standing;
const fresh = { ...about, started: false };
const JOIN = { is: "join", here: 5, there: 14, same: 1 };
const many = (upTo, ...files) => ({
  is: "many-deleted",
  upTo,
  restored: 0,
  files: files.map((file) => ({ file, device: "Mac, Safari" })),
});

test("off, and why: only a restore is a reason", () => {
  const off = { is: "off" };
  // Until it goes on by itself there is nothing to say.
  assert.equal(newsOf(kept({ about: "nothing" }), PHONE, null, []), null);
  assert.deepEqual(standing({ about: "nothing", off: "writer" }), off);
  assert.deepEqual(standing({ about: { ...about, on: false } }, JOIN), off);
  for (const restored of ["new", "told"])
    assert.deepEqual(standing({ about: "nothing", off: restored }), {
      ...off,
      restored,
    });
});

test("the question before joining: until it is answered in this sign-in, and put off in it", () => {
  const open = { ...JOIN, later: false };
  assert.deepEqual(standing({ about: fresh }, JOIN), open);
  assert.deepEqual(standing({ about: fresh }, { is: "join", here: 5 }), {
    ...{ is: "join", here: 5, later: false },
  });
  const later = { question: { ...JOIN, here: 4 }, device: PHONE };
  // The newest numbers; and after a reload those it was put off with.
  assert.deepEqual(standing({ about: fresh, later }, JOIN), {
    ...JOIN,
    later: true,
  });
  assert.deepEqual(standing({ about: fresh, later }), {
    ...{ ...JOIN, here: 4, later: true },
  });
  // Another sign-in.
  later.device = "d2";
  assert.deepEqual(standing({ about: fresh, later }, JOIN), open);
  assert.deepEqual(standing({ about: fresh, later }), { is: "on" });
  // A yes of another sign-in, or from before it was switched off.
  for (const device of ["d2", null])
    for (const before of [fresh, about])
      assert.deepEqual(
        standing({ about: { ...before, joins: { copy: "c", device } } }, JOIN),
        open,
      );
  const joins = { copy: "c", device: PHONE };
  assert.deepEqual(standing({ about: { ...fresh, joins } }, JOIN), {
    is: "joining",
  });
  // Joined before, and the server was put back since: whatever the sign-in.
  const again = { copy: "c", device: "d2", again: true };
  for (const end of [JOIN, null])
    assert.deepEqual(standing({ about: { ...about, joins: again } }, end), {
      is: "joining",
    });
  // Joined in another tab.
  assert.deepEqual(standing({}, JOIN), { is: "on" });
});

test("many deleted: the files as they are named here, until it is answered; what is deleted later is asked anew", () => {
  const docs = [
    file("a", "", { title: "Salt", folder: "Stories" }),
    file("b", "", { title: "Low water" }),
  ];
  const question = many(9, "b", "a", "gone");
  const files = [
    { id: "a", title: "Salt", folder: "Stories" },
    { id: "b", title: "Low water", folder: "" },
  ];
  const open = { is: "many-deleted", files, later: false };
  assert.deepEqual(standing({}, question, docs), open);
  const later = { question: many(8, "a", "b", "gone", "c"), device: "d2" };
  const put = { ...open, later: true };
  assert.deepEqual(standing({ later }, question, docs), put);
  assert.deepEqual(standing({ later }, null, docs), put);
  later.question = many(8, "a", "b");
  assert.deepEqual(standing({ later }, question, docs), open);
  // All of them are gone here as well.
  assert.deepEqual(standing({}, question, []), { is: "on" });
  // Answered, or read meanwhile.
  for (const more of [{ answered: { upTo: 9, is: "back" } }, { cursor: 9 }])
    assert.deepEqual(standing(more, question, docs), { is: "on" });
  const before = { answered: { upTo: 8, is: "back" } };
  assert.deepEqual(standing(before, question, docs), open);
  // The server was put back since: its places stand for something else. Also
  // where the question was put off.
  const putBack = { restored: 1, cursor: 0 };
  for (const more of [putBack, { ...putBack, later: { question } }]) {
    assert.deepEqual(standing(more, question, docs), { is: "on" });
    assert.deepEqual(standing(more, null, docs), { is: "on" });
  }
});

test("what stops it, and that it goes on", () => {
  const why = (end, more) => standing(more, end).why;
  const joins = { copy: "c", device: PHONE };
  const agreed = { about: { ...fresh, joins } };
  assert.equal(why({ is: "no-copy" }, agreed), "no-copy");
  const toJoin = { is: "no-room", toJoin: true };
  assert.equal(why(toJoin, agreed), "no-room-to-join");
  assert.equal(why({ is: "no-room", toTake: true }), "no-room");
  assert.equal(why({ is: "no-room" }), "no-room");
  assert.equal(why({ is: "old-storage" }), "old-storage");
  for (const is of ["done", "full"])
    assert.deepEqual(standing({}, { is }), { is: "on" });
  // Those say nothing of it: what was so before still is.
  for (const is of [
    ...["sending", "again", "elsewhere", "behind", "changed", "busy"],
    ...["no-answer", "not-available", "wait", "other-keys"],
  ])
    assert.equal(says({ is }), false, is);
  assert.equal(says(JOIN), true);
  assert.equal(questionOf(kept(), PHONE, { is: "done" }), null);
});

test("what joining changed: each batch counts once it is stored, and the first name of a file is the one it had", () => {
  const A = [file("a", "", { title: "A" }), file("b", "", { title: "B" })];
  const B = [
    file("a", "", { title: "A 2" }),
    file("b", "", { title: "B" }),
    file("c", "", { title: "A" }),
  ];
  const C = [
    file("a", "", { title: "A 3" }),
    file("b", "", { title: "B" }),
    file("c", "", { title: "C" }),
    file("d", "", { title: "D" }),
  ];
  const none = { deleted: [], met: [] };
  const start = J.nothingJoined();
  const one = J.withBatch(start.sum, A, B, {
    deleted: ["b", "elsewhere"],
    met: ["a", "c"],
  });
  const waiting = { sum: start.sum, next: { batch: "1", sum: one } };
  assert.deepEqual(J.settleJoined(waiting, false), start);
  assert.deepEqual(J.settleJoined(waiting, true), { sum: one });
  const sum = J.withBatch(one, B, C, { ...none, met: ["c"] });
  assert.deepEqual(sum, {
    came: new Set(["c", "d"]),
    renamed: new Map([["a", "A"]]),
    differed: new Set(["a"]),
    back: new Set(["b"]),
  });
  assert.equal(J.allJoined(start), undefined);

  const joined = J.allJoined({ sum });
  assert.ok(J.isJoined(joined));
  assert.ok(J.isJoined(waiting));
  for (const broken of [
    {},
    { sum: {} },
    { sum: one, next: {} },
    { sum: { ...one, renamed: [] } },
  ])
    assert.ok(!J.isJoined(broken));
  // Not before all has come in.
  const still = newsOf(kept({ joined: { sum } }), PHONE, null, C);
  assert.deepEqual(still, { standing: { is: "joining" } });
  const news = newsOf(kept({ joined }), PHONE, { is: "done" }, C);
  const a = { id: "a", title: "A 3", folder: "" };
  assert.deepEqual(news, {
    standing: { is: "on" },
    joined: {
      came: 2,
      renamed: [{ ...a, was: "A" }],
      differed: [a],
      back: [{ id: "b", title: "B", folder: "" }],
    },
  });
  // Named as before by the writer, or deleted since.
  const { joined: after } = newsOf(kept({ joined }), PHONE, null, [A[0]]);
  assert.deepEqual([after.renamed, after.back], [[], []]);
});

test("how the rounds go: what is over in a moment, or is another's matter, changes nothing", () => {
  const before = { is: "done", checked: 1 };
  const after = (end, last) => roundAfter(before, end, last, 1000);
  assert.deepEqual(after({ is: "done" }), { is: "done", checked: 1000 });
  const full = { is: "full", used: 90, limit: 100 };
  assert.deepEqual(after(full), full);
  for (const is of ["no-answer", "not-available"])
    assert.deepEqual(after({ is }), { is: "no-answer" });
  assert.deepEqual(after({ is: "wait", seconds: 3600 }), {
    ...{ is: "wait", until: 3_601_000 },
  });
  for (const end of [{ is: "again" }, { is: "wait", seconds: 60 }])
    assert.equal(after(end), "same");
  assert.equal(after({ is: "elsewhere" }, "done"), before);
  assert.deepEqual(after({ is: "elsewhere" }, "elsewhere"), {
    is: "other-tab",
  });
  for (const is of ["not-kept", "no-crypto", "newer"])
    assert.deepEqual(after({ is }), { is });
  for (const is of ["damaged", "not-empty", "another-device", "restored"])
    assert.deepEqual(after({ is }), { is: "damaged" });
  const rest = "behind changed busy unconfirmed needed other-keys off join";
  for (const is of `${rest} many-deleted no-room no-copy`.split(" "))
    assert.equal(after({ is }), before);
});

test("how many files have gone: none that stays here, and no number once all have", () => {
  const docs = [
    file("a", "x"),
    file("b", "x"),
    file("c", "x"),
    file("blank", "", { title: "Untitled" }),
  ];
  const p = { ...noProgress(), files: new Map([["a", {}]]) };
  const none = new Map();
  assert.deepEqual(countSent(docs, p, none), { sent: 1, of: 3 });
  const left = new Map([[fileKey("b"), "too-large"]]);
  assert.deepEqual(countSent(docs, p, left), { sent: 1, of: 2 });
  p.files.set("c", {});
  assert.equal(countSent(docs, p, left), null);
  assert.deepEqual(countSent(docs, p, none), { sent: 2, of: 3 });
});

test("what can't go: each file once, the whole file before a version of it, and only while sync is on", () => {
  const revisions = ["v", "w"].map((id) => ({ id, name: id, markdown: "x" }));
  const docs = [
    file("a", "x", { title: "Salt", folder: "Stories", revisions }),
    file("b", "x", { title: "Low water", revisions }),
    file("c", "x"),
    file("d", "x"),
  ];
  const left = new Map([
    [versionKey("a", "v"), "refused"],
    [fileKey("a"), "too-large"],
    [versionKey("b", "v"), "unreadable"],
    [versionKey("b", "w"), "refused"],
    [fileKey("c"), "full"],
    [fileKey("gone"), "refused"],
    ["list", "refused"],
  ]);
  assert.deepEqual(
    leftIn(docs, left).map(({ doc, why, what }) => [doc.id, why, what]),
    [
      ["a", "too-large", "file"],
      ["b", "unreadable", "version"],
    ],
  );
  const round = { is: "done", checked: 1 };
  const news = (more) => newsOf(kept(more), PHONE, null, docs, round, left);
  assert.deepEqual(news().round, round);
  assert.deepEqual(news().left[0], {
    ...{ id: "a", title: "Salt", folder: "Stories" },
    ...{ why: "too-large", what: "file" },
  });
  const off = news({ about: { ...about, on: false } });
  assert.deepEqual(off, { standing: { is: "off" } });
  const later = { question: many(9, "a"), device: PHONE };
  assert.equal(news({ later }).round, undefined);
});
