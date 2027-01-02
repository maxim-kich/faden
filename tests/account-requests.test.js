// Signing in and out, the account and its devices, and deleting it: the app's
// code against the server's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADA, codeIn, DAY, MINUTE, site, wrong } from "./account-site.js";
import { device, lost, once, unanswered } from "./account-app.js";
import { loadTs } from "./load-ts.js";

const { readAnswer, readDevices, deviceName, onDevice } = await loadTs(
  "core/account/answers.ts",
);
const ok = { is: "ok" };

const lastCode = async (w) => codeIn((await w.sent()).at(-1)?.text);
/** Signs `d` in, for the first time after an invitation. */
async function signIn(w, d, email = ADA) {
  const known = (await w.rows("account")).some((a) => a.email === email);
  if (!known) await w.invite(email);
  assert.deepEqual(await d.askForCode(email, w.now), ok);
  assert.deepEqual(await d.enterCode(await lastCode(w), w.now), ok);
}
async function start() {
  const w = site();
  const d = await device(w);
  await signIn(w, d);
  return { w, d };
}
/** Nothing was sent yet. */
const notes = async () => {};
const session = async (d) => (await d.readStore()).session;

test("signing in, the account and its devices", async () => {
  const { w, d } = await start();
  const { token, account, email, set } = await session(d);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.deepEqual([email, set], [ADA, null]);
  assert.equal(account, (await w.rows("account"))[0].id);
  assert.equal((await d.readStore()).asked, null);
  assert.deepEqual(await d.checkKeys(), {
    is: "ok",
    keys: "first",
    notice: null,
  });

  w.now += MINUTE;
  const phone = await device(w);
  await signIn(w, phone);
  const { devices } = await d.listDevices();
  assert.deepEqual(
    devices.map((x) => x.this),
    [true, false],
  );
  assert.deepEqual(await d.signOutDevice(devices[1].id), ok);
  assert.deepEqual(await phone.checkKeys(), { is: "signed-out" });
  const left = await session(phone);
  assert.deepEqual([left.token, left.email], [null, ADA]);
  // From now on it doesn't even ask.
  phone.asked.length = 0;
  assert.deepEqual(await phone.listDevices(), { is: "signed-out" });
  assert.deepEqual(phone.asked, []);
});

test("which keys the server has is noted, also that it has none by now", async () => {
  const { d } = await start();
  await d.change((kept) => ({
    ...kept,
    session: { ...kept.session, set: "51".repeat(16) },
  }));
  assert.deepEqual(await d.checkKeys(), {
    is: "ok",
    keys: "first",
    notice: null,
  });
  assert.equal((await session(d)).set, null);
});

test("who is signed in doesn't sign in again beside it", async () => {
  const { w, d } = await start();
  await d.askForCode(ADA, w.now);
  const before = await session(d);
  d.asked.length = 0;
  assert.deepEqual(await d.enterCode(await lastCode(w), w.now), {
    is: "changed",
  });
  assert.deepEqual(d.asked, []);
  assert.deepEqual(await session(d), before);
});

test("nothing is asked, and no code is wasted, where nothing can be kept", async () => {
  const w = site();
  const d = await device(w);
  await d.readStore();
  d.db().refused = true;
  assert.deepEqual(await d.askForCode(ADA, w.now), { is: "not-kept" });
  assert.deepEqual(d.asked, []);
});

test("wrong codes, old ones, and an address that isn't invited", async () => {
  const w = site();
  const d = await device(w);
  assert.deepEqual(await d.enterCode("12345678", w.now), { is: "code-over" });
  assert.deepEqual(await d.askForCode(ADA, w.now), ok, "no email isn't told");
  assert.deepEqual(await w.sent(), []);
  assert.deepEqual(await d.askForCode("ada", w.now), {
    is: "bad-request",
  });
  await w.invite(ADA);
  await d.askForCode(ADA, w.now);
  const code = await lastCode(w);
  assert.deepEqual(await d.enterCode(wrong(code), w.now), {
    is: "wrong-code",
  });
  d.asked.length = 0;
  w.now += 10 * MINUTE;
  assert.deepEqual(await d.enterCode(code, w.now), { is: "code-over" });
  assert.deepEqual(d.asked, [], "known here already");
  await d.forgetCode();
  assert.equal((await d.readStore()).asked, null);
});

test("signing in, and the answer is lost", async () => {
  const w = site();
  const d = await device(w);
  await w.invite(ADA);
  await d.askForCode(ADA, w.now);
  const code = await lastCode(w);
  // Never arrived: the same code works.
  d.net = once("POST /sign-in", lost);
  assert.deepEqual(await d.enterCode(code, w.now), { is: "no-answer" });
  // Arrived: it doesn't, and a new code does.
  d.net = once("POST /sign-in", unanswered);
  assert.deepEqual(await d.enterCode(code, w.now), { is: "no-answer" });
  assert.deepEqual(await d.enterCode(code, w.now), { is: "code-over" });
  await signIn(w, d);
  assert.ok((await session(d)).token);
});

test("of two tabs signing in, the second gives its sign-in back", async () => {
  const { w } = await start();
  const d = await device(w);
  await d.askForCode(ADA, w.now);
  const first = await lastCode(w);
  let second;
  // While the first tab's sign-in is on its way, the second does all of it.
  d.net = once("POST /sign-in", async (_asked, send) => {
    const answer = await send();
    await d.askForCode(ADA, w.now);
    second = await d.enterCode(await lastCode(w), w.now);
    return answer;
  });
  assert.deepEqual(await d.enterCode(first, w.now), { is: "changed" });
  assert.deepEqual(second, ok);
  assert.equal((await d.listDevices()).devices.length, 2, "and not three");
});

test("a sign-in that comes after signing out, or going back, is given back", async () => {
  for (const leave of ["signOut", "forgetCode"]) {
    const w = site();
    const d = await device(w);
    await w.invite(ADA);
    await d.askForCode(ADA, w.now);
    d.net = once("POST /sign-in", async (_asked, send) => {
      const answer = await send();
      await d[leave]();
      return answer;
    });
    assert.deepEqual(await d.enterCode(await lastCode(w), w.now), {
      is: "changed",
    });
    assert.equal(await session(d), null);
    assert.deepEqual(await w.rows("session"), []);
  }
});

test("a code is entered, and forgotten, only for the attempt that is shown", async () => {
  const w = await site();
  const d = await device(w);
  await d.askForCode(ADA, w.now);
  const shown = (await d.whoIsHere(w.now)).awaited.attempt;
  // Another tab asks for another address.
  await d.askForCode("b@example.com", w.now);
  const before = d.asked.length;
  const changed = { is: "changed" };
  assert.deepEqual(await d.enterCode("12345678", w.now, shown), changed);
  assert.deepEqual(await d.forgetCode(shown), changed);
  const { awaited } = await d.whoIsHere(w.now);
  assert.equal(awaited.email, "b@example.com");
  assert.equal(d.asked.length, before, "nothing was sent");
  assert.deepEqual(await d.forgetCode(awaited.attempt), ok);
  assert.equal((await d.whoIsHere(w.now)).awaited, null);
});

test("a late answer to an old request for a code changes nothing", async () => {
  const { w } = await start();
  const d = await device(w);
  const asked = async () => (await d.readStore()).asked;
  const meanwhile = (run) =>
    once("POST /code", async (_asked, send) => {
      const answer = await send();
      await run();
      return answer;
    });
  // Another address, asked for later and answered first.
  d.net = meanwhile(() => d.askForCode("b@example.com", w.now));
  assert.deepEqual(await d.askForCode(ADA, w.now), { is: "changed" });
  assert.equal((await asked()).email, "b@example.com");
  for (const leave of ["signOut", "forgetCode"]) {
    d.net = meanwhile(() => d[leave]());
    assert.deepEqual(await d.askForCode(ADA, w.now), { is: "changed" });
    assert.equal(await asked(), null);
  }
});

test("a code from before still works if no other could be asked for", async () => {
  const { w } = await start();
  const d = await device(w);
  await d.askForCode(ADA, w.now);
  const code = await lastCode(w);
  d.net = once("POST /code", lost);
  assert.deepEqual(await d.askForCode(ADA, w.now), { is: "no-answer" });
  assert.deepEqual(await d.enterCode(code, w.now), ok);
});

test("a sign-in that can't be stored is given back", async () => {
  const w = site();
  const d = await device(w);
  await w.invite(ADA);
  await d.askForCode(ADA, w.now);
  const code = await lastCode(w);
  d.db().refused = true;
  assert.deepEqual(await d.enterCode(code, w.now), { is: "not-kept" });
  assert.deepEqual(await w.rows("session"), []);
});

test("signing out goes first here, then on the server", async () => {
  const { w, d } = await start();
  d.net = async (_asked, send) => {
    assert.equal((await d.readStore()).session, null);
    return send();
  };
  assert.deepEqual(await d.signOut(), { is: "ok", told: true });
  assert.deepEqual(await w.rows("session"), []);

  d.net = (_asked, send) => send();
  await signIn(w, d);
  d.net = lost;
  assert.deepEqual(await d.signOut(), { is: "ok", told: false });
  assert.equal((await d.readStore()).session, null);
});

test("no answer but the server's own says signed out", async () => {
  const { d } = await start();
  const page = (status, body) => async () =>
    new Response(body, { status, headers: { "Content-Type": "text/html" } });
  for (const [net, is] of [
    [lost, "no-answer"],
    [page(401, "<h1>Sign in to the hotel</h1>"), "not-available"],
    [page(401, '{"error":"operator"}'), "not-available"],
    [page(200, "<h1>Welcome</h1>"), "not-available"],
    [page(200, "{}"), "not-available"],
    [page(503, '{"error":"not-available"}'), "not-available"],
    [page(429, '{"error":"too-many"}'), "wait"],
    [page(500, ""), "not-available"],
  ]) {
    d.net = net;
    assert.deepEqual(await d.checkKeys(), { is });
    assert.ok((await session(d)).token);
  }
});

test("a request is given up after 20 seconds, also in the middle of its answer", async (t) => {
  const { d } = await start();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const net of [
    () => new Promise(() => {}),
    async () => ({ text: () => new Promise(() => {}) }),
  ]) {
    let begun;
    const waiting = new Promise((resolve) => (begun = resolve));
    d.net = (...given) => (begun(), net(...given));
    const answer = d.listDevices();
    await waiting;
    t.mock.timers.tick(20_000);
    assert.deepEqual(await answer, { is: "no-answer" });
  }
});

test("signed out by the server, and it can't be stored: that is said", async () => {
  const { w, d } = await start();
  w.now += 181 * DAY;
  d.db().refused = true;
  assert.deepEqual(await d.checkKeys(), { is: "not-kept" });
  d.db().refused = false;
  assert.deepEqual(await d.checkKeys(), { is: "signed-out" });
  assert.equal((await session(d)).token, null);
});

test("a late answer to an old sign-in changes nothing", async () => {
  const { w, d } = await start();
  const old = (await session(d)).device;
  d.net = once("GET ", async (_asked, send) => {
    await d.signOut();
    await signIn(w, d);
    return send();
  });
  assert.deepEqual(await d.checkKeys(), { is: "changed" });
  const now = await session(d);
  assert.ok(now.token);
  assert.notEqual(now.device, old);
});

test("deleting the account", async () => {
  const { w, d } = await start();
  assert.deepEqual(await d.deleteAccount(notes), ok);
  assert.equal((await d.readStore()).session, null);
  assert.deepEqual(await w.rows("account"), []);
});

test("deleting leaves the account that another tab signed in to meanwhile", async () => {
  const { w, d } = await start();
  const later = {
    account: "b2".repeat(16),
    device: "d2".repeat(16),
    token: "72".repeat(32),
    email: "b@example.com",
    set: null,
    notice: null,
  };
  d.net = async (_asked, send) => {
    const answer = await send();
    // Right before the clearing: idb-keyval opens a transaction of its own
    // before that.
    d.db().before.push(null, () => {
      d.db().stored = new Map([["session", { format: 1, ...later }]]);
    });
    return answer;
  };
  assert.deepEqual(await d.deleteAccount(notes), ok);
  assert.deepEqual(await session(d), later);
});

test("deleting, and another request hears first that this device is signed out", async () => {
  const { w, d } = await start();
  d.net = once("POST /delete", async (_asked, send) => {
    const answer = await send();
    assert.deepEqual(await d.listDevices(), { is: "signed-out" });
    return answer;
  });
  assert.deepEqual(await d.deleteAccount(notes), ok);
  assert.equal((await d.readStore()).session, null);
  assert.deepEqual(await w.rows("account"), []);
});

test("deleting, and the answer is lost: nothing goes here by itself, and asking again finds out", async () => {
  // Asked again at once, or after something else has noted that this device
  // isn't signed in.
  for (const noted of [false, true]) {
    const { w, d } = await start();
    d.net = once("POST /delete", unanswered);
    assert.deepEqual(await d.deleteAccount(notes), { is: "no-answer" });
    assert.ok((await session(d)).token);
    if (noted) assert.deepEqual(await d.listDevices(), { is: "signed-out" });
    assert.equal((await session(d)).email, ADA);
    assert.deepEqual(await d.deleteAccount(notes), ok);
    assert.equal((await d.readStore()).session, null);
    assert.deepEqual(await w.rows("account"), []);
  }
});

test("deleted, and the keys can't be removed here: only that is tried again", async () => {
  const { w, d } = await start();
  d.db().refused = true;
  const answer = await d.deleteAccount(notes);
  assert.equal(answer.is, "not-removed");
  assert.deepEqual(await w.rows("account"), []);
  assert.ok((await session(d)).token);
  d.net = lost;
  assert.equal(await answer.remove(), false);
  d.db().refused = false;
  assert.equal(await answer.remove(), true);
  assert.equal((await d.readStore()).session, null);
});

test("deleting takes sync's notes first: without the keys nothing says whose they are", async () => {
  const { d } = await start();
  await (await d.newRecoveryKey()).save();
  const { session: before, keys } = await d.readStore();
  const seen = [];
  const answer = await d.deleteAccount(async (account, given) => {
    seen.push([account, [...given.keys()], !!(await session(d))]);
    if (seen.length === 1) throw new Error("full");
  });
  assert.equal(answer.is, "not-removed");
  assert.ok(await session(d), "the keys are still there");
  assert.equal(await answer.remove(), true);
  const each = [before.account, [...keys.keys()], true];
  // And once more when they are gone.
  assert.deepEqual(seen, [each, each, [each[0], each[1], false]]);
  assert.equal((await d.readStore()).keys.size, 0);
});

test("deleting, and sync begins by an answer from before: nothing of it stays", async () => {
  const { d } = await start();
  await (await d.newRecoveryKey()).save();
  const [set] = (await d.readStore()).keys.keys();
  let times = 0;
  const answer = await d.deleteAccount(async (account, keys) => {
    await d.forgetNotes(account, keys);
    if (!times++) await d.startSending(set, account);
    assert.equal(await d.hasSets(), times === 1);
  });
  assert.deepEqual([answer, times], [ok, 2]);
});

test("deleting on a device that was signed out: it says so, and keeps the keys", async () => {
  const { w, d } = await start();
  await w.db.prepare("DELETE FROM session").run();
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await d.deleteAccount(notes), { is: "signed-out" });
    const { token, email } = await session(d);
    assert.deepEqual([token, email], [null, ADA]);
  }
  assert.equal((await w.rows("account")).length, 1);
  // The request never arrived: nothing is claimed.
  d.net = lost;
  assert.deepEqual(await d.deleteAccount(notes), { is: "no-answer" });
  await d.signOut();
  assert.deepEqual(await d.deleteAccount(notes), { is: "signed-out" });
});

/** Ada's keys are here, her sign-in is over, and somebody else has signed in and
 *  has keys. */
async function twoAccounts() {
  const { w, d } = await start();
  await (await d.newRecoveryKey()).save();
  const hers = [...(await d.readStore()).keys];
  // The server ends the sign-in: that alone takes no keys.
  const end = async () => {
    await w.db.prepare("DELETE FROM session").run();
    assert.deepEqual(await d.listDevices(), { is: "signed-out" });
  };
  await end();
  await signIn(w, d, "b@example.com");
  await (await d.newRecoveryKey()).save();
  assert.equal((await d.readStore()).keys.size, 2);
  return { w, d, hers, end };
}

test("signing out and forgetting leave the keys of another account", async () => {
  for (const forgotten of [false, true]) {
    const { w, d, hers, end } = await twoAccounts();
    if (forgotten) await end();
    assert.equal((await d.signOut()).is, "ok");
    const left = await d.readStore();
    assert.deepEqual([left.session, left.asked], [null, null]);
    assert.deepEqual([...left.keys], hers);
    // They are in use again once she is back.
    await signIn(w, d);
    assert.equal((await d.checkKeys()).keys, "ready");
  }
});

test("signing out where the browser refuses: another account's keys don't go with the database", async () => {
  const { d } = await twoAccounts();
  const { session: before, keys } = await d.readStore();
  let deleted = 0;
  globalThis.indexedDB.deleteDatabase = () => {
    deleted++;
    throw new Error("not asked for");
  };
  d.db().refusesOnce = true;
  assert.deepEqual(await d.signOut(), { is: "not-kept" });
  delete globalThis.indexedDB.deleteDatabase;
  assert.equal(deleted, 0);
  assert.deepEqual(await session(d), before);
  assert.equal((await d.readStore()).keys.size, keys.size);
  assert.equal((await d.signOut()).is, "ok");
});

test("only the account of the sign-in it was asked for is deleted", async () => {
  const { w, d } = await start();
  const { device: here } = await session(d);
  await d.signOut();
  await signIn(w, d, "b@example.com");
  d.asked.length = 0;
  assert.deepEqual(await d.deleteAccount(notes, here), { is: "changed" });
  await d.signOut();
  assert.deepEqual(await d.deleteAccount(notes, here), { is: "changed" });
  assert.ok(!d.asked.some((path) => path.endsWith("/delete")));
  assert.equal((await w.rows("account")).length, 2);
});

test("deleting leaves the keys of another account", async () => {
  const { w, d, hers } = await twoAccounts();
  assert.deepEqual(await d.deleteAccount(notes), ok);
  const left = await d.readStore();
  assert.deepEqual([left.session, left.asked], [null, null]);
  assert.deepEqual([...left.keys], hers);
  assert.equal((await w.rows("account")).length, 1);
});

test("a device without contact for long is signed out", async () => {
  const { w, d } = await start();
  w.now += 181 * DAY;
  assert.deepEqual(await d.checkKeys(), { is: "signed-out" });
});

test("an answer means only what the server's words mean", () => {
  assert.deepEqual(readAnswer(204, undefined), { is: "ok", body: {} });
  for (const body of [undefined, null, "text", 5])
    assert.deepEqual(readAnswer(200, body), { is: "not-available" });
  // The right word with another status, and names every object has.
  for (const [status, error] of [
    [200.5, "x"],
    [403, "signed-out"],
    [401, "constructor"],
    [500, "wait"],
  ])
    assert.deepEqual(readAnswer(status, { error }), { is: "not-available" });
  const one = {
    id: "a1".repeat(16),
    name: "Mac",
    added: 1,
    seenDay: 1,
    this: true,
  };
  assert.deepEqual(readDevices([one]), [one]);
  for (const bad of [
    null,
    {},
    [null],
    [{ ...one, name: 5 }],
    [{ ...one, id: "../x" }],
  ])
    assert.equal(readDevices(bad), null);
});

test("what a device calls itself", () => {
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605";
  const phone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)";
  for (const [agent, touch, name] of [
    [`${mac} Version/18.0 Safari/605.1.15`, 0, "Mac, Safari"],
    [`${mac} Version/18.0 Safari/605.1.15`, 5, "iPad, Safari"],
    [`${mac} Chrome/140.0 Safari/537.36`, 0, "Mac, Chrome"],
    [`${phone} Version/18.0 Mobile/15E148 Safari/604.1`, 5, "iPhone, Safari"],
    [`${phone} AppleWebKit/605 Mobile/15E148`, 5, "iPhone, browser"],
    [`${phone} CriOS/140.0 Mobile/15E148 Safari/604.1`, 5, "iPhone, Chrome"],
    ["(Windows NT 10.0) Chrome/140 Safari/537 Edg/140", 0, "Windows, Edge"],
    ["(Linux; Android 14) Chrome/140 Mobile Safari/537", 5, "Android, Chrome"],
    ["(X11; Linux x86_64; rv:140.0) Firefox/140.0", 0, "Linux, Firefox"],
    ["", 0, "Device, browser"],
  ])
    assert.equal(deviceName(agent, touch), name);
});

test("where something was done, in words", () => {
  for (const [name, words] of [
    ["iPhone, Safari", "on your iPhone"],
    ["iPad, browser", "on your iPad"],
    ["Mac, Chrome", "on your Mac"],
    ["Chromebook, Chrome", "on your Chromebook"],
    ["Android, Chrome", "on your Android device"],
    ["Windows, Edge", "on your Windows computer"],
    ["Linux, Firefox", "on your Linux computer"],
    ["Device, browser", "on another device"],
    // Whatever another device says of itself: only names from here are shown.
    ["Toaster, <b>", "on another device"],
    ["", "on another device"],
  ])
    assert.equal(onDevice(name), words);
});
