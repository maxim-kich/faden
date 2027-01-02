// What the writer answers sync (src/platform/sync/news.ts), with ends of rounds
// as they are said here: what is stored has to be about what was shown.
import assert from "node:assert/strict";
import { test } from "node:test";
import { device } from "./account-app.js";
import { ADA, codeIn } from "./account-site.js";
import { site } from "./locked-files-site.js";
import { file } from "./sync-devices.js";

const listeners = new Set();
let now = null;
globalThis.fakeDriver = {
  sending: () => now,
  sendNow() {},
  onSending: (tell) => (listeners.add(tell), () => listeners.delete(tell)),
};
const ends = (is, by = signedIn) => {
  now = { is, by };
  listeners.forEach((tell) => tell());
};
const settled = () => new Promise((resolve) => setTimeout(resolve, 30));

const w = await site();
const d = await device(w, [
  {
    path: "platform/sync/news.ts",
    from: 'import { onSending, sending, sendNow, type Sending } from "./driver";',
    to: "const { onSending, sending, sendNow } = globalThis.fakeDriver;",
  },
]);
await w.invite(ADA);
await d.askForCode(ADA, w.now);
await d.enterCode(codeIn((await w.sent()).at(-1).text), w.now);
await (await d.newRecoveryKey()).save();
const { connection: by } = await d.connection();
by.end();
const r = await d.rounds();
const { device: id } = (await d.readStore()).session;
const signedIn = { set: by.set, device: id };

const docs = Array.from({ length: 15 }, (_, i) => file(`f${i}`, "x"));
/** The question about the first `n` files, deleted until `upTo`. */
const many = (upTo, n) => ({
  is: "many-deleted",
  upTo,
  restored: 0,
  files: docs.slice(0, n).map(({ id }) => ({ file: id })),
});
const kept = () => d.openNews(by.set, by.account);
/** A tab, where sync is on and has sent before. */
async function tab() {
  now = null;
  await d.forgetSync();
  await d.switchSending(by.set, by.account, true);
  const notes = await d.openNotes(by.set);
  await d.saveNotes(notes, { progress: r.noProgress(), keys: new Map() });
  const at = { news: null };
  const around = {
    stored: () => ({ docs }),
    onSaved: () => () => {},
    now: () => w.now,
    newCopyId: () => "copy",
  };
  Object.assign(
    at,
    r.keepTelling(around, (news) => (at.news = news)),
  );
  await settled();
  return at;
}

for (const is of ["delete", "back"])
  test(`"${is}" goes for the files that were shown, and no later ones`, async () => {
    const t = await tab();
    ends(many(50, 11));
    await settled();
    assert.equal(t.news.standing.files.length, 11);
    // A round ends with more of them, and that isn't shown yet.
    ends(many(60, 14));
    assert.equal(t.news.standing.files.length, 11);
    assert.equal(await t.answers.deletions(is), true);
    assert.deepEqual((await kept()).answered, { upTo: 50, is });
    // The others are asked about by themselves.
    assert.equal(t.news.standing.files.length, 14);
    const other = is === "delete" ? "back" : "delete";
    assert.equal(await t.answers.deletions(other), true);
    assert.deepEqual((await kept()).answered, { upTo: 60, is: other });
    t.stop();
  });

test("the first of two answers to a question counts", async () => {
  const t = await tab();
  ends(many(50, 11));
  await settled();
  const both = [t.answers.deletions("back"), t.answers.deletions("delete")];
  assert.deepEqual(await Promise.all(both), [true, false]);
  assert.deepEqual((await kept()).answered, { upTo: 50, is: "back" });
  t.stop();
});

test('"Not now" holds while another tab remembers a round that was done', async () => {
  const t = await tab();
  ends({ is: "done" });
  await settled();
  // Another tab asks since, and the writer puts it off there.
  await d.putOff(by.set, { question: many(50, 11), device: id });
  await settled();
  // It has its turn there: that says nothing of the question.
  ends({ is: "elsewhere" });
  await settled();
  assert.equal((await kept()).later.question.upTo, 50);
  // A round here that ends well says that it is over.
  ends({ is: "done" });
  await settled();
  assert.equal((await kept()).later, undefined);
  t.stop();
});

test("once the notes are gone, nothing can be put off", async () => {
  const t = await tab();
  ends(many(50, 11));
  await settled();
  const gone = d.forgetNotes(by.account, new Map());
  assert.equal(await t.answers.later(), false);
  await gone;
  assert.equal(await d.hasSets(), false);
  t.stop();
});

test("what came in with joining can't be read: sync goes on without it", async () => {
  const t = await tab();
  const name = `${by.set}.joined`;
  d.syncDb().stored.set(name, { format: 1, sum: {} });
  assert.equal(typeof (await d.openNotes(by.set)), "object");
  assert.equal((await kept()).joined, undefined);
  t.stop();
});

test("how a round ended is told of the sign-in it was for, and of no other", async () => {
  const t = await tab();
  const signIn = (device) =>
    d.change((kept) => ({ ...kept, session: { ...kept.session, device } }));
  const other = [...id].reverse().join("");
  const no = { is: "no-copy" };
  // Signed in anew, and that one's round ends before anybody has looked.
  await signIn(other);
  ends(no, { ...signedIn, device: other });
  await settled();
  assert.deepEqual(t.news.standing, { is: "stopped", why: "no-copy" });
  // The same the other way, and then a round from before comes in late.
  await signIn(id);
  await settled();
  assert.deepEqual(t.news.standing, { is: "on" });
  // Or one with the keys of before.
  for (const by of [{ device: other }, { set: "5e".repeat(16) }]) {
    ends(many(50, 11), { ...signedIn, ...by });
    await settled();
    assert.deepEqual(t.news.standing, { is: "on" });
  }
  assert.equal(await t.answers.deletions("delete"), false);
  t.stop();
});

test("how the rounds go: what is told from one to the next, and of whom", async () => {
  const t = await tab();
  const after = async (...is) => {
    for (const one of is) ends(one);
    await settled();
    return t.news.round;
  };
  const done = { is: "done", checked: w.now };
  const sending = { is: "sending", sent: 1, of: 3 };
  assert.deepEqual(await after({ is: "done" }), done);
  assert.deepEqual(await after(sending), sending);
  // It goes on at once, or after a moment.
  assert.deepEqual(await after({ is: "again" }), sending);
  assert.deepEqual(await after({ is: "wait", seconds: 9 }), sending);
  // Another tab has its turn: as it was before, and the second time that is told.
  assert.deepEqual(await after({ is: "elsewhere" }), done);
  assert.deepEqual(await after({ is: "elsewhere" }), { is: "other-tab" });
  assert.deepEqual(await after({ is: "done" }, { is: "elsewhere" }), done);

  // Nothing of it is said of another sign-in, or after it was switched off.
  const signIn = (device) =>
    d.change((kept) => ({ ...kept, session: { ...kept.session, device } }));
  await signIn([...id].reverse().join(""));
  await settled();
  assert.deepEqual(t.news, { standing: { is: "on" } });
  await signIn(id);
  assert.deepEqual(await after({ is: "done" }), done);
  await t.answers.switchOff();
  await t.answers.switchOn();
  await settled();
  assert.deepEqual(t.news, { standing: { is: "on" } });
  t.stop();
});
