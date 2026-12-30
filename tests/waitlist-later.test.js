// The waitlist's limit on emails a day, and sending later what had to wait
// (cloudflare/waitlist.js), through the Worker, on SQLite with the real
// tables.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  EMAILS_AT_MOST,
  EMAILS_WITHIN,
  sendWaiting,
} from "../cloudflare/waitlist.js";
import worker from "../cloudflare/worker.js";
import { openD1 } from "../server/d1.js";

const SITE = "https://writer.fdn.md";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = Date.parse("2026-12-01T10:00:00Z");
const tables = ["0001_waitlist", "0002_confirm", "0003_status"].map((name) =>
  readFileSync(
    new URL(`../cloudflare/migrations/${name}.sql`, import.meta.url),
    "utf8",
  ),
);

/** A site with an empty waitlist. AhaSend takes every email, but those to an
 *  address in `refused`, or all while `down`. */
function site(t) {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const db = openD1([...tables, "INSERT INTO site VALUES ('live')"]);
  const env = {
    WAITLIST: db,
    SITE: "live",
    AHASEND_ACCOUNT_ID: "account-1",
    AHASEND_API_KEY: "key",
  };
  const world = { env, db, sent: [], refused: new Set(), down: false };
  world.during = async () => {};
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const body = JSON.parse(init.body);
    const to = body.recipients[0].email;
    await world.during();
    if (world.down || world.refused.has(to))
      return Response.json({ message: "No" }, { status: 429 });
    world.sent.push({
      to,
      at: Date.now(),
      link: body.text_content.match(/https:\S+/)[0],
    });
    return Response.json({ data: [{ status: "queued" }] }, { status: 202 });
  });
  world.join = async (name, more = {}) => {
    const response = await worker.fetch(
      new Request(`${SITE}/api/waitlist`, {
        method: "POST",
        headers: { Origin: SITE, "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: name,
          lastName: "Writer",
          email: `${name}@example.com`,
          ...more,
        }),
      }),
      env,
    );
    return [response.status, await response.json()];
  };
  world.open = async (link) =>
    (await worker.fetch(new Request(link), env)).status;
  world.row = (name) =>
    db
      .prepare("SELECT * FROM waitlist WHERE email = ?1")
      .bind(`${name}@example.com`)
      .first();
  world.to = () => world.sent.map((mail) => mail.to.split("@")[0]);
  world.fill = async (count = EMAILS_AT_MOST) => {
    for (let i = 1; i <= count; i++)
      assert.deepEqual(await world.join(`early-${i}`), ADDED);
    world.sent.length = 0;
  };
  world.hour = (n = 1) => {
    t.mock.timers.tick(n * HOUR);
    return worker.scheduled({}, env);
  };
  return world;
}
const ADDED = [201, { status: "added" }];
const LATER = [201, { status: "added", email: "later" }];
const RECENTLY = [200, { status: "sent-recently" }];

test("past the day's emails a writer is still added, and the email goes out by itself once there is room", async (t) => {
  const w = site(t);
  await w.fill(EMAILS_AT_MOST - 1);
  // Room for one, and two join at the same moment.
  const both = await Promise.all([w.join("ada"), w.join("grace")]);
  assert.deepEqual(both, [ADDED, LATER]);
  assert.deepEqual(w.to(), ["ada"]);
  const waiting = await w.row("grace");
  assert.equal(waiting.sent_at, null);
  assert.equal(waiting.confirmed_at, null);
  const tokens = await w.db.prepare("SELECT * FROM waitlist_token").all();
  assert.equal(tokens.results.length, EMAILS_AT_MOST);
  // Every hour, but not before a day is over.
  for (let hour = 1; hour < 24; hour++) await w.hour();
  assert.deepEqual(w.to(), ["ada"]);
  assert.equal(Date.now(), START + EMAILS_WITHIN - HOUR);
  await w.hour();
  assert.deepEqual(w.to(), ["ada", "grace"]);
  await w.hour();
  assert.equal(w.sent.length, 2);
  assert.ok(w.sent[1].link.startsWith(`${SITE}/api/waitlist/confirm?token=`));
  assert.equal(await w.open(w.sent[1].link), 200);
  assert.ok((await w.row("grace")).confirmed_at);
});

test("those who wait get their emails in the order they joined, never more than the day allows; joining again keeps the place", async (t) => {
  const w = site(t);
  await w.fill();
  const names = Array.from({ length: EMAILS_AT_MOST + 2 }, (_, i) => `w${i}`);
  for (const name of names) assert.deepEqual(await w.join(name), LATER);
  assert.deepEqual(await w.join("w0", { firstName: "Augusta" }), LATER);
  assert.equal((await w.row("w0")).first_name, "Augusta");
  await w.hour(24);
  assert.deepEqual(w.to(), names.slice(0, EMAILS_AT_MOST));
  await w.hour(24);
  assert.deepEqual(w.to(), names);
});

test("someone who joins now doesn't take the room of those who wait", async (t) => {
  const w = site(t);
  await w.fill();
  assert.deepEqual(await w.join("ada"), LATER);
  t.mock.timers.tick(DAY);
  // All have room again: one of it is Ada's.
  for (let i = 1; i < EMAILS_AT_MOST; i++)
    assert.deepEqual(await w.join(`late-${i}`), ADDED);
  assert.deepEqual(await w.join("too-late"), LATER);
  await w.hour();
  assert.equal(w.to().at(-1), "ada");
  assert.equal(w.sent.length, EMAILS_AT_MOST);
});

test("two runs at once, and a join beside a run, send nobody two emails and never go past the limit", async (t) => {
  const w = site(t);
  await w.fill();
  for (let i = 0; i < EMAILS_AT_MOST; i++) await w.join(`w${i}`);
  t.mock.timers.tick(DAY);
  await Promise.all([
    sendWaiting(w.env),
    sendWaiting(w.env),
    w.join("w3"),
    w.join("w19"),
    w.join("new"),
  ]);
  await sendWaiting(w.env);
  assert.equal(w.sent.length, EMAILS_AT_MOST);
  assert.equal(new Set(w.to()).size, EMAILS_AT_MOST);
});

test("a run that comes while a join is sending doesn't send too", async (t) => {
  const w = site(t);
  w.during = async () => {
    w.during = async () => {};
    await worker.scheduled({}, w.env);
    assert.deepEqual(await w.join("ada"), RECENTLY);
  };
  assert.deepEqual(await w.join("ada"), ADDED);
  assert.deepEqual(w.to(), ["ada"]);
});

test("an address AhaSend refuses stays waiting, is tried again, takes no room and holds up nobody", async (t) => {
  const w = site(t);
  w.refused.add("bad@example.com");
  assert.deepEqual(await w.join("bad"), LATER);
  await w.fill(EMAILS_AT_MOST - 1);
  assert.deepEqual(await w.join("ada"), LATER);
  await w.hour();
  assert.deepEqual(w.to(), ["ada"]);
  assert.equal((await w.row("bad")).sent_at, null);
  w.refused.clear();
  await w.hour(24);
  assert.deepEqual(w.to(), ["ada", "bad"]);
});

test("while AhaSend takes nothing, everyone waits, and gets the email when it does", async (t) => {
  const w = site(t);
  w.down = true;
  assert.deepEqual(await w.join("ada"), LATER);
  await w.hour();
  w.down = false;
  await w.hour();
  assert.deepEqual(w.to(), ["ada"]);
});

test("a link sent late has its whole 7 days; an entry that never got an email goes after 7 days", async (t) => {
  const w = site(t);
  w.down = true;
  await w.join("ada", { key: "k".repeat(43) });
  await w.join("grace");
  await w.hour(6 * 24 + 23);
  w.down = false;
  w.refused.add("grace@example.com");
  await w.hour();
  assert.deepEqual(w.to(), ["ada"]);
  await w.hour();
  assert.equal(await w.row("grace"), null);
  // Joined 13 days ago, and the link is still good.
  await w.hour(6 * 24);
  const status = await worker.fetch(
    new Request(`${SITE}/api/waitlist/status`, {
      headers: { "X-Waitlist-Key": "k".repeat(43) },
    }),
    w.env,
  );
  assert.deepEqual(await status.json(), { status: "pending" });
  assert.equal(await w.open(w.sent[0].link), 200);
});

test("each email of a run has its own time, however long the ones before it took", async (t) => {
  const w = site(t);
  w.down = true;
  await w.join("ada");
  await w.join("grace");
  w.down = false;
  let now = START + HOUR;
  w.during = async () => {
    now += 20_000;
  };
  assert.equal(await sendWaiting(w.env, () => now), 2);
  const sentAt = async (name) => Date.parse((await w.row(name)).sent_at);
  assert.equal(await sentAt("ada"), START + HOUR);
  assert.equal(await sentAt("grace"), START + HOUR + 20_000);
  const { results } = await w.db
    .prepare("SELECT created_at FROM waitlist_token ORDER BY created_at")
    .all();
  assert.equal(Date.parse(results[1].created_at), START + HOUR + 20_000);
});

test("without confirming, an entry whose email went out late is deleted 7 days after it", async (t) => {
  const w = site(t);
  w.down = true;
  await w.join("ada");
  await w.hour(3 * 24);
  w.down = false;
  await w.hour();
  await w.hour(7 * 24);
  assert.ok(await w.row("ada"));
  await w.hour();
  assert.equal(await w.row("ada"), null);
});

test("asking for the email again when there is no room waits too, and the earlier link still works", async (t) => {
  const w = site(t);
  await w.join("ada");
  const [first] = w.sent;
  t.mock.timers.tick(DAY);
  await w.fill();
  assert.deepEqual(await w.join("ada"), LATER);
  assert.equal(await w.open(first.link), 200);
  // Confirmed: nothing more is sent.
  await w.hour(24);
  assert.equal(w.sent.length, 0);
});
