// The keys of a signed-in account: the app's code against the server's. What
// must hold wherever the page is closed: the server never has something that
// opens only with a code the writer didn't save.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADA, codeIn, site } from "./account-site.js";
import { device, lost, once, unanswered } from "./account-app.js";
import { loadTs } from "./load-ts.js";

const K = await loadTs("keys/index.ts");
const ready = { is: "ok", keys: "ready", notice: null };
const waiting = { ...ready, keys: "waiting" };
const needed = { ...ready, keys: "needed" };
const refused = { ...ready, notice: "refused" };

async function signIn(w, d, email = ADA) {
  await w.invite(email);
  await d.askForCode(email, w.now);
  const code = codeIn((await w.sent()).at(-1).text);
  assert.deepEqual(await d.enterCode(code, w.now), { is: "ok" });
}
async function start() {
  const w = site();
  const d = await device(w);
  await signIn(w, d);
  return { w, d };
}
/** `d` with nothing stored, signed in at a new site: sooner than another. */
async function again(d) {
  d.w = site();
  d.net = (_asked, send) => send();
  d.db().stored = new Map();
  await signIn(d.w, d);
  return d.w;
}
/** Makes a recovery key and says that it is saved. */
async function renew(d) {
  const { code, save } = await d.newRecoveryKey();
  return { code, now: await save() };
}
const onServer = async (w, email = ADA) =>
  (await w.rows("account")).find((a) => a.email === email);
const opens = async (w, code) => {
  const { key_set, recovery } = await onServer(w);
  return K.openRecovery(
    code,
    K.idFromHex(key_set),
    new Uint8Array(Buffer.from(recovery, "hex")),
  ).then(
    () => true,
    () => false,
  );
};
/** Puts the account's keys on the server back to what they were. */
const restore = (w, row) =>
  w.db
    .prepare(
      "UPDATE account SET key_set = ?1, recovery = ?2, recovery_number = ?3, proof_hash = ?4",
    )
    .bind(row.key_set, row.recovery, row.recovery_number, row.proof_hash)
    .run();
const session = async (d) => (await d.readStore()).session;
const sets = async (d) => [...(await d.readStore()).keys.keys()];

test("first keys, and a new recovery key", async () => {
  const { w, d } = await start();
  const first = await d.newRecoveryKey();
  assert.equal((await d.readStore()).keys.size, 0, "nothing before it's saved");
  assert.equal((await onServer(w)).recovery, null);
  assert.deepEqual(await first.save(), ready);
  assert.deepEqual(await first.save(), ready, "pressed twice");
  assert.ok(await opens(w, first.code));
  const second = await renew(d);
  assert.deepEqual(second.now, ready);
  assert.ok(await opens(w, second.code));
  assert.ok(!(await opens(w, first.code)));
  assert.deepEqual(await d.checkKeys(), ready);
});

test("only the first keys, or only another recovery key: never the other", async () => {
  const { d } = await start();
  assert.deepEqual(await d.newRecoveryKey("new"), { is: "changed" });
  await (await d.newRecoveryKey("first")).save();
  assert.deepEqual(await d.newRecoveryKey("first"), { is: "changed" });
  assert.equal((await d.newRecoveryKey("new")).number, 2);
});

test("wherever the page is closed, no code that nobody saved counts", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { d } = await start();
  let ran = 0;
  for (let at = 0, done = false; !done; at++) {
    const w = await again(d);
    const pressed = [];
    let valid = null;
    let left = at;
    let close;
    const closing = new Promise((resolve) => (close = resolve));
    const closed = () => left-- <= 0 && (close(), true);
    d.db().closed = closed;
    d.net = async (_asked, send) => {
      if (closed()) return new Promise(() => {});
      const answer = await send();
      return closed() ? new Promise(() => {}) : answer;
    };
    const writer = async () => {
      for (let i = 0; i < 2; i++) {
        const { code, save } = await d.newRecoveryKey();
        pressed.push(code);
        assert.deepEqual(await save(), ready);
        valid = code;
      }
      done = true;
    };
    await Promise.race([writer(), closing]);
    // Opened again.
    d.db().closed = () => false;
    d.net = (_asked, send) => send();
    const now = await d.checkKeys();
    assert.equal(now.notice, null);
    if (now.keys === "first") {
      assert.equal(valid, null);
      continue;
    }
    assert.deepEqual(now, ready);
    const good = [];
    for (const code of pressed) if (await opens(w, code)) good.push(code);
    assert.equal(good.length, 1, `closed at ${at}`);
    if (valid) assert.ok(good[0] === valid || good[0] === pressed.at(-1));
    ran++;
  }
  assert.ok(ran > 20, `${ran}`);
});

test("no answer: the same bytes are sent until there is one", async () => {
  for (const net of [
    lost,
    unanswered,
    async () => new Response("{}"),
    async () => new Response("<h1>Welcome</h1>"),
  ]) {
    const { w, d } = await start();
    d.net = once("PUT /keys", net);
    const { code, now } = await renew(d);
    assert.deepEqual(now, waiting);
    assert.deepEqual(await d.checkKeys(), ready);
    assert.ok(await opens(w, code));
  }
  // Nor while another waits is a new one made.
  const { d } = await start();
  d.net = (asked, send) => (asked.startsWith("PUT") ? lost() : send());
  await renew(d);
  assert.deepEqual(await d.newRecoveryKey(), { is: "changed" });
});

test("signed out in between: a saved code is never called void and sent later", async () => {
  const { w, d } = await start();
  const first = await renew(d);
  const other = await device(w);
  await signIn(w, other);
  const { code, save } = await d.newRecoveryKey();
  const { devices } = await other.listDevices();
  await other.signOutDevice(devices.find((x) => !x.this).id);
  assert.deepEqual(await save(), waiting);
  assert.ok(await opens(w, first.code), "the one before still counts");
  await signIn(w, d);
  assert.deepEqual(await d.checkKeys(), ready);
  assert.ok(await opens(w, code));
});

test("two devices at once: the second is told that its code isn't valid", async () => {
  const { w, d } = await start();
  const other = await device(w);
  await signIn(w, other);
  const mine = await d.newRecoveryKey();
  const theirs = await other.newRecoveryKey();
  assert.deepEqual(await mine.save(), ready);
  assert.deepEqual(await theirs.save(), { ...needed, notice: "refused" });
  assert.deepEqual(await sets(other), [], "nothing was locked with it");
  assert.deepEqual(await other.openWithRecoveryKey(theirs.code), {
    is: "cannot-open",
  });
  assert.equal((await other.openWithRecoveryKey(mine.code)).keys, "ready");
  await other.toldNotice("refused");
  assert.deepEqual(await other.checkKeys(), ready);

  // And with a new recovery key. It is remembered until the writer knows.
  const [a, b] = [await d.newRecoveryKey(), await other.newRecoveryKey()];
  assert.deepEqual(await a.save(), ready);
  assert.deepEqual(await b.save(), { ...ready, notice: "refused" });
  assert.ok(await opens(w, a.code));
  // Also by the next sign-in to this account.
  const { devices } = await d.listDevices();
  await d.signOutDevice(devices.find((x) => !x.this).id);
  assert.deepEqual(await other.checkKeys(), { is: "signed-out" });
  await signIn(w, other);
  assert.equal((await other.checkKeys()).notice, "refused");
  assert.deepEqual((await renew(other)).now, ready);

  // Between its look at the server and its sending.
  const late = await other.newRecoveryKey();
  let first;
  other.net = once("PUT /keys", async (_asked, send) => {
    first = await renew(d);
    return send();
  });
  assert.deepEqual(await late.save(), { ...ready, notice: "refused" });
  assert.deepEqual(first.now, ready);
  assert.ok(await opens(w, first.code));
});

test("two tabs at once: the second code isn't valid", async () => {
  const { w, d } = await start();
  const tabs = [await d.newRecoveryKey(), await d.newRecoveryKey()];
  assert.deepEqual(await tabs[0].save(), ready);
  assert.deepEqual(await tabs[1].save(), { is: "changed" });
  assert.ok(await opens(w, tabs[0].code));
});

test("saved once more after another code took its place: it isn't valid", async () => {
  for (const before of [0, 1]) {
    const { w, d } = await start();
    if (before) await renew(d);
    const { code, save } = await d.newRecoveryKey();
    d.net = once("PUT /keys", unanswered);
    assert.deepEqual(await save(), waiting);
    // The other tab finds out that the server has it, and makes another. While
    // that one waits, the first isn't called valid: it may be over already.
    await d.checkKeys();
    d.net = once("PUT /keys", lost);
    const next = await renew(d);
    assert.deepEqual(next.now, waiting);
    d.net = once("PUT /keys", lost);
    assert.deepEqual(await save(), waiting);
    assert.ok(await opens(w, code));
    assert.deepEqual(await d.checkKeys(), ready);
    assert.deepEqual(await save(), refused);
    assert.ok(!(await opens(w, code)));
    assert.ok(await opens(w, next.code));
    assert.deepEqual(await d.checkKeys(), ready, "about the newer one");
  }
});

test("a code that counted before isn't called ready while that isn't known", async () => {
  for (const how of ["pressed again", "first press", "another device"]) {
    const { w, d } = await start();
    const other = await device(w);
    await signIn(w, other);
    if (how !== "pressed again")
      await other.openWithRecoveryKey((await renew(d)).code);
    const { code, save } = await d.newRecoveryKey();
    let next;
    const tab = async () => {
      await d.checkKeys();
      d.net = once("PUT /keys", unanswered);
      next = await renew(how === "another device" ? other : d);
    };
    if (how === "first press")
      d.net = once("GET ", async () => {
        await tab();
        return lost();
      });
    else {
      d.net = once("PUT /keys", unanswered);
      assert.deepEqual(await save(), waiting);
      await tab();
      d.net = lost;
    }
    assert.deepEqual(await save(), waiting, how);
    assert.ok(!(await opens(w, code)));
    assert.ok(await opens(w, next.code));
    d.net = (_asked, send) => send();
    assert.deepEqual(await save(), refused);
  }
});

test("only the notice that was shown is over, and a new code ends it once it counts", async () => {
  const { w, d } = await start();
  const other = await device(w);
  await signIn(w, other);
  await other.openWithRecoveryKey((await renew(d)).code);
  await renew(other);
  assert.equal((await d.checkKeys()).notice, "replaced");
  const { save } = await d.newRecoveryKey();
  d.net = lost;
  assert.deepEqual(await save(), waiting);
  const held = await session(d);
  assert.equal(
    held.notice,
    null,
    "the screen tells it before it shows a new one",
  );
  d.net = (_asked, send) => send();
  await renew(other);
  assert.equal((await d.checkKeys()).notice, "refused");
  await d.toldNotice("replaced");
  assert.equal((await d.checkKeys()).notice, "refused");
  assert.deepEqual((await renew(d)).now, ready);
  assert.deepEqual(await d.checkKeys(), ready);
  await renew(other);
  assert.equal((await d.checkKeys()).notice, "replaced");
  await renew(d);
  assert.deepEqual(await d.checkKeys(), ready);
});

test("a save answers for its own code, whatever another tab was told", async () => {
  for (const how of ["first keys", "told", "another made", "saved again"]) {
    const { w, d } = await start();
    const other = await device(w);
    await signIn(w, other);
    if (how !== "first keys")
      await other.openWithRecoveryKey((await renew(d)).code);
    const { code, save } = await other.newRecoveryKey();
    assert.deepEqual((await renew(d)).now, ready);
    let next;
    const tab = async () => {
      assert.equal((await other.checkKeys()).notice, "refused");
      if (how === "another made") next = await renew(other);
      else await other.toldNotice("refused");
    };
    if (how === "saved again") {
      assert.deepEqual(await save(), refused);
      await tab();
    } else
      other.net = once("GET ", async (_asked, send) => {
        await tab();
        return send();
      });
    const keys = how === "first keys" ? "needed" : "ready";
    assert.deepEqual(await save(), { ...refused, keys }, how);
    assert.ok(!(await opens(w, code)));
    if (next) assert.ok(await opens(w, next.code));
    assert.equal((await other.checkKeys()).notice, null, "nothing new to tell");
  }
});

test("saved again after signing in again: it isn't called void", async () => {
  for (const before of [0, 1]) {
    const { w, d } = await start();
    if (before) await renew(d);
    const other = await device(w);
    await signIn(w, other);
    const { code, save } = await d.newRecoveryKey();
    const out = async () => {
      const { devices } = await other.listDevices();
      await other.signOutDevice(devices.find((x) => !x.this).id);
    };
    await out();
    assert.deepEqual(await save(), waiting);
    assert.deepEqual(await save(), waiting);
    await signIn(w, d);
    assert.deepEqual(await save(), ready);
    assert.ok(await opens(w, code));
  }
  // By the writer, after the server took it and the answer was lost.
  const { w, d } = await start();
  const { code, save } = await d.newRecoveryKey();
  d.net = once("PUT /keys", unanswered);
  assert.deepEqual(await save(), waiting);
  await d.signOut();
  assert.deepEqual(await save(), waiting);
  await signIn(w, d);
  assert.deepEqual(await save(), waiting);
  assert.deepEqual(await d.openWithRecoveryKey(code), ready);
  assert.deepEqual(await save(), ready);
});

test("saved where it can't be stored, and once more where it can", async () => {
  const { w, d } = await start();
  const { code, save } = await d.newRecoveryKey();
  d.db().refused = true;
  assert.deepEqual(await save(), { is: "not-kept" });
  d.db().refused = false;
  assert.deepEqual(await save(), ready);
  assert.ok(await opens(w, code));
  // The server is put back to before it, and doesn't get it back yet.
  const row = await onServer(w);
  await restore(w, {
    ...row,
    key_set: null,
    recovery: null,
    recovery_number: null,
    proof_hash: null,
  });
  d.net = once("PUT /keys", lost);
  assert.deepEqual(await save(), waiting);
  assert.deepEqual(await save(), ready);
});

test("a new recovery key made on another device is told, until the writer knows", async () => {
  const { w, d } = await start();
  const other = await device(w);
  await signIn(w, other);
  await other.openWithRecoveryKey((await renew(d)).code);
  const { code } = await renew(other);
  const replaced = { ...ready, notice: "replaced" };
  assert.deepEqual(await d.checkKeys(), replaced);
  assert.deepEqual(await d.checkKeys(), replaced);
  await d.toldNotice("replaced");
  assert.deepEqual(await d.checkKeys(), ready);
  assert.deepEqual(await other.checkKeys(), ready, "its own");
  // Not to who brings it here.
  await renew(other);
  const { code: newest } = await renew(other);
  assert.deepEqual(await d.openWithRecoveryKey(newest), ready);
  assert.ok(!(await opens(w, code)));
});

test("a code that waits isn't sent over the one just typed without a word", async () => {
  const { w, d } = await start();
  const { code } = await renew(d);
  d.net = (asked, send) => (asked.startsWith("PUT") ? lost() : send());
  const next = await renew(d);
  assert.deepEqual(await d.openWithRecoveryKey(code), waiting);
  d.net = (_asked, send) => send();
  // It was made here, not on another device.
  assert.deepEqual(await d.openWithRecoveryKey(code), { ...ready, own: 2 });
  assert.ok(await opens(w, next.code));
});

test("an older code typed after the server was put back: who made the newer one isn't known", async () => {
  const { w, d } = await start();
  const { code } = await renew(d);
  const row = await onServer(w);
  const next = await renew(d);
  await restore(w, row);
  assert.deepEqual(await d.openWithRecoveryKey(code), {
    ...ready,
    newer: true,
  });
  assert.ok(await opens(w, next.code));
});

test("another device makes one just after an older code was typed", async () => {
  for (const waits of [false, true]) {
    const { w, d } = await start();
    const other = await device(w);
    await signIn(w, other);
    const { code } = await renew(d);
    await other.openWithRecoveryKey(code);
    if (waits) {
      d.net = (asked, send) => (asked.startsWith("PUT") ? lost() : send());
      await renew(d);
    }
    let gets = 0;
    d.net = async (asked, send) => {
      if (asked.startsWith("GET") && ++gets === 2) await renew(other);
      return send();
    };
    const notice = waits ? "refused" : "replaced";
    assert.deepEqual(await d.openWithRecoveryKey(code), { ...ready, notice });
  }
});

test("opening with the recovery key", async () => {
  const { w, d } = await start();
  assert.equal((await d.openWithRecoveryKey("x")).is, "code-short");
  const { code } = await renew(d);
  const other = await device(w);
  await signIn(w, other);
  assert.deepEqual(await other.checkKeys(), needed);
  assert.deepEqual(await other.newRecoveryKey(), { is: "changed" });
  other.asked.length = 0;
  const wrong = (code[0] === "0" ? "1" : "0") + code.slice(1);
  assert.equal((await other.openWithRecoveryKey(wrong)).is, "code-mistyped");
  assert.deepEqual(other.asked, []);
  assert.deepEqual(await other.openWithRecoveryKey(code.toLowerCase()), ready);
  const [set] = await sets(d);
  const key = async (one) => (await one.readStore()).keys.get(set).key;
  assert.deepEqual(await key(other), await key(d));
});

test("after a restore the server gets back what is newest here", async () => {
  const { w, d } = await start();
  const none = await onServer(w);
  await renew(d);
  const first = await onServer(w);
  const { code } = await renew(d);
  for (const row of [none, first]) {
    await restore(w, row);
    assert.deepEqual(await d.checkKeys(), ready);
    assert.ok(await opens(w, code));
  }
  // Another device was first with others: the old key stays, and isn't used.
  const [old] = await sets(d);
  await restore(w, none);
  const other = await device(w);
  await signIn(w, other);
  const theirs = await renew(other);
  assert.deepEqual(await d.checkKeys(), needed);
  assert.deepEqual(await sets(d), [old]);
  assert.deepEqual(await d.openWithRecoveryKey(theirs.code), ready);
  assert.equal((await sets(d)).length, 2);
  // Lost once more: it puts back those in use, not the first it finds.
  const inUse = await onServer(w);
  await restore(w, none);
  assert.deepEqual(await d.checkKeys(), ready);
  assert.equal((await onServer(w)).key_set, inUse.key_set);
});

test("what wasn't made with the key is never kept", async () => {
  const { w, d } = await start();
  await renew(d);
  const row = await onServer(w);
  const before = await d.readStore();
  const byte = row.recovery.endsWith("0") ? "1" : "0";
  const bad = `01000000ff${row.recovery.slice(10, -1)}${byte}`;
  await restore(w, { ...row, recovery: bad, recovery_number: 255 });
  assert.equal((await d.checkKeys()).keys, "unsure");
  assert.deepEqual(await d.readStore(), before);
  // Nor sent where the server knows another proof.
  await restore(w, row);
  await renew(d);
  await restore(w, { ...row, proof_hash: "0".repeat(64) });
  assert.equal((await d.checkKeys()).keys, "unsure");
  await restore(w, row);
  assert.deepEqual(await d.checkKeys(), ready);
  const after = await d.readStore();
  const newer = `02${row.recovery.slice(2)}`;
  await restore(w, { ...row, recovery: newer });
  assert.deepEqual(await d.checkKeys(), { is: "newer" });
  assert.deepEqual(await d.readStore(), after);
});

test("nothing of one account goes to another that signs in meanwhile", async () => {
  const B = "b@example.com";
  // Before each transaction of `save` in turn, another tab signs in as B.
  const { w: first, d } = await start();
  const other = await device(first);
  let done = false;
  for (let at = 0; !done; at++) {
    const w = await again(d);
    Object.assign(other, { w });
    other.db()?.stored.clear();
    await signIn(w, other, B);
    const theirs = { format: 1, ...(await session(other)) };
    const { save } = await d.newRecoveryKey();
    done = true;
    d.db().before.push(...Array(at).fill(null), () => {
      done = false;
      d.db().stored = new Map([...d.db().stored, ["session", theirs]]);
    });
    const now = await save();
    // Until then nothing is stored.
    const instead = at < 2 ? { is: "changed" } : waiting;
    assert.deepEqual(now, done ? ready : instead, `before ${at}`);
    assert.equal((await onServer(w, B)).recovery, null, `before ${at}`);
  }
});

test("the typed key works: that this device's own was refused is over", async () => {
  const { w, d } = await start();
  const mine = await d.newRecoveryKey();
  d.net = lost;
  assert.deepEqual(await mine.save(), waiting);
  const other = await device(w);
  await signIn(w, other);
  const { code } = await renew(other);
  d.net = (_asked, send) => send();
  assert.deepEqual(await d.checkKeys(), { ...needed, notice: "refused" });
  assert.deepEqual(await d.openWithRecoveryKey(code), ready);
  assert.equal((await session(d)).notice, null);
  assert.deepEqual(await d.checkKeys(), ready);
});

test("signed out while the typed key is checked: this device isn't called added", async () => {
  const { w, d: first } = await start();
  const { code } = await renew(first);
  const signedOut = async (sign) => {
    const d = await device(w);
    await signIn(w, d);
    let asked = 0;
    d.net = async (_asked, send) => {
      if (++asked === 2) await sign(d);
      return send();
    };
    return d.openWithRecoveryKey(code);
  };
  // In another tab, and the keys with it; or by the server, and they stay.
  assert.equal((await signedOut((d) => d.forgetAll())).is, "changed");
  const byServer = await signedOut(() =>
    w.db.prepare("DELETE FROM session").run(),
  );
  assert.equal(byServer.is, "signed-out");
});

test("of what was pasted, only the one whole key", async () => {
  const { d } = await start();
  const [a, b] = [
    (await d.newRecoveryKey()).code,
    (await d.newRecoveryKey()).code,
  ];
  const slip = a.slice(0, -1) + (a.endsWith("7") ? "8" : "7");
  assert.equal(await d.onlyKeyOf([slip, a, a]), a);
  assert.equal(await d.onlyKeyOf([a, b]), null);
  assert.equal(await d.onlyKeyOf([slip]), null);
  assert.equal(await d.onlyKeyOf([]), null);
});

test("another tab stores a new recovery key just after the answer was read, and is closed: it is sent a minute later", async (t) => {
  const { w, d } = await start();
  await renew(d);
  // What that tab stores: its key never arrived.
  const before = d.db().stored;
  d.net = once("PUT", lost);
  const { code, now } = await renew(d);
  assert.deepEqual(now, waiting);
  const after = d.db().stored;
  d.db().stored = before;

  globalThis.window = new EventTarget();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  /** Comes once it is planned to ask again, a minute later. */
  const planned = new Promise((done) => {
    const { setTimeout } = globalThis;
    globalThis.setTimeout = (run, ms, ...more) => {
      if (ms === 60_000) {
        globalThis.setTimeout = setTimeout;
        done();
      }
      return setTimeout(run, ms, ...more);
    };
  });
  const told = [];
  const { watchKeys } = await d.watch();
  let stop;
  const second = new Promise((done) => {
    stop = watchKeys((found) => {
      told.push(found);
      if (told.length === 1) d.db().before.push(() => (d.db().stored = after));
      else done();
    });
  });
  t.after(() => {
    stop();
    delete globalThis.window;
  });
  await planned;
  assert.deepEqual(told, [ready]);
  assert.equal((await d.whoIsHere()).who.waiting, "new");
  assert.equal(await opens(w, code), false);
  t.mock.timers.tick(60_000);
  await second;
  assert.deepEqual(told, [ready, ready]);
  assert.equal((await d.whoIsHere()).who.waiting, null);
  assert.equal(await opens(w, code), true);
});
