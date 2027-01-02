// /api/account on Cloudflare (cloudflare/account/), for a writer who is signed
// in: devices, what is kept for the keys, adding a device, and deleting the
// account. The keys and the messages are made by the app's own code (src/keys/).
import assert from "node:assert/strict";
import test from "node:test";
import { sha256 } from "../cloudflare/account/hashes.js";
import { forgetOver } from "../cloudflare/account/index.js";
import { cleanUp } from "../cloudflare/sync/clean-up.js";
import { ADA, DAY, error, MINUTE, site } from "./account-site.js";
import { loadTs } from "./load-ts.js";

const keys = await loadTs("keys/index.ts");
const EVE = "eve@example.com";
const hex = (bytes) => Buffer.from(bytes).toString("hex");
const bytes = (text) => new Uint8Array(Buffer.from(text, "hex"));

/** A site where Ada has an account and one device, `mac`, that has made her
 *  keys but not sent them. */
async function start() {
  const w = site();
  /** Her request from a device, or anybody's. */
  w.by = (device, method, path, body, more) =>
    w.ask(method, path, body, { token: device.token, ...more });
  w.add = async (name, email = ADA) => {
    const [status, device] = await w.enter(await w.askCode(email), email, name);
    assert.equal(status, 201);
    return device;
  };
  w.mac = await w.join(ADA);
  w.key = await keys.makeAccountKey();
  w.recovery = await keys.makeRecovery(w.key, null);
  w.body = {
    set: hex(w.key.set),
    recovery: hex(w.recovery.locked),
    proof: hex(w.key.proofForServer()),
  };
  return w;
}
/** The same, with the keys on the server. */
async function started() {
  const w = await start();
  assert.equal((await w.by(w.mac, "PUT", "/keys", w.body))[0], 201);
  return w;
}

test("devices: a list for each account of its own, with names that can be changed", async () => {
  const w = await start();
  w.now += DAY;
  const phone = await w.add("iPhone, Safari");
  const eve = await w.join(EVE);
  const list = async (device) => (await w.by(device, "GET", "/devices"))[1];
  const [mac, other] = (await list(w.mac)).devices;
  assert.deepEqual(mac, {
    id: w.mac.device,
    name: "Mac, Safari",
    added: w.now - DAY,
    seenDay: Math.floor(w.now / DAY),
    this: true,
  });
  assert.deepEqual(
    [other.id, other.name, other.this],
    [phone.device, "iPhone, Safari", false],
  );
  assert.equal((await list(eve)).devices.length, 1);

  const rename = (by, id, name) =>
    w.by(by, "PATCH", `/devices/${id}`, { name });
  assert.equal((await rename(w.mac, phone.device, " Ada’s phone "))[0], 204);
  assert.equal((await list(phone)).devices[1].name, "Ada’s phone");
  assert.equal((await rename(w.mac, phone.device, "a\u202eb"))[0], 400);
  for (const id of [eve.device, "x", "this", "0".repeat(32)])
    assert.deepEqual(await rename(w.mac, id, "Mine"), [
      404,
      error("not-found"),
    ]);
  assert.equal((await list(eve)).devices[0].name, "Mac, Safari");
  // One without contact for too long isn't in it any more.
  w.now += 100 * DAY;
  await list(w.mac);
  w.now += 100 * DAY;
  assert.equal((await list(w.mac)).devices.length, 1);
});

test("a device can be signed out from another, at once, and never one of another account", async () => {
  const w = await start();
  const phone = await w.add("iPhone, Safari");
  const eve = await w.join(EVE);
  const out = (by, id) => w.by(by, "DELETE", `/devices/${id}`);
  assert.equal((await out(w.mac, eve.device))[0], 204);
  assert.equal((await w.by(eve, "GET", ""))[0], 200);
  assert.equal((await out(w.mac, phone.device))[0], 204);
  assert.deepEqual(await w.by(phone, "GET", ""), [401, error("signed-out")]);
  assert.equal((await out(w.mac, phone.device))[0], 204);
  assert.equal((await out(w.mac, "x"))[0], 404);
  assert.equal((await out(phone, w.mac.device))[0], 401);
});

test("keys: the first device sets them, any device reads them, and a newer recovery key replaces the last", async () => {
  const w = await started();
  const phone = await w.add("iPhone, Safari");
  const kept = { set: w.body.set, recovery: w.body.recovery };
  const read = async () => (await w.by(phone, "GET", ""))[1].keys;
  assert.deepEqual(await read(), kept);
  // After a lost answer.
  assert.deepEqual(await w.by(w.mac, "PUT", "/keys", w.body), [200, kept]);
  const second = await keys.makeRecovery(w.key, w.recovery.locked);
  const next = { ...w.body, recovery: hex(second.locked) };
  assert.equal((await w.by(phone, "PUT", "/keys", next))[0], 200);
  const now = await read();
  assert.equal(now.recovery, next.recovery);
  const opened = await keys.openRecovery(
    second.code,
    bytes(now.set),
    bytes(now.recovery),
  );
  assert.equal(opened.number, 2);

  // An older one, and another of the same number: with what is there.
  assert.deepEqual(await w.by(w.mac, "PUT", "/keys", w.body), [
    409,
    { error: "older", keys: now },
  ]);
  const twin = await keys.makeRecovery(w.key, w.recovery.locked);
  const twins = { ...w.body, recovery: hex(twin.locked) };
  assert.deepEqual(await w.by(w.mac, "PUT", "/keys", twins), [
    409,
    { error: "different", keys: now },
  ]);
  assert.deepEqual(await read(), now);
});

test("keys: being signed in isn't enough to change them, whatever the number", async () => {
  const w = await started();
  const before = await w.rows("account");
  const thief = await w.add("Thief");
  const highest = `01ffffffff${"0".repeat(184)}`;
  for (const [more, status, word] of [
    [{ recovery: highest, proof: "0".repeat(64) }, 403, "proof"],
    // What the database has isn't the proof.
    [{ recovery: highest, proof: before[0].proof_hash }, 403, "proof"],
    [{ proof: "0".repeat(64) }, 403, "proof"],
    [{ set: "0".repeat(32), recovery: highest }, 409, "other-set"],
  ]) {
    const [got, body] = await w.by(thief, "PUT", "/keys", {
      ...w.body,
      ...more,
    });
    assert.deepEqual([got, body.error], [status, word]);
  }
  assert.deepEqual(await w.rows("account"), before);
  assert.equal(before[0].proof_hash, await sha256(w.body.proof));
  assert.ok(!JSON.stringify(before).includes(w.body.proof));
  assert.ok(!w.answers.join().includes(w.body.proof));
});

test("keys: two devices at once can't both be the first, and only whole ones are taken", async () => {
  const w = await start();
  const phone = await w.add("iPhone, Safari");
  for (const bad of [
    { set: w.body.set.toUpperCase() },
    { set: "00" },
    { recovery: w.body.recovery.slice(2) },
    { recovery: `02${w.body.recovery.slice(2)}` },
    { recovery: `0100000000${w.body.recovery.slice(10)}` },
    { proof: undefined },
    { proof: "0".repeat(62) },
  ])
    assert.deepEqual(await w.by(w.mac, "PUT", "/keys", { ...w.body, ...bad }), [
      400,
      error("bad-request"),
    ]);
  const other = await keys.makeAccountKey();
  const theirs = {
    set: hex(other.set),
    recovery: hex((await keys.makeRecovery(other, null)).locked),
    proof: hex(other.proofForServer()),
  };
  const both = await Promise.all([
    w.by(w.mac, "PUT", "/keys", w.body),
    w.by(phone, "PUT", "/keys", theirs),
  ]);
  assert.deepEqual(both.map(([status]) => status).sort(), [201, 409]);
  const [first, second] = both[0][0] === 201 ? both : [both[1], both[0]];
  assert.deepEqual(second[1], { error: "other-set", keys: first[1] });
});

/** The database, where `run` comes first once `sql` is about to go out: for
 *  what happens in the middle of a request. */
function before(w, sql, run) {
  const { db } = w;
  let done = false;
  w.env.ACCOUNTS = {
    ...db,
    async batch(statements) {
      if (!done && statements.some((s) => s.sql.includes(sql))) {
        done = true;
        await run();
      }
      return db.batch(statements);
    },
  };
}

test("a device signed out in the middle of its request changes nothing any more", async () => {
  const w = await start();
  const phone = await w.add("iPhone, Safari");
  const out = () =>
    w.db.prepare("DELETE FROM session WHERE id = ?1").bind(phone.device).run();
  before(w, "SET key_set", out);
  assert.deepEqual(await w.by(phone, "PUT", "/keys", w.body), [
    401,
    error("signed-out"),
  ]);
  assert.equal((await w.rows("account"))[0].key_set, null);

  const tablet = await w.add("iPad, Safari");
  before(w, "INTO pairing", () =>
    w.db.prepare("DELETE FROM session WHERE id = ?1").bind(tablet.device).run(),
  );
  const message = `0201${"0".repeat(164)}`;
  assert.equal((await w.by(tablet, "POST", "/pairing", { message }))[0], 401);
  assert.deepEqual(await w.rows("pairing"), []);
});

// ---- Adding a device ----

/** Ada's Mac has her keys; the phone is signed in and doesn't. */
async function pair(more = {}) {
  const w = await started();
  w.phone = await w.add("iPhone, Safari");
  w.fresh = await keys.startNewDevice({
    account: bytes(w.phone.account),
    name: "iPhone, Safari",
    now: w.now,
  });
  w.old = await keys.startOldDevice({
    account: bytes(w.mac.account),
    key: w.key,
    recovery: w.recovery.locked,
    now: w.now,
  });
  w.proof = w.body.proof;
  w.begin = (by = w.phone, message = hex(w.fresh.send)) =>
    w.by(by, "POST", "/pairing", { message });
  w.put = (by, number, message, id = w.id) =>
    w.by(by, "PUT", `/pairing/${id}/${number}`, {
      message: typeof message === "string" ? message : hex(message),
      ...(number === 2 && { proof: w.proof }),
    });
  w.read = async (by, id = w.id) => w.by(by, "GET", `/pairing/${id}`);
  w.last = async (by) => bytes((await w.read(by))[1].messages.at(-1));
  if (more.begun) w.id = (await w.begin())[1].pairing;
  return w;
}
const gone = [404, error("not-found")];
/** Made-up messages of the right length. */
const M = {
  1: `0201${"11".repeat(82)}`,
  2: (set) => `0202${set}${"22".repeat(65)}`,
  3: `0203${"33".repeat(32)}`,
  4: `0204${"44".repeat(64)}`,
};

test("adding a device: the app's own code gets the account key across, and every message may come twice", async () => {
  const w = await pair();
  assert.deepEqual(await w.by(w.mac, "GET", "/pairing"), [
    200,
    { pairing: null },
  ]);
  const [status, { pairing }] = await w.begin();
  assert.equal(status, 201);
  w.id = pairing;
  assert.deepEqual(await w.begin(), [201, { pairing }]);
  // The new device isn't offered its own.
  assert.equal((await w.by(w.phone, "GET", "/pairing"))[1].pairing, null);
  const [, waiting] = await w.by(w.mac, "GET", "/pairing");
  assert.equal(waiting.pairing, pairing);

  const twice = async (by, number, message) => {
    assert.deepEqual(await w.put(by, number, message), [204, null]);
    assert.deepEqual(await w.put(by, number, message), [204, null]);
  };
  const ready = await w.old.receive(bytes(waiting.message), w.now);
  assert.deepEqual(ready, { is: "ready", name: "iPhone, Safari" });
  const answer = await w.old.type(w.fresh.digits, w.now);
  await twice(w.mac, 2, answer.send);
  const proof = await w.fresh.receive(await w.last(w.phone), w.now);
  await twice(w.phone, 3, proof.send);
  const handed = await w.old.receive(await w.last(w.mac), w.now);
  assert.equal(handed.is, "handed-over");
  await twice(w.mac, 4, handed.send);
  assert.equal((await w.read(w.phone))[1].messages.length, 4);
  const added = await w.fresh.receive(await w.last(w.phone), w.now);
  assert.equal(added.is, "added");
  assert.deepEqual(added.account.bytesToKeep(), w.key.bytesToKeep());
  // The phone can write now.
  const next = await keys.makeRecovery(added.account, w.recovery.locked);
  const body = {
    set: hex(added.account.set),
    recovery: hex(next.locked),
    proof: hex(added.account.proofForServer()),
  };
  assert.equal((await w.by(w.phone, "PUT", "/keys", body))[0], 200);

  assert.equal((await w.by(w.phone, "DELETE", `/pairing/${pairing}`))[0], 204);
  assert.equal((await w.by(w.phone, "DELETE", `/pairing/${pairing}`))[0], 204);
  assert.deepEqual(await w.read(w.mac), gone);
  assert.ok(!w.answers.join().includes(hex(w.key.bytesToKeep())));
});

test("adding a device: other bytes for a message, or one before its turn, are refused", async () => {
  const w = await pair({ begun: true });
  const two = M[2](w.body.set);
  const early = [409, error("out-of-order")];
  assert.deepEqual(await w.put(w.phone, 3, M[3]), early);
  assert.equal((await w.put(w.mac, 2, two))[0], 204);
  assert.deepEqual(await w.put(w.mac, 4, M[4]), early);
  assert.equal((await w.put(w.phone, 3, M[3]))[0], 204);
  assert.equal((await w.put(w.mac, 4, M[4]))[0], 204);
  const kept = (await w.read(w.mac))[1].messages;
  assert.deepEqual(kept, [hex(w.fresh.send), two, M[3], M[4]]);
  for (const [by, number, message] of [
    [w.mac, 2, two],
    [w.phone, 3, M[3]],
    [w.mac, 4, M[4]],
  ])
    assert.deepEqual(await w.put(by, number, `${message.slice(0, -2)}99`), [
      409,
      error("changed"),
    ]);
  assert.deepEqual((await w.read(w.mac))[1].messages, kept);
});

test("adding a device: each message only from its own device, the second only with the key", async () => {
  const w = await pair({ begun: true });
  const tablet = await w.add("iPad, Safari");
  const eve = await w.join(EVE);
  const two = M[2](w.body.set);
  const no = [403, error("wrong-device")];
  assert.deepEqual(await w.put(w.phone, 2, two), no);
  assert.deepEqual(await w.put(w.mac, 2, M[2]("0".repeat(32))), [
    409,
    error("other-set"),
  ]);
  w.proof = "0".repeat(64);
  assert.deepEqual(await w.put(tablet, 2, two), [403, error("proof")]);
  w.proof = w.body.proof;
  assert.deepEqual(await w.put(eve, 2, two), gone);
  // Two devices answer at once: one gets it.
  const both = await Promise.all([w.put(w.mac, 2, two), w.put(tablet, 2, two)]);
  const isMac = both[0][0] === 204;
  assert.deepEqual(isMac ? both : both.toReversed(), [
    [204, null],
    [409, error("taken")],
  ]);
  const [first, second] = isMac ? [w.mac, tablet] : [tablet, w.mac];
  assert.equal((await w.by(second, "GET", "/pairing"))[1].pairing, null);
  assert.equal((await w.by(first, "GET", "/pairing"))[1].pairing, w.id);
  assert.deepEqual(await w.put(w.mac, 3, M[3]), no);
  assert.deepEqual(await w.put(tablet, 3, M[3]), no);
  await w.put(w.phone, 3, M[3]);
  assert.deepEqual(await w.put(w.phone, 4, M[4]), no);
  assert.deepEqual(await w.put(second, 4, M[4]), no);
  for (const other of [second, eve])
    assert.deepEqual(await w.read(other), gone);
  // Nor can another account stop it.
  await w.by(eve, "DELETE", `/pairing/${w.id}`);
  assert.equal((await w.read(w.phone))[1].messages.length, 3);
});

test("adding a device: a newer one takes the place of the last, and either device's leaving ends it", async () => {
  const w = await pair({ begun: true });
  const tablet = await w.add("iPad, Safari");
  await w.put(w.mac, 2, M[2](w.body.set));
  const first = w.id;
  w.id = (await w.begin(tablet, M[1]))[1].pairing;
  assert.notEqual(w.id, first);
  assert.deepEqual(await w.read(w.phone, first), gone);
  assert.deepEqual(await w.put(w.phone, 3, M[3], first), gone);
  // Nothing of the last is left in it.
  assert.deepEqual((await w.read(tablet))[1].messages, [M[1]]);
  assert.equal((await w.rows("pairing")).length, 1);
  assert.equal((await w.by(w.phone, "GET", "/pairing"))[1].pairing, w.id);

  await w.put(w.mac, 2, M[2](w.body.set));
  await w.by(w.mac, "DELETE", "/devices/this");
  assert.deepEqual(await w.read(tablet), gone);
  await w.begin(tablet, M[1]);
  await w.by(w.phone, "DELETE", `/devices/${tablet.device}`);
  assert.deepEqual(await w.rows("pairing"), []);
});

test("adding a device: ten minutes, then nothing of it goes on, and its row goes", async () => {
  const w = await pair({ begun: true });
  const two = M[2](w.body.set);
  w.now += 10 * MINUTE - 1;
  assert.equal((await w.read(w.phone))[0], 200);
  assert.equal((await w.put(w.mac, 2, two))[0], 204);
  await forgetOver(w.env, w.now);
  w.now += 1;
  assert.deepEqual(await w.read(w.phone), gone);
  assert.deepEqual(await w.put(w.phone, 3, M[3]), gone);
  assert.equal((await w.by(w.mac, "GET", "/pairing"))[1].pairing, null);
  // The same start after that is a new one.
  const [, { pairing }] = await w.begin();
  assert.notEqual(pairing, w.id);
  assert.equal((await w.read(w.phone, pairing))[1].messages.length, 1);
  await forgetOver(w.env, w.now + 10 * MINUTE);
  assert.deepEqual(await w.rows("pairing"), []);
});

test("adding a device: only messages of the right kind and length", async () => {
  const w = await pair({ begun: true });
  for (const bad of [
    M[1].slice(2),
    `${M[1]}${"00".repeat(200)}`,
    `0202${M[1].slice(4)}`,
    // As it was before the digits were a secret, and as it isn't yet.
    `0101${M[1].slice(4)}`,
    `0101${"11".repeat(32)}`,
    `0301${M[1].slice(4)}`,
    // Without a name.
    M[1].slice(0, -2),
    M[1].slice(0, -1),
    `${M[1].slice(0, -1)}g`,
    3,
    null,
  ])
    assert.equal((await w.begin(w.phone, bad))[0], 400, String(bad));
  await w.put(w.mac, 2, M[2](w.body.set));
  for (const bad of [M[3].slice(2), `${M[3]}00`, `${M[3]}0`])
    assert.equal((await w.put(w.phone, 3, bad))[0], 400);
  // A name of 200 bytes, and no more.
  const long = `${M[1]}${"11".repeat(199)}`;
  assert.equal((await w.begin(w.phone, `${long}11`))[0], 400);
  assert.equal((await w.begin(w.phone, long))[0], 201);
  w.id = (await w.begin(w.phone, M[1]))[1].pairing;
  for (const number of [1, 5, "x", "constructor"])
    assert.deepEqual(await w.put(w.phone, number, M[1]), gone);
});

// ---- Deleting ----

const remove = (w, device, more) =>
  w.by(device, "POST", "/delete", { account: w.mac.account }, more);
const farewells = async (w) =>
  (await w.sent()).filter((m) => /is deleted/.test(m.subject));

test("deleting: one request, then everything is gone, and the address can start again", async () => {
  const w = await pair({ begun: true });
  const eve = await w.join(EVE);
  // Only a device of that account, and only by its id.
  assert.deepEqual(await remove(w, eve), [400, error("bad-request")]);
  for (const body of [{}, { account: "x" }, { account: 5 }])
    assert.equal((await w.by(w.mac, "POST", "/delete", body))[0], 400);
  assert.equal((await w.rows("account")).length, 2);
  assert.deepEqual(await remove(w, w.mac), [204, null]);
  for (const device of [w.mac, w.phone])
    assert.equal((await w.by(device, "GET", ""))[0], 401);
  assert.deepEqual(
    (await w.rows("account")).map((row) => row.email),
    [EVE],
  );
  assert.deepEqual(await w.rows("pairing"), []);
  assert.equal((await w.rows("session")).length, 1);
  assert.equal((await w.by(eve, "GET", ""))[0], 200);
  const mails = await farewells(w);
  assert.deepEqual(
    mails.map((m) => m.to),
    [ADA],
  );
  // From now on her address is like any other.
  const count = w.mails.length;
  assert.equal((await w.askCode(ADA)).answer[0], 200);
  assert.equal(w.mails.length, count);
  assert.notEqual((await w.join(ADA)).account, w.mac.account);
});

test("deleting: whoever knows the account is told that it is deleted, for a month, and not of one that is there", async () => {
  const w = await started();
  const phone = await w.add("iPhone, Safari");
  const { account } = w.mac;
  const nobody = () => w.ask("POST", "/delete", { account });
  await w.by(w.mac, "DELETE", `/devices/${phone.device}`);
  // Signed out, and the account is there.
  for (const answer of [await remove(w, phone), await nobody()])
    assert.deepEqual(answer, [401, error("signed-out")]);
  // A note that it is gone isn't enough, as after a restore.
  await w.db
    .prepare("INSERT INTO gone (account_id, at) VALUES (?1, ?2)")
    .bind(account, w.now)
    .run();
  assert.deepEqual(await nobody(), [401, error("signed-out")]);
  await w.db.prepare("DELETE FROM gone").run();
  assert.equal((await remove(w, w.mac))[0], 204);
  // The answer was lost, or it was another device that deleted it.
  for (const answer of [
    await remove(w, w.mac),
    await remove(w, phone),
    await nobody(),
  ])
    assert.deepEqual(answer, [204, null]);
  assert.equal((await farewells(w)).length, 1);
  assert.deepEqual(
    await w.ask("POST", "/delete", { account: "0".repeat(32) }),
    [401, error("signed-out")],
  );
  w.now += 32 * DAY;
  await cleanUp(w.env, w.now);
  assert.deepEqual(await nobody(), [401, error("signed-out")]);
});

test("deleting: a device signed out right after it was checked deletes nothing", async () => {
  const w = await started();
  await w.add("iPhone, Safari");
  before(w, "INTO gone", () =>
    w.db.prepare("DELETE FROM session WHERE id = ?1").bind(w.mac.device).run(),
  );
  assert.deepEqual(await remove(w, w.mac), [401, error("signed-out")]);
  assert.equal((await w.rows("account")).length, 1);
  assert.equal((await w.rows("session")).length, 1);
  assert.deepEqual(await w.rows("gone"), []);
  assert.deepEqual(await farewells(w), []);
});

test("deleting: twice at once, also from two devices, is done once and both are told", async () => {
  for (const both of [
    ["mac", "mac"],
    ["mac", "phone"],
  ]) {
    const w = await started();
    w.phone = await w.add("iPhone, Safari");
    const answers = await Promise.all(both.map((by) => remove(w, w[by])));
    assert.deepEqual(answers, [
      [204, null],
      [204, null],
    ]);
    assert.equal((await farewells(w)).length, 1);
    assert.deepEqual(await w.rows("account"), []);
    assert.equal((await w.rows("gone")).length, 1);
  }
});

test("deleting: no other website can do it", async () => {
  const w = await started();
  const { account, token } = w.mac;
  const from = (headers, given) =>
    w.ask("POST", "/delete", { account }, { headers, ...given });
  // Even with the token, which such a page can't have.
  for (const headers of [
    { Origin: "https://example.com" },
    { Origin: "null" },
    { "Sec-Fetch-Site": "cross-site" },
    { "Sec-Fetch-Site": "same-site" },
  ])
    assert.deepEqual(await from(headers, { token }), [
      403,
      error("wrong-site"),
    ]);
  // A browser adds cookies by itself, and nothing goes by them.
  assert.deepEqual(await from({ Cookie: `token=${token}` }), [
    401,
    error("signed-out"),
  ]);
  // What a form can send.
  assert.deepEqual(await from({ "Content-Type": "text/plain" }, { token }), [
    400,
    error("bad-request"),
  ]);
  assert.equal((await w.rows("account")).length, 1);
});

test("every request of a signed-in device needs its token, and says nothing without the tables", async () => {
  const w = await started();
  const requests = [
    ["GET", "/devices"],
    ["PATCH", "/devices/x", { name: "x" }],
    ["DELETE", "/devices/this"],
    ["PUT", "/keys", w.body],
    ["GET", "/pairing"],
    ["POST", "/pairing", { message: M[1] }],
    ["GET", "/pairing/x"],
    ["PUT", "/pairing/x/2", { message: M[1] }],
    ["DELETE", "/pairing/x"],
    ["POST", "/delete", { account: w.mac.account }],
  ];
  for (const [method, path, body] of requests)
    assert.deepEqual(
      await w.ask(method, path, body, { token: "0".repeat(64) }),
      [401, error("signed-out")],
      `${method} ${path}`,
    );
  assert.equal((await w.rows("session")).length, 1);
  // Only the first of the two scripts was run.
  await w.db.prepare("DROP TABLE pairing").run();
  assert.deepEqual(await w.by(w.mac, "GET", "/pairing"), [
    503,
    error("not-available"),
  ]);
});
