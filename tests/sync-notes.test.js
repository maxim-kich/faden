// What sync notes on this device, as it is stored.
// tests/browser/sync-notes.spec.ts has the browsers' own database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { device } from "./account-app.js";
import { loadTs } from "./load-ts.js";
import { file, makeDevice, makeServer, named, plain } from "./sync-devices.js";

const N = {
  ...(await loadTs("core/sync/notes.ts")),
  ...(await loadTs("sync/progress.ts")),
  ...(await loadTs("sync/units.ts")),
};

const ACCOUNT = "a1".repeat(16);
const SET = "51".repeat(16);
const OTHER = "52".repeat(16);
const ELSE = "a2".repeat(16);
const TIME = "2027-01-04T10:00:00.000Z";

const common = (rev, title, more = {}) => ({
  rev,
  title,
  updated: TIME,
  editedOn: "Mac, Safari",
  comments: [{ id: "c", text: "p", resolved: false, replies: [] }],
  sends: ["one"],
  ...more,
});
const list = (send) => ({ folders: [], places: [["a", ""]], sends: [send] });
const folders = { rev: 4, unit: list("one") };
/** Notes with something in each part. */
const full = () => ({
  ...N.noProgress(),
  cursor: 7,
  answered: { upTo: 12, is: "back" },
  restored: 1,
  files: new Map([
    ["a", common(3, "Chapter 1", { markdown: "It was night." })],
    ["b", { rev: 2, deleted: true, sends: [], trashed: true }],
  ]),
  versions: new Map([
    ['["a","v.1/x"]', { rev: 1, print: "p", named: true, untold: true }],
  ]),
  sent: new Map([
    [
      "a",
      [
        common(3, "Chapter 1", { print: "old" }),
        common(3, "Chapter 1", { print: "new", markdown: "It was day." }),
      ],
    ],
  ]),
  sentVersions: new Map([['["a","w"]', ["p1", "p2"]]]),
  deleting: new Map([["c", TIME]]),
  clearing: new Map([['["a","u"]', TIME]]),
  cleared: new Map([
    ['["a","u"]', TIME],
    ['["a","t.1"]', TIME],
  ]),
  list: folders,
  sentLists: [list("two")],
  settings: { rev: 1, unit: { entries: { dailyGoal: 500, later: ["x"] } } },
  sentSettings: [{ entries: {} }],
  unplaced: new Set(["d"]),
  namedHere: new Set(["a"]),
  titles: [{ file: "a", gaveWay: "One", stands: "Two" }],
  clashes: new Map([["a", [{ stands: {}, other: {}, choices: [] }]]]),
  keptAt: new Map([["a", TIME]]),
});
/** What waits for its writing to be stored. */
const waiting = () => ({
  batch: "b1",
  at: TIME,
  cursor: 9,
  files: new Map([["e", common(1, "New", { markdown: "It snowed." })]]),
  versions: new Map([['["e","v"]', { rev: 1, print: "q", named: false }]]),
  anew: new Set(['["a","u"]']),
  cleared: new Set(['["a","s"]']),
  titles: [],
  clashes: new Map(),
  keptAt: new Map([["e", TIME]]),
  list: folders,
  settings: { rev: 2, unit: { entries: {} } },
  unplaced: new Set(["e"]),
  namedThere: new Set(["a"]),
});
const keys = new Map([["f1".repeat(16), "01ab"]]);

/** `set` is what the server named last. */
const inUse = (d, set, account = ACCOUNT) =>
  d.change((kept) => ({
    asked: null,
    session: {
      ...{ account, set, device: "d1".repeat(16), token: "71".repeat(32) },
      ...{ email: "writer@example.org", notice: null },
    },
    keys: new Map(kept.keys).set(set, {
      ...{ account, key: new Uint8Array(32), taken: true },
      ...{ recovery: null, toSend: null },
    }),
  }));
/** A device that has switched sending on, and its notes. */
async function start() {
  const d = await device(null);
  assert.equal((await d.switchSending(SET, ACCOUNT, true)).on, true);
  return { d, notes: await d.openNotes(SET) };
}
/** With notes in each part. */
async function sending() {
  const { d, notes } = await start();
  return { d, notes: await d.saveNotes(notes, { progress: full(), keys }) };
}
const stored = (d) => structuredClone(d.syncDb().stored);
/** How many records are left but the one that is of no account. */
const ofAccounts = (d) =>
  [...stored(d).keys()].filter((name) => !/^(spared|off)$/.test(name)).length;
/** `file` was taken by the server, as the rules note it. */
const taken = ({ progress: p }) => ({
  ...p,
  files: new Map(p.files).set(
    "a",
    common(4, "Chapter 1", { markdown: "It was day." }),
  ),
  sent: new Map(),
  deleting: new Map(p.deleting),
});

test("all that is noted comes back as it was", async () => {
  const { d, notes } = await sending();
  assert.deepEqual(notes.about, {
    account: ACCOUNT,
    on: true,
    started: true,
    counter: notes.about.counter,
  });
  assert.deepEqual(await d.openNotes(SET), notes);
  assert.deepEqual(notes.progress, full());
  assert.deepEqual(notes.keys, keys);
  assert.deepEqual(await d.openAbout(SET), notes.about);
});

test("a batch that waits for its writing comes back as it was", async () => {
  const { d, notes } = await start();
  const progress = { ...full(), expecting: waiting() };
  const saved = await d.saveNotes(notes, { progress, keys });
  assert.deepEqual((await d.openNotes(SET)).progress, progress);
  // The same without the parts that it needn't have.
  const { list: _, settings: _1, ...less } = waiting();
  const without = { ...full(), expecting: less };
  await d.saveNotes(saved, { progress: without, keys });
  assert.deepEqual((await d.openNotes(SET)).progress, without);
});

test("signing out keeps the notes, and with them the versions to spare", async () => {
  const { d, notes } = await start();
  await inUse(d, SET);
  const progress = { ...full(), expecting: waiting() };
  await d.saveNotes(notes, { progress, keys });
  const before = stored(d);
  assert.equal((await d.signOut()).is, "ok");
  assert.deepEqual(stored(d), before);
  const spared = (days) =>
    N.sparedVersions(
      N.readNotes(SET, before).progress,
      Date.parse(TIME) + days * 86_400_000,
      7,
    );
  assert.deepEqual(spared(29), ["u", "t.1", "s"]);
  assert.deepEqual(spared(31), ["s"], "its writing isn't stored yet");
});

test("which versions stay whole is known from the notes of every set", async () => {
  const { d, notes } = await start();
  const later = new Date(Date.parse(TIME) + 86_400_000).toISOString();
  const cleared = (...all) =>
    new Map(all.map(([v, at]) => [`["a","${v}"]`, at]));
  const save = async (from, progress) =>
    d.saveNotes(from, { progress: { ...N.noProgress(), ...progress }, keys });
  await save(notes, {
    cleared: cleared(["u", TIME], ["t", later]),
    expecting: waiting(),
  });
  await d.switchSending(OTHER, ACCOUNT, true);
  await save(await d.openNotes(OTHER), { cleared: cleared(["u", later]) });
  const third = "53".repeat(16);
  await d.switchSending(third, ELSE, true);
  await save(await d.openNotes(third), { cleared: cleared(["x", TIME]) });
  await d.forgetAll();
  const at = (days) => Date.parse(TIME) + days * 86_400_000;
  const spared = async (now, days) =>
    [...new Set(await d.sparedHere(now, days))].sort();
  assert.deepEqual(await spared(at(29), 30), ["s", "t", "u", "x"]);
  assert.deepEqual(await spared(at(30), 30), ["s", "t", "u"]);
  assert.deepEqual(await spared(at(30), 90), ["s", "t", "u", "x"]);
  // For the first notes of new keys: only the account's, the later time.
  assert.deepEqual(
    await d.clearedBefore(ACCOUNT),
    cleared(["u", later], ["s", TIME], ["t", later]),
  );
  // Notes that can't be read spare theirs too, and wrong ones harm nothing.
  const { stored } = d.syncDb();
  const rest = stored.get(`${third}.rest`);
  stored.set(`${third}.rest`, { ...rest, format: 2, titles: 5 });
  stored.set(`${OTHER}.rest`, { cleared: new Map([[1, 2]]), expecting: [] });
  assert.deepEqual(await spared(at(29), 30), ["s", "t", "u", "x"]);
});

test("the account is deleted: the versions its notes spared stay whole", async () => {
  const { d, notes } = await start();
  const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
  const at = (days) => Date.now() + days * 86_400_000;
  const cleared = new Map([
    ['["a","u"]', ago(20)],
    ['["b","old"]', ago(366)],
  ]);
  const progress = { ...N.noProgress(), cleared };
  await d.saveNotes(notes, { progress, keys });
  await d.forgetNotes(ACCOUNT, new Map());
  assert.equal(await d.openNotes(SET), "nothing");
  // As Faden starts again. Nothing is left of the account, nor of its files.
  const [[name, record], ...more] = stored(d);
  assert.deepEqual([name, more], ["spared", []]);
  assert.deepEqual([...record.cleared.keys()], ['["","u"]']);
  assert.deepEqual(Object.keys(record).sort(), ["cleared", "format"]);
  assert.deepEqual(await d.sparedHere(at(9), 30), ["u"]);
  assert.deepEqual(await d.sparedHere(at(11), 30), []);
  assert.deepEqual(await d.sparedHere(at(11), 90), ["u"]);
  // Another account later: both are known, and deleting that one too.
  await d.switchSending(OTHER, ELSE, true);
  const later = new Map([['["c","x"]', ago(1)]]);
  await d.saveNotes(await d.openNotes(OTHER), {
    progress: { ...N.noProgress(), cleared: later },
    keys,
  });
  assert.deepEqual(await d.clearedBefore(ELSE), later);
  await d.forgetNotes(ELSE, new Map());
  assert.deepEqual((await d.sparedHere(at(0), 30)).sort(), ["u", "x"]);
  // Nothing to spare: nothing stays.
  d.syncDb().stored.clear();
  await d.switchSending(OTHER, ELSE, true);
  await d.forgetNotes(ELSE, new Map());
  assert.equal(stored(d).size, 0);
});

test("before anything was sent there are no notes, or empty ones", async () => {
  const d = await device(null);
  assert.equal(await d.openNotes(SET), "nothing");
  assert.equal(await d.openAbout(SET), "nothing");
  await d.switchSending(SET, ACCOUNT, true);
  const { about, progress, keys } = await d.openNotes(SET);
  assert.equal(about.started, false);
  assert.deepEqual(progress, N.noProgress());
  assert.equal(keys.size, 0);
});

test("only what changed is written", async () => {
  const { notes } = await sending();
  const to = { ...notes, progress: taken(notes) };
  assert.deepEqual(
    [...N.changesOf(notes, to)].map(([name, r]) => [name.slice(33), !!r]),
    [
      ["file.a", true],
      ["sent.a", false],
      ["text.a", false],
    ],
  );
  assert.equal(N.changesOf(notes, notes).size, 0);
});

test("of two tabs that go on from the same notes, only the first stores", async () => {
  const { d, notes } = await sending();
  const next = await d.saveNotes(notes, { ...notes, progress: taken(notes) });
  const before = stored(d);
  assert.equal(await d.saveNotes(notes, notes), "changed");
  assert.deepEqual(stored(d), before);
  assert.deepEqual(await d.openNotes(SET), next);
  const { counter } = (await d.saveNotes(next, next)).about;
  assert.equal(counter, notes.about.counter + 2);
});

test("switched off in another tab: a late answer stores nothing", async () => {
  const { d, notes } = await sending();
  await d.switchSending(SET, ACCOUNT, false);
  const before = stored(d);
  const late = { ...notes, progress: taken(notes) };
  assert.equal(await d.saveNotes(notes, late), "changed");
  assert.deepEqual(stored(d), before);
  const off = await d.openNotes(SET);
  assert.equal(await d.saveNotes(off, off), "changed", "read while it is off");
  // The notes are still there, and go on once it is switched on again.
  await d.switchSending(SET, ACCOUNT, true);
  assert.equal(await d.saveNotes(notes, late), "changed", "off and on again");
  const again = await d.openNotes(SET);
  assert.deepEqual(again.progress, full());
  assert.notEqual(await d.saveNotes(again, again), "changed");
});

test("notes that say they are another account's are never written to", async () => {
  const { d, notes } = await sending();
  const about = { format: 1, ...notes.about, account: ELSE };
  d.syncDb().stored.set(`${SET}.about`, about);
  const before = stored(d);
  assert.equal(await d.saveNotes(notes, notes), "changed");
  assert.deepEqual(stored(d), before);
});

test("switched on twice, what is under way goes on", async () => {
  const { d, notes } = await sending();
  await d.switchSending(SET, ACCOUNT, true);
  assert.notEqual(await d.saveNotes(notes, notes), "changed");
});

test("the account was deleted meanwhile: its notes don't come back", async () => {
  const { d, notes } = await sending();
  await d.forgetNotes(ACCOUNT, new Map());
  assert.equal(await d.saveNotes(notes, notes), "changed");
  assert.equal(ofAccounts(d), 0);
  // Nor beside those of a new start with the same keys, however far it is.
  await d.switchSending(SET, ACCOUNT, true);
  let next = await d.openNotes(SET);
  for (let i = 0; i < 4; i++) {
    assert.equal(await d.saveNotes(notes, notes), "changed");
    next = await d.saveNotes(next, next);
  }
});

test("before a restore the notes of every set go, also those that can't be read; what stays whole does", async () => {
  const { d, notes } = await sending();
  await d.switchSending(OTHER, ELSE, true);
  await d.saveNotes(await d.openNotes(OTHER), {
    progress: {
      ...N.noProgress(),
      cleared: new Map([['["c","x"]', TIME]]),
    },
    keys,
  });
  const newer = "53".repeat(16);
  await d.switchSending(newer, ACCOUNT, true);
  // Nor does it say whose they are.
  d.syncDb().stored.set(N.aboutName(newer), { format: 99 });
  assert.equal(await d.openAbout(newer), "newer");
  let told = 0;
  d.onNotesChange(() => told++);
  await d.forgetSync();
  assert.equal(ofAccounts(d), 0);
  for (const set of [SET, OTHER, newer])
    assert.equal(await d.openAbout(set), "nothing");
  await new Promise((done) => setTimeout(done));
  assert.ok(told);
  const spared = await d.sparedHere(Date.parse(TIME), 30);
  assert.deepEqual(spared.sort(), ["t.1", "u", "x"]);
  // A tab in the middle of a round stores nothing more, so it sends nothing.
  assert.equal(await d.saveNotes(notes, notes), "changed");
  await d.switchSending(SET, ACCOUNT, true);
  assert.equal(await d.saveNotes(notes, notes), "changed");
  assert.deepEqual((await d.openNotes(SET)).progress, N.noProgress());
});

test("why sync is off after a restore is kept for each account that had it on, until it is switched on or the account goes", async () => {
  const { d } = await sending();
  await d.switchSending(OTHER, ELSE, true);
  const why = async (set, account) => (await d.openNews(set, account)).off;
  assert.equal(await why(SET, ACCOUNT), undefined);
  assert.equal(await d.leaveOff(ACCOUNT), false);
  await d.forgetSync();
  assert.equal(await why(SET, ACCOUNT), "new");
  assert.equal(await why(OTHER, ELSE), "new");
  assert.equal(await d.hasSets(), false);
  assert.equal(await d.leaveOff(ACCOUNT), true);
  assert.equal(await d.leaveOff(ACCOUNT), false);
  // Another restore, while it is off: nothing new to say.
  await d.forgetSync();
  assert.equal(await why(SET, ACCOUNT), "told");
  await d.switchSending(SET, ACCOUNT, true);
  assert.equal(await why(SET, ACCOUNT), undefined);
  assert.equal(await why(OTHER, ELSE), "new");
  // The writer had switched it off: that stays so.
  await d.switchSending(SET, ACCOUNT, false);
  await d.forgetSync();
  assert.equal(await why(SET, ACCOUNT), "writer");
  assert.equal(await d.leaveOff(ACCOUNT), false);
  await d.switchSending(SET, ACCOUNT, true);
  await d.forgetNotes(ELSE, new Map());
  assert.equal(await why(OTHER, ELSE), undefined);
  assert.equal(d.syncDb().stored.has("off"), false);
});

test("sync goes on by itself once for an account, and never where it was switched off, also with other keys", async () => {
  const d = await device(null);
  const isOn = async (set, account) => {
    await d.startSending(set, account);
    const about = await d.openAbout(set);
    return typeof about === "object" && about.on;
  };
  let told = 0;
  d.onNotesChange(() => told++);
  assert.equal(await isOn(SET, ACCOUNT), true);
  assert.equal((await d.openAbout(SET)).started, false);
  const first = await d.openAbout(SET);
  assert.equal(await isOn(SET, ACCOUNT), true);
  assert.deepEqual(await d.openAbout(SET), first);
  await new Promise((done) => setTimeout(done));
  assert.equal(told, 1);

  await d.switchSending(SET, ACCOUNT, false);
  assert.equal(await isOn(SET, ACCOUNT), false);
  assert.equal(await isOn(OTHER, ACCOUNT), false);
  assert.equal(await d.openAbout(OTHER), "nothing");
  await d.forgetSync();
  assert.equal(await isOn(SET, ACCOUNT), false);
  // Another account has nothing to do with it.
  assert.equal(await isOn(OTHER, ELSE), true);
  await d.forgetSync();
  assert.equal(await isOn(OTHER, ELSE), false);
  // The writer switches it on, and it holds for later keys too.
  await d.switchSending(SET, ACCOUNT, true);
  assert.equal(await isOn(OTHER, ACCOUNT), true);

  // What can't be read here says at least whose it was.
  const about = { ...(await d.openAbout(OTHER)), format: 99 };
  await d.forgetNotes(ACCOUNT, new Map());
  d.syncDb().stored.set(`${OTHER}.about`, about);
  assert.equal(await isOn(OTHER, ACCOUNT), false);
  assert.deepEqual(d.syncDb().stored.get(`${OTHER}.about`), about);
  // The writer switches off there: that holds for the next keys.
  for (const broken of [about, { format: 1, account: ACCOUNT }]) {
    await d.forgetNotes(ACCOUNT, new Map());
    d.syncDb().stored.set(`${OTHER}.about`, broken);
    const said = await d.switchSending(OTHER, ACCOUNT, false);
    assert.equal(typeof said, "string");
    assert.deepEqual(d.syncDb().stored.get(`${OTHER}.about`), broken);
    assert.equal(await isOn(SET, ACCOUNT), false);
  }
  await d.forgetSync();
  assert.equal(await isOn(OTHER, ACCOUNT), false);
});

test("what was put off is no part of the notes, and goes with them or once sync is switched off", async () => {
  const { d, notes } = await sending();
  const later = {
    question: { is: "join", here: 2 },
    device: "d1".repeat(16),
  };
  const put = async () => (await d.openNews(SET, ACCOUNT)).later;
  await d.putOff(SET, later);
  assert.deepEqual(await put(), later);
  assert.deepEqual(await d.openNotes(SET), notes);
  assert.notEqual(await d.saveNotes(notes, notes), "changed");
  await d.switchSending(SET, ACCOUNT, false);
  assert.equal(await put(), undefined);
  await d.putOff(SET, later);
  await d.forgetSync();
  assert.equal(await put(), undefined);
});

test("that all has come in after joining is told once, and stays until the writer has read it", async () => {
  const { d, notes } = await sending();
  let told = 0;
  d.onNotesChange(() => told++);
  const some = new Set(["a"]);
  const sum = { came: some, renamed: new Map(), differed: some, back: some };
  const so = { sum };
  let now = await d.saveNotes(notes, { ...notes, joined: so });
  await new Promise((done) => setTimeout(done));
  assert.equal(told, 0);
  assert.equal(await d.closeJoined(SET), false);
  const done = { sum, done: true };
  now = await d.saveNotes(now, { ...now, joined: done });
  now = await d.saveNotes(now, now);
  await new Promise((done) => setTimeout(done));
  assert.equal(told, 1);
  assert.deepEqual((await d.openNotes(SET)).joined, done);
  assert.equal(await d.closeJoined(SET), true);
  // A round in the middle doesn't bring it back.
  await d.saveNotes(now, now);
  assert.equal((await d.openNotes(SET)).joined, undefined);
});

test("the notes of another account are left alone", async () => {
  const { d, notes } = await sending();
  await d.switchSending(OTHER, ELSE, true);
  const other = await d.openNotes(OTHER);
  assert.equal(other.about.started, false);
  await d.saveNotes(other, { progress: N.noProgress(), keys: new Map() });
  await inUse(d, OTHER, ELSE);
  await d.forgetEarlier([]);
  assert.deepEqual(await d.openNotes(SET), notes);
  await d.forgetNotes(ELSE, new Map());
  assert.equal(await d.openNotes(OTHER), "nothing");
  assert.deepEqual(await d.openNotes(SET), notes);
});

const sendOf = (markdown, id) =>
  N.sentFile({ ...file("a", markdown), editedOn: "Mac", sends: [id] }, 0);
/** Notes with one send that wasn't answered, and then those of new keys. */
async function renewed(started = true) {
  const { d, notes } = await start();
  const last = sendOf("It was day.", "x");
  const progress = { ...N.noProgress(), sent: new Map([["a", [last]]]) };
  const old = await d.saveNotes(notes, { progress, keys });
  await inUse(d, OTHER);
  await d.switchSending(OTHER, ACCOUNT, true);
  if (started) {
    const next = await d.openNotes(OTHER);
    await d.saveNotes(next, { progress: N.noProgress(), keys: new Map() });
  }
  return { d, old };
}
test("new keys: the notes of the old ones go once the new ones are used", async () => {
  const docs = [file("a", "It was day.")];
  const { d, old } = await renewed(false);
  await d.forgetEarlier(docs);
  assert.deepEqual(await d.openNotes(SET), old, "nothing was sent yet");
  const next = await d.openNotes(OTHER);
  const now = await d.saveNotes(next, { ...next, keys: new Map() });
  await d.forgetEarlier(docs);
  assert.equal(await d.openNotes(SET), "nothing");
  assert.deepEqual(await d.openNotes(OTHER), now);
  assert.equal(await d.saveNotes(old, old), "changed", "a late answer");
});

test("new keys: old notes with words that the writing hasn't stay", async () => {
  const { d, old } = await renewed();
  for (const docs of [
    [],
    [file("a", "It was night.")],
    [file("b", "It was day.")],
  ]) {
    await d.forgetEarlier(docs);
    assert.deepEqual(await d.openNotes(SET), old);
  }
  // What came in and isn't in the writing yet.
  const progress = { ...N.noProgress(), expecting: waiting() };
  const batch = await d.saveNotes(old, { ...old, progress });
  await d.forgetEarlier([file("a", "It was day.")]);
  assert.deepEqual(await d.openNotes(SET), batch);
  // Nor what this Faden can't read.
  d.syncDb().stored.set(`${SET}.other`, { format: 2 });
  await d.forgetEarlier([]);
  assert.equal(await d.openNotes(SET), "newer");
  // With the account all go.
  await d.forgetNotes(ACCOUNT, new Map());
  assert.equal(ofAccounts(d), 0);
});

test("new keys: a tab that still has the old ones takes nothing away", async () => {
  const { d } = await renewed();
  const now = await d.openNotes(OTHER);
  const old = await d.openNotes(SET);
  await d.saveNotes(old, old);
  await d.forgetEarlier([file("a", "It was day.")]);
  assert.deepEqual(await d.openNotes(OTHER), now);
  // Nor from another account, though its words are all in the writing.
  const third = "53".repeat(16);
  await inUse(d, third, ELSE);
  await d.switchSending(third, ELSE, true);
  const theirs = await d.openNotes(third);
  await d.saveNotes(theirs, theirs);
  await d.forgetEarlier([file("a", "It was day.")]);
  assert.deepEqual(await d.openNotes(OTHER), now);
  // Nor while nobody is signed in.
  const other = await renewed();
  await other.d.forgetAll();
  await other.d.forgetEarlier([file("a", "It was day.")]);
  assert.equal(typeof (await other.d.openNotes(SET)), "object");
});

test("what the notes of old keys know and the writing doesn't", () => {
  const says = (progress, docs = []) =>
    N.isSpare({ progress: { ...N.noProgress(), ...progress } }, docs);
  const files = new Map([["a", common(1, "A", { markdown: "Only here." })]]);
  const doc = file("a", "Changed since.");
  assert.equal(says({ files }), false, "the file vanished");
  assert.equal(says({ files }, [doc]), true);
  const deleting = new Map([["a", TIME]]);
  assert.equal(says({ files, deleting }), true, "the writer deleted it");
  const sent = new Map([["a", [sendOf("One.", "1")]]]);
  assert.equal(says({ sent, deleting }), true);
  const gone = { rev: 2, deleted: true, sends: [], trashed: true };
  assert.equal(says({ files: new Map([["a", gone]]) }), true);
  const { titles } = full();
  const clashes = new Map([["a", [{ stands: {}, other: {} }]]]);
  assert.equal(says({ titles }, [doc]), false, "a title that gave way");
  assert.equal(says({ clashes }, [doc]), false, "whole texts to choose");
});

test("passages to choose keep the notes of old keys only while they are open", () => {
  const text = (two) => `It was night.\n\n${two}\n\nThe end.`;
  const server = makeServer(plain);
  const mac = makeDevice("Mac", server, [file("a", text("It rained."))]);
  const iPhone = makeDevice("iPhone", server, []);
  for (const d of [mac, iPhone]) d.sync();
  mac.write("a", text("It rained for four days."), 1);
  iPhone.write("a", text("It rained for five days."), 2);
  for (const d of [iPhone, mac]) d.sync();
  const doc = mac.docs.a;
  const [clash] = N.openClashes(mac.s, doc);
  assert.ok(clash.choices.length);
  const isSpare = (progress, doc) => N.isSpare({ progress }, [doc]);
  assert.equal(isSpare(mac.s, doc), false);
  const chosen = N.noteChoice(mac.s, doc, clash);
  assert.equal(chosen.clashes.size, 1, "an entry with nothing in it");
  assert.equal(isSpare(chosen, doc), true);
  const edited = { ...doc, markdown: text("Nothing of it is left.") };
  assert.equal(isSpare(mac.s, edited), true);
});

test("the account is deleted: also notes go whose owner can't be read", async () => {
  const left = async (about, keys = new Map()) => {
    const { d } = await sending();
    const at = `${SET}.about`;
    if (about) d.syncDb().stored.set(at, about);
    else d.syncDb().stored.delete(at);
    await d.forgetNotes(ACCOUNT, keys);
    return ofAccounts(d) > 0;
  };
  const of = (account) => new Map([[SET, { account }]]);
  for (const about of [undefined, { format: 2 }, { format: 1, on: 7 }]) {
    assert.equal(await left(about), false);
    assert.equal(await left(about, of(ACCOUNT)), false);
    assert.equal(await left(about, of(ELSE)), true, "another's, by its keys");
  }
  // What a newer Faden wrote may still say whose it is.
  assert.equal(await left({ format: 2, account: ELSE }), true);
  assert.equal(await left({ format: 2, account: ACCOUNT }, of(ELSE)), false);
});

test("a browser that refuses at once: each gives a rejection", async () => {
  const d = await device(null);
  const real = globalThis.indexedDB;
  globalThis.indexedDB = {
    open() {
      throw new DOMException("No.", "SecurityError");
    },
  };
  try {
    for (const ask of ["freeTexts", "openNotes", "openAbout", "readStore"]) {
      const asked = d[ask](SET);
      await assert.rejects(asked, { name: "SecurityError" }, ask);
    }
  } finally {
    globalThis.indexedDB = real;
  }
});

test("new keys: a version of the file has the words, or their text went", async () => {
  const { d } = await renewed();
  const revisions = [named("v", "It was day.")];
  await d.forgetEarlier([file("a", "New.", { revisions })]);
  assert.equal(await d.openNotes(SET), "nothing");
  const other = await renewed();
  await other.d.freeTexts();
  await other.d.forgetEarlier([]);
  assert.equal(await other.d.openNotes(SET), "nothing");
});

test("stopped at any moment, a send never has the text of another", async () => {
  const withSends = (...sends) => ({
    keys,
    progress: { ...N.noProgress(), sent: new Map([["a", sends]]) },
  });
  const { markdown: _, ...first } = sendOf("One.", "1");
  const last = new Set();
  for (let moment = 0; moment < 4; moment++) {
    const { d, notes } = await start();
    const one = await d.saveNotes(notes, withSends(sendOf("One.", "1")));
    let asked = 0;
    d.syncDb().closed = () => asked++ === moment;
    void d.saveNotes(one, withSends(first, sendOf("Two.", "2")));
    await new Promise((done) => setTimeout(done, 5));
    d.syncDb().closed = () => false;
    const sent = (await d.openNotes(SET)).progress.sent.get("a");
    assert.equal(N.fingerprint(sent.at(-1).markdown), sent.at(-1).print);
    assert.ok(sent.slice(0, -1).every((s) => !("markdown" in s)));
    last.add(sent.at(-1).markdown);
  }
  assert.deepEqual([...last].sort(), ["One.", "Two."]);
  // One that got there some other way isn't believed.
  const { d, notes } = await start();
  await d.saveNotes(notes, withSends(first, sendOf("Two.", "2")));
  const text = { format: 1, print: first.print, markdown: "One." };
  d.syncDb().stored.set(`${SET}.text.a`, text);
  const [, second] = (await d.openNotes(SET)).progress.sent.get("a");
  assert.equal("markdown" in second, false);
});

/** A device whose notes are stored and read anew after each step. */
function noting(name, server, docs) {
  const d = makeDevice(name, server, docs);
  const records = new Map();
  let notes = {
    set: SET,
    about: { account: ACCOUNT, on: true, started: true, counter: 1 },
    progress: N.noProgress(),
    keys: new Map(),
  };
  const store = (from, progress) => {
    const to = { ...notes, progress };
    for (const [name, record] of N.changesOf(from, to))
      if (record) records.set(name, structuredClone(record));
      else records.delete(name);
    records.set(N.aboutName(SET), N.stored(to.about));
    notes = N.readNotes(SET, structuredClone(records));
    assert.deepEqual(notes, to);
  };
  store(null, d.s);
  Object.defineProperty(d, "s", {
    get: () => notes.progress,
    set: (progress) => store(notes, progress),
  });
  return d;
}
test("whole rounds of two devices go on from what is stored", () => {
  const server = makeServer(plain);
  const mac = noting("Mac", server, [
    file("a", "One.\n\nTwo.", { revisions: [named("v", "One.")] }),
    file("b", "It was night."),
  ]);
  const iPhone = noting("iPhone", server, []);
  const round = () => [mac, iPhone, mac, iPhone].forEach((d) => d.sync());
  round();
  // Answers get lost, and the writer goes on.
  mac.write("a", "One.\n\nTwo, new.", 2);
  mac.sync("before the answers");
  mac.write("a", "One.\n\nTwo, newer.", 3);
  mac.sync("before the list");
  // Both change the same words, and other things.
  iPhone.write("a", "One.\n\nTwo, other.", 4);
  iPhone.addFolder("Früh");
  iPhone.rename("b", "Night", "Früh");
  iPhone.w = { ...iPhone.w, goals: { daily: 500 } };
  round();
  assert.equal(iPhone.docs.a.markdown, mac.docs.a.markdown);
  assert.equal(mac.docs.b.title, "Night");
  assert.equal(mac.w.goals.daily, 500);
  // Stopped with the writing half taken in; names cleared, files deleted.
  mac.clearName("a", "v");
  mac.delete("b");
  mac.sync();
  iPhone.sync("before the writing is saved");
  iPhone.sync("after the writing is saved");
  round();
  assert.equal(iPhone.docs.b, undefined);
  for (const d of [mac, iPhone]) {
    assert.equal(d.s.sent.size + d.s.sentVersions.size, 0);
    assert.deepEqual(d.s.sentLists, []);
  }
  assert.deepEqual(mac.tree(), iPhone.tree());
});

test("no room: nothing of it is stored, and the texts of sends can go", async () => {
  const { d, notes } = await sending();
  const before = stored(d);
  const next = { ...notes, progress: taken(notes) };
  d.syncDb().refused = true;
  await assert.rejects(d.saveNotes(notes, next), /Full/);
  assert.deepEqual(stored(d), before);
  // Nothing can be written now, only deleted.
  d.syncDb().refusesOnce = true;
  assert.equal(await d.freeTexts(), true, "at the second try");
  assert.equal(await d.freeTexts(), false);
  const { progress } = await d.openNotes(SET);
  const [old, last] = progress.sent.get("a");
  assert.deepEqual([old.print, last.print], ["old", "new"]);
  assert.deepEqual(last.sends, ["one"]);
  assert.equal("markdown" in last, false);
  assert.equal(progress.files.get("a").markdown, "It was night.");
  // Who had read them goes on.
  d.syncDb().refused = false;
  const after = await d.saveNotes(notes, next);
  assert.deepEqual(await d.openNotes(SET), after);
});

test("stopped at any moment: all of a change is there, or nothing", async () => {
  const counters = [];
  // The database is opened in a transaction of its own.
  for (let moment = 0; moment < 4; moment++) {
    const { d, notes } = await sending();
    const before = stored(d);
    let asked = 0;
    const db = d.syncDb();
    db.closed = () => asked++ === moment;
    void d.saveNotes(notes, { ...notes, progress: taken(notes) });
    await new Promise((done) => setTimeout(done, 5));
    db.closed = () => false;
    const { about, progress } = await d.openNotes(SET);
    counters.push(about.counter - notes.about.counter);
    if (!counters.at(-1)) assert.deepEqual(stored(d), before);
    else assert.deepEqual(progress, taken(notes));
  }
  assert.ok(counters.includes(0) && counters.includes(1));
});

test("a newer Faden's notes and damaged ones are told apart, and left alone", async () => {
  const { d, notes } = await sending();
  const good = stored(d);
  const name = (rest) => `${SET}.${rest}`;
  const less = (rest, field) => [
    name(rest),
    { ...good.get(name(rest)), [field]: undefined },
  ];
  const damaged = {
    "no number of a file": less("file.a", "rev"),
    "no text of a file": less("file.a", "markdown"),
    "no fingerprint of a version": less('version.["a","v.1/x"]', "print"),
    "no fingerprints": less('prints.["a","w"]', "prints"),
    "nothing sent": less("sent.a", "sent"),
    "a text of nothing": less("text.a", "print"),
    "no key": less(`key.${"f1".repeat(16)}`, "key"),
    "no lists": less("list", "sent"),
    "no settings": less("settings", "sent"),
    "a part of the rest": less("rest", "deleting"),
    "no account": less("about", "account"),
    "no format": less("rest", "format"),
    "joined again, or not": [
      name("about"),
      {
        ...good.get(name("about")),
        joins: { copy: "c", device: "d", again: "yes" },
      },
    ],
    "an unknown name": [name("other"), { format: 1 }],
  };
  for (const [what, [at, value]] of Object.entries(damaged)) {
    d.syncDb().stored = new Map(good).set(at, value);
    assert.equal(await d.openNotes(SET), "damaged", what);
  }
  // Each part of what waits, and which versions had their names cleared.
  const rest = good.get(name("rest"));
  const wrong = [
    { ...rest, cleared: undefined },
    { ...rest, cleared: new Set() },
    ...Object.keys(waiting()).flatMap((part) =>
      [...(["list", "settings"].includes(part) ? [] : [undefined]), "x"]
        .filter((value) => !["at", "batch"].includes(part) || value !== "x")
        .map((value) => ({
          ...rest,
          expecting: { ...waiting(), [part]: value },
        })),
    ),
  ];
  for (const value of wrong) {
    d.syncDb().stored = new Map(good).set(name("rest"), value);
    assert.equal(await d.openNotes(SET), "damaged");
  }
  for (const gone of ["rest", "about"]) {
    d.syncDb().stored = new Map(good);
    d.syncDb().stored.delete(name(gone));
    assert.equal(await d.openNotes(SET), "damaged", `without ${gone}`);
  }
  d.syncDb().stored = new Map(good).set(name("other"), { format: 2 });
  assert.equal(await d.openNotes(SET), "newer");
  for (const [format, says] of [
    [2, "newer"],
    [undefined, "damaged"],
  ]) {
    d.syncDb().stored = new Map(good).set(name("about"), { format });
    const before = stored(d);
    assert.equal(await d.openAbout(SET), says);
    assert.equal(await d.switchSending(SET, ACCOUNT, false), says);
    assert.equal(await d.saveNotes(notes, notes), "changed");
    // Only that the writer switched it off, which isn't in the notes.
    const now = stored(d);
    assert.deepEqual(now.get("off").accounts, new Map([[ACCOUNT, "writer"]]));
    now.delete("off");
    assert.deepEqual(now, before);
  }
});

test("the notes leave the room that saving the writing may need", () => {
  assert.equal(N.filesAtOnce({ quota: 100, usage: 60 }, 20), 20);
  assert.equal(N.filesAtOnce({ quota: 100, usage: 61 }, 20), 0);
  assert.equal(N.filesAtOnce({}, 20), 5, "the browser doesn't say");
});

test("an answer is stored with the notes, and stops who goes on from the ones before", async () => {
  const { d, notes } = await sending();
  let told = 0;
  const stop = d.onNotesChange(() => told++);
  const answered = { upTo: 14, is: "delete" };
  const { restored } = notes.progress;
  const answer = (set, answered) =>
    d.answerDeletions(set, { restored, ...answered });
  assert.equal(await answer(SET, answered), true);
  await Promise.resolve();
  assert.equal(told, 1);
  assert.equal(await d.saveNotes(notes, { progress: full(), keys }), "changed");
  const now = await d.openNotes(SET);
  assert.deepEqual(now.progress, { ...full(), answered });

  // Too late, to an older question, of a set without notes, switched off, or from a newer Faden.
  const before = stored(d);
  const isLeft = async (set, answered) => {
    assert.equal(await answer(set, answered), false);
    assert.deepEqual(stored(d), before);
  };
  // Asked before the server was put back.
  await isLeft(SET, { upTo: 20, is: "back", restored: restored + 1 });
  await isLeft(SET, { upTo: 7, is: "back" });
  await isLeft(SET, { upTo: 13, is: "back" });
  await isLeft(OTHER, answered);
  before.set(`${SET}.rest`, { ...before.get(`${SET}.rest`), format: 2 });
  d.syncDb().stored = new Map(before);
  await isLeft(SET, answered);
  stop();
  await d.switchSending(SET, ACCOUNT, false);
  assert.equal(await answer(SET, answered), false);
});
