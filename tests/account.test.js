// /api/account on Cloudflare (cloudflare/account/): invitations and signing in
// with a code, through the Worker, on SQLite with the real tables.
import assert from "node:assert/strict";
import test from "node:test";
import {
  codeEmail,
  invitationEmail,
  signedInEmail,
} from "../cloudflare/account/emails.js";
import { account as handle, forgetOver } from "../cloudflare/account/index.js";
import { randomCode, sha256 } from "../cloudflare/account/hashes.js";
import {
  addressOf,
  deviceNameOf,
  invitationOf,
  networkOf,
} from "../cloudflare/account/input.js";
import worker from "../cloudflare/worker.js";
import {
  accountsBinding,
  loadConfig,
  waitlistBinding,
} from "../scripts/wrangler.mjs";
import { run as invite } from "../scripts/invite.mjs";
import { accountTables } from "../server/account.js";
import { openD1 } from "../server/d1.js";
import { startServer } from "../server/index.js";

const SITE = "https://writer.fdn.md";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.parse("2027-01-04T10:00:00Z");
const OPERATOR = "ab".repeat(32);

/** The code on a line of its own in an email's text. */
const codeIn = (text) =>
  text
    ?.match(/^(\d{4}) (\d{4})$/m)
    ?.slice(1)
    .join("");

/** A site with accounts, its clock (`now`) and the emails it sent. */
function site(more = {}) {
  const db = openD1([...accountTables(), "INSERT INTO site VALUES ('live')"]);
  const w = { db, now: START, mails: [], jobs: [], answers: [] };
  w.env = {
    ACCOUNTS: db,
    SITE: "live",
    ACCOUNT_SECRET: "s".repeat(32),
    OPERATOR_KEY: OPERATOR,
    MAIL: async (mail) => w.mails.push(mail),
    ...more,
  };
  w.ask = async (method, path, body, { token, headers, at } = {}) => {
    const response = await handle(
      new Request(`${SITE}/api/account${path}`, {
        method,
        headers: {
          "CF-Connecting-IP": "192.0.2.1",
          ...(body && { "Content-Type": "application/json" }),
          ...(token && { Authorization: `Bearer ${token}` }),
          ...headers,
        },
        ...(body && {
          body: typeof body === "string" ? body : JSON.stringify(body),
        }),
      }),
      w.env,
      { waitUntil: (job) => w.jobs.push(job) },
      at ?? w.now,
    );
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
    const text = await response.text();
    w.answers.push(text);
    return [response.status, text ? JSON.parse(text) : null];
  };
  /** All emails that were to go out have. */
  w.sent = async () => {
    await Promise.all(w.jobs);
    return w.mails;
  };
  w.invite = async (email) =>
    (await w.ask("POST", "/invitations", { email }, { token: OPERATOR }))[1];
  w.askCode = async (email, invitation, from) => {
    const answer = await w.ask(
      "POST",
      "/code",
      { email, invitation },
      { headers: from && { "CF-Connecting-IP": from } },
    );
    await w.sent();
    const code = codeIn(w.mails.at(-1)?.text);
    return { answer, attempt: answer[1].attempt, code };
  };
  w.enter = ({ attempt, code }, email, name = "Mac, Safari") =>
    w.ask("POST", "/sign-in", { attempt, email, code, name });
  /** Signs in with an address that has an account or not yet. */
  w.join = async (email) => {
    const { code } = await w.invite();
    const [status, body] = await w.enter(await w.askCode(email, code), email);
    assert.equal(status, 201);
    return body;
  };
  w.rows = async (table) =>
    (await db.prepare(`SELECT * FROM ${table}`).all()).results;
  return w;
}
const error = (word) => ({ error: word });
const ADA = "ada@example.com";
const wrong = (code) => String((Number(code) + 1) % 1e8).padStart(8, "0");

test("with an invitation a writer gets a code by email, an account and a signed-in device, and can sign out", async () => {
  const w = site();
  const { id, code: invitation } = await w.invite();
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.match(invitation, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  // Typed in small letters and with spaces.
  const asked = await w.askCode(
    "  Ada@Example.COM ",
    invitation.toLowerCase().replace("-", " "),
  );
  assert.equal(asked.answer[0], 200);
  assert.deepEqual(Object.keys(asked.answer[1]), ["attempt"]);
  assert.equal(w.mails.length, 1);
  assert.equal(w.mails[0].to, ADA);
  const [status, signedIn] = await w.enter(asked, ADA);
  assert.equal(status, 201);
  const { token, account, device } = signedIn;
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.match(account, /^[0-9a-f]{32}$/);
  assert.deepEqual(await w.ask("GET", "", null, { token }), [
    200,
    { account, device },
  ]);
  // A new account: no word of a device signing in.
  assert.equal((await w.sent()).length, 1);
  const [row] = await w.rows("session");
  assert.equal(row.name, "Mac, Safari");
  // Plain SHA-256: a new secret signs nobody out.
  assert.equal(row.token_hash, await sha256(token));
  w.env.ACCOUNT_SECRET = "t".repeat(32);
  assert.equal((await w.ask("GET", "", null, { token }))[0], 200);

  assert.deepEqual(await w.ask("DELETE", "/devices/this", null, { token }), [
    204,
    null,
  ]);
  assert.deepEqual(await w.ask("GET", "", null, { token }), [
    401,
    error("signed-out"),
  ]);
});

test("a second device needs no invitation, joins the same account, and an email tells of it without its name", async () => {
  const w = site();
  const first = await w.join(ADA);
  const second = await w.enter(await w.askCode(ADA), ADA, "Call this number");
  assert.equal(second[0], 201);
  assert.equal(second[1].account, first.account);
  assert.notEqual(second[1].device, first.device);
  const mail = (await w.sent()).at(-1);
  assert.equal(mail.to, ADA);
  assert.match(mail.subject, /sign in/);
  assert.doesNotMatch(JSON.stringify(mail), /Call this number/);
});

test("an address with neither account nor invitation gets the same answer and no email, and no code is right", async () => {
  const w = site();
  await w.join(ADA);
  const known = await w.askCode(ADA);
  const count = w.mails.length;
  const unknown = await w.askCode("eve@example.com");
  assert.equal(unknown.answer[0], known.answer[0]);
  assert.deepEqual(
    Object.keys(unknown.answer[1]),
    Object.keys(known.answer[1]),
  );
  assert.equal(w.mails.length, count);
  // Tries count down the same way.
  for (let left = 4; left >= 0; left--) {
    const answer = [401, { error: "wrong-code", left }];
    assert.deepEqual(
      await w.enter({ ...unknown, code: "12345678" }, "eve@example.com"),
      answer,
    );
    assert.deepEqual(
      await w.enter({ ...known, code: wrong(known.code) }, ADA),
      answer,
    );
  }
  for (const [asked, email] of [
    [unknown, "eve@example.com"],
    [known, ADA],
  ])
    assert.deepEqual(await w.enter(asked, email), [410, error("code-over")]);
});

test("the answer doesn't wait for the email, and doesn't say if it couldn't be sent", async () => {
  let started = 0;
  const w = site({
    MAIL: () => {
      started++;
      return new Promise(() => {});
    },
  });
  const { code } = await w.invite();
  const known = await w.ask("POST", "/code", { email: ADA, invitation: code });
  assert.equal(known[0], 200);
  assert.equal(started, 1);
  w.env.MAIL = async () => {
    throw new Error("no credits");
  };
  w.jobs.length = 0;
  const failed = await w.ask("POST", "/code", { email: ADA, invitation: code });
  assert.equal(failed[0], 200);
  await Promise.all(w.jobs);
});

test("a code works once, for 10 minutes, for its own attempt and address, and only 5 times wrong", async () => {
  const w = site();
  await w.join(ADA);
  await w.join("grace@example.com");
  const one = await w.askCode(ADA);
  // Another address, and another device's attempt.
  assert.equal((await w.enter(one, "grace@example.com"))[0], 401);
  const other = await w.askCode(ADA);
  assert.equal((await w.enter({ ...other, code: one.code }, ADA))[0], 401);
  assert.equal((await w.enter(one, ADA))[0], 201);
  assert.deepEqual(await w.enter(one, ADA), [410, error("code-over")]);
  // The fifth try may still be right.
  for (let i = 0; i < 3; i++)
    await w.enter({ ...other, code: wrong(other.code) }, ADA);
  assert.equal((await w.enter(other, ADA))[0], 201);

  const late = await w.askCode(ADA);
  w.now += 10 * MINUTE;
  assert.deepEqual(await w.enter(late, ADA), [410, error("code-over")]);
  const inTime = await w.askCode("grace@example.com");
  w.now += 10 * MINUTE - 1;
  assert.equal((await w.enter(inTime, "grace@example.com"))[0], 201);
});

test("tries at the same moment: one right code signs in once, and six wrong ones count as five", async () => {
  const w = site();
  await w.join(ADA);
  const one = await w.askCode(ADA);
  const both = await Promise.all([w.enter(one, ADA), w.enter(one, ADA)]);
  assert.deepEqual(both.map(([status]) => status).sort(), [201, 410]);
  assert.equal((await w.rows("session")).length, 2);
  const two = await w.askCode(ADA);
  const many = await Promise.all(
    Array.from({ length: 6 }, () =>
      w.enter({ ...two, code: wrong(two.code) }, ADA),
    ),
  );
  assert.equal(many.filter(([status]) => status === 401).length, 5);
  assert.equal(many.filter(([status]) => status === 410).length, 1);
});

test("a wrong code changes nothing: no account, no device, and the invitation stays good", async () => {
  const w = site();
  const { code: invitation } = await w.invite();
  const asked = await w.askCode(ADA, invitation);
  await w.enter({ ...asked, code: wrong(asked.code) }, ADA);
  assert.deepEqual(await w.rows("account"), []);
  assert.deepEqual(await w.rows("session"), []);
  assert.equal((await w.rows("invite"))[0].used_by, null);
  // An address that has an account isn't signed in by it either.
  await w.enter(asked, ADA);
  const again = await w.askCode(ADA);
  await w.enter({ ...again, code: wrong(again.code) }, ADA);
  assert.equal((await w.rows("session")).length, 1);
});

test("one invitation, one account: two addresses at once, and two devices of one address", async () => {
  const w = site();
  const { code: invitation } = await w.invite();
  const ada = await w.askCode(ADA, invitation);
  const eve = await w.askCode("eve@example.com", invitation);
  const phone = await w.askCode(ADA, invitation);
  const [a, e, p] = await Promise.all([
    w.enter(ada, ADA),
    w.enter(eve, "eve@example.com"),
    w.enter(phone, ADA, "iPhone, Safari"),
  ]);
  assert.equal(a[0], 201);
  assert.deepEqual(e, [409, error("invitation")]);
  assert.equal(p[0], 201);
  assert.equal(p[1].account, a[1].account);
  assert.equal((await w.rows("account")).length, 1);
  // Used up: whatever the address is.
  for (const email of [ADA, "eve@example.com"])
    assert.deepEqual((await w.askCode(email, invitation)).answer, [
      400,
      error("invitation"),
    ]);
});

test("an invitation isn't used up by an address that has an account", async () => {
  const w = site();
  await w.join(ADA);
  const { code: invitation } = await w.invite();
  assert.equal((await w.enter(await w.askCode(ADA, invitation), ADA))[0], 201);
  const eve = await w.askCode("eve@example.com", invitation);
  assert.equal((await w.enter(eve, "eve@example.com"))[0], 201);
});

test("an invitation lasts 30 days, gives 10 codes in all, and can be withdrawn", async () => {
  const w = site();
  const old = await w.invite();
  w.now += 30 * DAY - 1;
  assert.equal((await w.askCode(ADA, old.code)).answer[0], 200);
  w.now += 1;
  assert.equal((await w.askCode(ADA, old.code)).answer[0], 400);

  const { code } = await w.invite();
  for (let i = 0; i < 10; i++) {
    if (i === 5) {
      // The count outlives the attempts, which are cleared after a day.
      w.now += DAY;
      await forgetOver(w.env, w.now);
      assert.equal((await w.rows("attempt")).length, 0);
    }
    assert.equal((await w.askCode(`w${i}@example.com`, code)).answer[0], 200);
  }
  assert.equal((await w.askCode("w10@example.com", code)).answer[0], 400);

  // Withdrawn while a code is on its way: that code makes no account.
  const last = await w.invite();
  const asked = await w.askCode(ADA, last.code);
  const withdraw = (id) =>
    w.ask("DELETE", `/invitations/${id}`, null, { token: OPERATOR });
  assert.equal((await withdraw(last.id))[0], 204);
  assert.deepEqual(await w.enter(asked, ADA), [409, error("invitation")]);
  assert.equal((await withdraw("0".repeat(32)))[0], 404);
  assert.equal((await withdraw("x"))[0], 404);
});

test("an invitation's last code, asked for twice at once, is given once", async () => {
  const w = site();
  const { code } = await w.invite();
  for (let i = 0; i < 9; i++) await w.askCode(`w${i}@example.com`, code);
  const ask = (name) =>
    w.ask("POST", "/code", { email: `${name}@example.com`, invitation: code });
  const both = await Promise.all([ask("x"), ask("y")]);
  assert.equal(both.filter(([status]) => status === 200).length, 1);
  assert.equal((await w.rows("invite"))[0].codes, 10);
});

test("an address gets 5 codes in a day at once, then one every 90 minutes, known or not", async () => {
  const w = site();
  await w.join(ADA);
  w.now += DAY;
  for (const email of [ADA, "eve@example.com"]) {
    const start = w.now;
    // From different networks: this is about the address.
    let n = 0;
    const ask = async () =>
      (await w.askCode(email, undefined, `198.51.100.${n++}`)).answer[0];
    for (let i = 0; i < 4; i++) assert.equal(await ask(), 200);
    // The fifth, twice at the same moment.
    const both = await Promise.all([ask(), ask()]);
    assert.deepEqual(both.sort(), [200, 429]);
    w.now += 90 * MINUTE - 1;
    assert.equal(await ask(), 429);
    // What was refused doesn't count.
    w.now += 1;
    assert.equal(await ask(), 200);
    assert.equal(await ask(), 429);
    w.now += 90 * MINUTE;
    assert.equal(await ask(), 200);
    // A day later the first ones no longer count.
    w.now = start + DAY + 90 * MINUTE;
    assert.equal(await ask(), 200);
    assert.equal(await ask(), 200);
  }
});

test("a network gets 20 codes an hour; an IPv6 one counts as a whole, and 60 for the wider one", async () => {
  const w = site();
  const ask = (i, from) =>
    w.ask(
      "POST",
      "/code",
      { email: `w${i}@example.com` },
      { headers: { "CF-Connecting-IP": from } },
    );
  let i = 0;
  for (; i < 20; i++) assert.equal((await ask(i, "192.0.2.7"))[0], 200);
  assert.deepEqual(await ask(i++, "192.0.2.7"), [429, error("too-many")]);
  assert.equal((await ask(i++, "192.0.2.8"))[0], 200);
  w.now += HOUR;
  assert.equal((await ask(i++, "192.0.2.7"))[0], 200);

  for (let net = 0; net < 3; net++)
    for (let n = 0; n < 20; n++)
      assert.equal((await ask(i++, `2001:db8:1:${net}::${n + 1}`))[0], 200);
  assert.equal((await ask(i++, "2001:db8:1:2:ffff::1"))[0], 429);
  assert.equal((await ask(i++, "2001:db8:1:3::1"))[0], 429);
  assert.equal((await ask(i++, "2001:db8:2:3::1"))[0], 200);
});

test("wrong invitations count for the network and not for the address", async () => {
  const w = site();
  await w.join(ADA);
  w.now += DAY;
  for (let i = 0; i < 20; i++)
    assert.deepEqual((await w.askCode(ADA, "0000-0000")).answer, [
      400,
      error("invitation"),
    ]);
  assert.equal((await w.askCode(ADA, "0000-0000")).answer[0], 429);
  assert.equal((await w.askCode(ADA, undefined, "192.0.2.99")).answer[0], 200);
});

test("networks: one spelling for each address, IPv4 whole, IPv6 by its first 64 and 48 bits", () => {
  const of = (address) =>
    networkOf(
      new Request(SITE, {
        headers: address ? { "CF-Connecting-IP": address } : {},
      }),
    );
  assert.deepEqual(of("192.0.2.1"), { near: "192.0.2.1", wide: null });
  assert.deepEqual(of("::ffff:192.0.2.1"), of("192.0.2.1"));
  const near = { near: "2001:db8:0:1/64", wide: "2001:db8:0/48" };
  for (const same of [
    "2001:db8:0:1::1",
    "2001:0DB8:0000:0001:0:0:0:2",
    "2001:db8:0:1:a:b:c:d",
  ])
    assert.deepEqual(of(same), near);
  assert.deepEqual(of("::1"), { near: "0:0:0:0/64", wide: "0:0:0/48" });
  assert.deepEqual(of(""), { near: "unknown", wide: null });
  assert.deepEqual(of("a:b"), { near: "unknown", wide: null });
});

test("180 days without contact end a sign-in; any contact in between starts them afresh", async () => {
  const w = site();
  const { token } = await w.join(ADA);
  const me = () => w.ask("GET", "", null, { token });
  w.now += 180 * DAY;
  assert.equal((await me())[0], 200);
  w.now += 180 * DAY;
  await forgetOver(w.env, w.now);
  assert.equal((await me())[0], 200);
  w.now += 181 * DAY;
  // Also when the scheduled run hasn't been yet.
  assert.deepEqual(await me(), [401, error("signed-out")]);
  await forgetOver(w.env, w.now);
  assert.deepEqual(await w.rows("session"), []);
  assert.equal((await w.rows("account")).length, 1);
});

test("the scheduled run deletes what is over, only in this site's own database, and a failing waitlist doesn't stop it", async () => {
  const w = site();
  await w.join(ADA);
  await w.askCode(ADA);
  await forgetOver(w.env, START + DAY - 1);
  assert.equal((await w.rows("attempt")).length, 2);
  await forgetOver({ ...w.env, SITE: "staging" }, START + 60 * DAY);
  assert.equal((await w.rows("attempt")).length, 2);
  const broken = {
    prepare: () => {
      throw new Error("D1_ERROR");
    },
  };
  // The Worker's own clock is later than this test's.
  await w.db.prepare("UPDATE attempt SET made_at = 0").run();
  await w.db.prepare("UPDATE invite SET made_at = 0").run();
  await assert.rejects(worker.scheduled({}, { ...w.env, WAITLIST: broken }));
  assert.deepEqual(await w.rows("attempt"), []);
  assert.deepEqual(await w.rows("invite"), []);
  await forgetOver({});
});

test("without its database, tables, secret or emails, or with another site's database, it isn't available", async () => {
  const gone = [503, error("not-available")];
  const token = "0".repeat(64);
  const tables = accountTables();
  for (const more of [
    { ACCOUNTS: undefined },
    { ACCOUNT_SECRET: undefined },
    { ACCOUNT_SECRET: "s".repeat(31) },
    { MAIL: undefined },
    { SITE: "staging" },
    { SITE: undefined },
    { ACCOUNTS: openD1([]) },
    { ACCOUNTS: openD1(tables) },
  ]) {
    const w = site(more);
    // Never "signed out", which a device would act on.
    assert.deepEqual(await w.ask("GET", "", null, { token }), gone);
    assert.deepEqual(await w.ask("POST", "/code", { email: ADA }), gone);
  }
  const none = site({ OPERATOR_KEY: undefined });
  assert.deepEqual(
    await none.ask("POST", "/invitations", {}, { token: "undefined" }),
    gone,
  );
});

test("only this site's own pages may ask", async () => {
  const w = site();
  const { token } = await w.join(ADA);
  const no = [403, error("wrong-site")];
  const from = (headers, method = "GET") =>
    w.ask(method, "", null, { token, headers });
  for (const origin of [
    "https://evil.example",
    "https://staging.writer.fdn.md",
    "faden://app",
    "null",
  ])
    assert.deepEqual(await from({ Origin: origin }), no);
  for (const said of ["cross-site", "same-site", "none"])
    assert.deepEqual(await from({ "Sec-Fetch-Site": said }), no);
  assert.deepEqual(
    await from({ Origin: "https://evil.example" }, "OPTIONS"),
    no,
  );
  assert.equal(
    (await from({ Origin: SITE, "Sec-Fetch-Site": "same-origin" }))[0],
    200,
  );
});

test("what isn't a whole request is refused before the database is asked, and counts no try", async () => {
  const w = site();
  await w.join(ADA);
  const asked = await w.askCode(ADA);
  const whole = { ...asked, email: ADA, name: "Mac" };
  delete whole.answer;
  for (const bad of [
    { attempt: "x" },
    { attempt: undefined },
    { email: "ada" },
    { code: "1234567" },
    { code: 12345678 },
    { name: "" },
    { name: "a\nb" },
    { name: "\ud800" },
    { name: "é".repeat(101) },
  ])
    assert.deepEqual(await w.ask("POST", "/sign-in", { ...whole, ...bad }), [
      400,
      error("bad-request"),
    ]);
  const [row] = (await w.rows("attempt")).filter((r) => !r.won);
  assert.equal(row.tries, 0);
  for (const body of [
    "[]",
    "{",
    "null",
    JSON.stringify({ a: "x".repeat(5000) }),
  ])
    assert.equal((await w.ask("POST", "/code", body))[0], 400);
  assert.equal(
    (
      await w.ask("POST", "/code", whole, {
        headers: { "Content-Type": "text/plain" },
      })
    )[0],
    400,
  );
  for (const [method, path, status] of [
    ["GET", "/code", 405],
    ["POST", "", 405],
    ["POST", "/x", 404],
    ["DELETE", "/devices/abc", 404],
    ["GET", "/toString", 404],
    ["GET", "/__proto__/x", 404],
  ])
    assert.equal((await w.ask(method, path))[0], status, `${method} ${path}`);
  for (const token of ["", "x", "0".repeat(64)])
    assert.equal((await w.ask("GET", "", null, { token }))[0], 401);
});

test("addresses: one form for each, and nothing that mail could read as another", () => {
  assert.equal(addressOf(" Ada.L+x@Example.COM "), "ada.l+x@example.com");
  assert.equal(addressOf("o'brien@example.com"), "o'brien@example.com");
  assert.equal(addressOf("ada@bücher.example"), "ada@xn--bcher-kva.example");
  assert.equal(
    addressOf("ada@xn--bcher-kva.example"),
    addressOf("ada@BÜCHER.example"),
  );
  for (const bad of [
    // The Kelvin sign becomes a k in small letters, dotless ı an i in capitals.
    "\u212aate@example.com",
    "\u0131da@example.com",
    "ada",
    "@example.com",
    "ada@",
    "ada@localhost",
    "ada@example",
    "ada@127.0.0.1",
    "ada@2130706433",
    "ada@example.com:80",
    "ada@example.com/x",
    "ada@example.com?x",
    "ada@example.com#x",
    "ada@example%2ecom",
    "ada@[::1]",
    "a@b@example.com",
    '"a b"@example.com',
    '"a"@example.com',
    "Ada <ada@example.com>",
    "<ada@example.com>",
    "a,b@example.com",
    "a b@example.com",
    "a\r\nBcc: x@example.com",
    ".ada@example.com",
    "a..b@example.com",
    `${"a".repeat(65)}@example.com`,
    `ada@${"a".repeat(64)}.com`,
    `ada@${"a.".repeat(126)}com`,
    null,
    3,
    ["ada@example.com"],
  ])
    assert.equal(addressOf(bad), null, String(bad));
});

test("invitations and names are read as people type them", () => {
  assert.equal(invitationOf("k7qm-2f9x"), "K7QM2F9X");
  assert.equal(invitationOf(" K7QM – 2F9X "), "K7QM2F9X");
  assert.equal(invitationOf("OIL0-OIL0"), "01100110");
  for (const bad of [
    "",
    "K7QM-2F9",
    "K7QM-2F9XX",
    "K7QM-2F9U",
    "\u212a7QM-2F9X",
    null,
    1,
  ])
    assert.equal(invitationOf(bad), null, String(bad));
  assert.equal(deviceNameOf("  iPhone, Safari "), "iPhone, Safari");
  assert.equal(deviceNameOf("é".repeat(100)), "é".repeat(100));
});

test("codes are 8 digits, zeros in front included", () => {
  const codes = Array.from({ length: 300 }, randomCode);
  for (const code of codes) assert.match(code, /^\d{8}$/);
  assert.ok(codes.some((code) => code.startsWith("0")));
  assert.ok(new Set(codes).size > 290);
});

test("making invitations: only with the operator's key, never from a page, 10 a day, and none left behind by an email that fails", async () => {
  const w = site();
  const make = (body, given) => w.ask("POST", "/invitations", body, given);
  for (const token of [undefined, "", "cd".repeat(32), OPERATOR.toUpperCase()])
    assert.deepEqual(await make({}, { token }), [401, error("operator")]);
  // Not a device's token either.
  const { token } = await w.join(ADA);
  assert.equal((await make({}, { token }))[0], 401);
  assert.deepEqual(
    await make({}, { token: OPERATOR, headers: { Origin: SITE } }),
    [403, error("wrong-site")],
  );
  assert.equal((await make({ email: "x" }, { token: OPERATOR }))[0], 400);

  const [status, sent] = await make(
    { email: "Eve@Example.com" },
    { token: OPERATOR },
  );
  assert.equal(status, 201);
  assert.deepEqual(Object.keys(sent), ["id"]);
  const mail = w.mails.at(-1);
  assert.equal(mail.to, "eve@example.com");
  const code = mail.subject.match(/^Your invitation: (\S+)$/)[1];
  assert.ok(mail.text.includes(`${SITE}/#invitation=${code}`));
  // Made on 4 January at 10:00, for 30 days: the last whole one.
  assert.match(mail.text, /until 2 February,/);
  assert.equal((await w.askCode("other@example.com", code)).answer[0], 200);

  const works = w.env.MAIL;
  w.env.MAIL = async () => {
    throw new Error("x");
  };
  assert.deepEqual(await make({ email: ADA }, { token: OPERATOR }), [
    502,
    error("not-sent"),
  ]);
  assert.equal((await w.rows("invite")).at(-1).withdrawn, 1);
  w.env.MAIL = works;
  // That was the third; the tenth goes to one of two at once.
  for (let i = 3; i < 9; i++)
    assert.equal((await make({}, { token: OPERATOR }))[0], 201);
  const both = await Promise.all([
    make({}, { token: OPERATOR }),
    make({}, { token: OPERATOR }),
  ]);
  assert.deepEqual(both.map(([s]) => s).sort(), [201, 429]);
  w.now += DAY;
  assert.equal((await make({}, { token: OPERATOR }))[0], 201);
});

test("Cloudflare's own counter comes before the database, by the shortened network", async () => {
  const keys = [];
  const w = site({
    ACCOUNT_LIMIT: {
      limit: async ({ key }) => ({ success: keys.push(key) < 2 }),
    },
    ACCOUNTS: undefined,
  });
  w.env.ACCOUNTS = {
    prepare: () => assert.fail("the database was asked"),
  };
  const from = { headers: { "CF-Connecting-IP": "2001:db8::5" } };
  keys.push("before");
  assert.deepEqual(await w.ask("POST", "/code", { email: ADA }, from), [
    429,
    error("too-many"),
  ]);
  assert.equal(keys[1], "2001:db8:0:0/64");
});

test("the database, the answers and the errors hold no address, code, token or network address they shouldn't", async (t) => {
  const logged = [];
  for (const method of ["log", "error", "warn", "info", "debug"])
    t.mock.method(console, method, (...given) => logged.push(given));
  const w = site();
  const { code: invitation } = await w.invite();
  const asked = await w.askCode(ADA, invitation);
  const unknown = await w.askCode("eve@example.com");
  const [, { token }] = await w.enter(asked, ADA);
  await w.enter({ ...unknown, code: "12345678" }, "eve@example.com");
  await w.askCode(ADA);
  await w.ask("GET", "", null, { token });
  await w.sent();
  const kept = JSON.stringify(
    await Promise.all(["attempt", "session", "invite"].map((x) => w.rows(x))),
  );
  for (const secret of [
    ADA,
    "eve@example.com",
    asked.code,
    asked.attempt,
    unknown.attempt,
    token,
    invitation,
    invitation.replace("-", ""),
    "192.0.2.1",
  ])
    assert.ok(!kept.includes(secret), secret);
  const accounts = await w.rows("account");
  assert.deepEqual(Object.keys(accounts[0]).sort(), ["email", "id", "made_at"]);
  assert.equal(accounts.length, 1);
  const answers = w.answers.join("\n");
  for (const secret of [ADA, "eve@example.com", asked.code])
    assert.ok(!answers.includes(secret), secret);
  assert.equal(answers.split(token).length, 2);
  assert.deepEqual(logged, []);
  // An error of the database itself says nothing.
  w.env.ACCOUNTS = {
    prepare: () => {
      throw new Error(`D1_ERROR near ${ADA}`);
    },
  };
  assert.deepEqual(await w.ask("GET", "", null, { token }), [
    503,
    error("not-available"),
  ]);
  assert.deepEqual(logged, []);
});

test("the Worker sends /api/account there and nothing else", async () => {
  const w = site();
  const get = async (path) =>
    (await worker.fetch(new Request(SITE + path), w.env, {})).status;
  assert.equal(await get("/api/account"), 401);
  assert.equal(await get("/api/account/"), 404);
  assert.equal(await get("/api/accounts"), 404);
  const none = await worker.fetch(new Request(`${SITE}/api/account`), {}, {});
  assert.equal(none.status, 503);
});

test("the deploy binds the accounts' database beside the waitlist's, only when ACCOUNTS_DATABASE_ID is set", () => {
  const ID = "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b";
  const WAITLIST = "1f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b";
  const env = { ACCOUNTS_DATABASE_ID: ID, WAITLIST_DATABASE_ID: WAITLIST };
  const { config } = loadConfig();
  assert.equal(accountsBinding(config, "live", {}), false);
  assert.equal(config.d1_databases, undefined);
  waitlistBinding(config, "live", env);
  assert.equal(accountsBinding(config, "live", env), true);
  assert.deepEqual(
    config.d1_databases.map((d) => [d.binding, d.database_name, d.database_id]),
    [
      ["WAITLIST", "faden-waitlist", WAITLIST],
      ["ACCOUNTS", "faden-accounts", ID],
    ],
  );
  assert.equal(config.env.staging.d1_databases, undefined);
  accountsBinding(config, "staging", env);
  assert.equal(
    config.env.staging.d1_databases[0].database_name,
    "faden-accounts-staging",
  );
  for (const bad of ["odd-id", WAITLIST.toUpperCase()])
    assert.throws(
      () =>
        accountsBinding(config, "live", { ...env, ACCOUNTS_DATABASE_ID: bad }),
      (e) => !e.message.includes(bad),
    );
  const limits = (c) => c.ratelimits.map((r) => r.namespace_id);
  const all = [...limits(config), ...limits(config.env.staging)];
  assert.equal(new Set(all).size, 4);
});

test("the local server runs the same code: an invitation by the script, the code on the terminal, signed in", async (t) => {
  const shown = [];
  t.mock.method(console, "log", (text) => shown.push(text));
  const server = await startServer({ port: 0 });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const said = [];
    const say = (text) => said.push(text);
    await invite([base], { say });
    const invitation = said[0].match(/^Invitation: (\S+)$/)[1];
    const post = async (path, body) => {
      const response = await fetch(`${base}/api/account${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify(body),
      });
      return [response.status, await response.json()];
    };
    const [, { attempt }] = await post("/code", { email: ADA, invitation });
    const code = codeIn(shown.join("\n"));
    const [status, { token }] = await post("/sign-in", {
      attempt,
      email: ADA,
      code,
      name: "Mac",
    });
    assert.equal(status, 201);
    const me = await fetch(`${base}/api/account`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(me.status, 200);
    assert.equal(me.headers.get("Cache-Control"), "no-store");
    const other = await fetch(`${base}/api/account`, {
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(other.status, 403);

    // Sent instead, and withdrawn.
    await invite([base, "eve@example.com"], { say });
    assert.equal(said[2], "Invitation sent.");
    const id = said[3].match(/--withdraw (\S+)$/)[1];
    await invite([base, "--withdraw", id], { say });
    assert.equal(said.at(-1), "Withdrawn.");
    await assert.rejects(invite([base, "--withdraw", "x"], { say }), /no such/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("the script takes the operator's key only from a prompt or a file, sends it only to a site it knows, and never shows it", async (t) => {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    asked.push([url, init.method, init.headers.Authorization, init.redirect]);
    return Response.json({ id: "1", code: "K7QM-2F9X" }, { status: 201 });
  });
  const said = [];
  const options = {
    ask: async () => `${OPERATOR}\n`,
    say: (x) => said.push(x),
  };
  await invite(["staging"], options);
  assert.deepEqual(asked, [
    [
      "https://staging.writer.fdn.md/api/account/invitations",
      "POST",
      `Bearer ${OPERATOR}`,
      "error",
    ],
  ]);
  assert.ok(!said.join().includes(OPERATOR));
  for (const args of [
    [],
    ["https://evil.example"],
    ["http://evil.example"],
    ["toString"],
    ["staging", "a@b.example", "extra"],
    ["staging", "--key", OPERATOR],
  ])
    await assert.rejects(
      invite(args, options),
      (e) => /^Use: /.test(e.message) && !e.message.includes(OPERATOR),
    );
  await assert.rejects(
    invite(["live"], { ...options, ask: async () => "secret-ish" }),
    (e) => !e.message.includes("secret-ish"),
  );
  assert.equal(asked.length, 1);
});

test("the account's emails say what was agreed, as text and in Faden's look", () => {
  const until = Date.UTC(2027, 0, 29);
  const all = {
    "Your invitation: K7QM-2F9X": [
      invitationEmail("K7QM-2F9X", SITE, until),
      "Your invitation",
      "K7QM-2F9X",
      "Open Faden where your writing is, choose Sign in, and type it there.",
      "It works once, until 29 January, with any email address.",
    ],
    "4821 7306 is your Faden code": [
      codeEmail("48217306", SITE),
      "4821 7306",
      "Your code to sign in to Faden. It works for 10 minutes.",
      "Didn’t ask for it? Ignore this email, and give the code to nobody.",
    ],
    "Did you just sign in to Faden?": [
      signedInEmail(Date.UTC(2027, 0, 4, 14, 20), SITE),
      "Was this you?",
      "A device signed in to your account on 4 January 2027 at 14:20 UTC.",
      "If it was, you can delete this email. If not, sign the device out in Faden under Devices, and change the password of your email.",
    ],
  };
  for (const [subject, [mail, ...lines]] of Object.entries(all)) {
    assert.equal(mail.subject, subject);
    for (const line of [...lines, "Questions? Reply to this email."]) {
      assert.ok(mail.text.split("\n").includes(line), line);
      assert.ok(mail.html.includes(`${line}<`), line);
    }
    // Nothing comes from anywhere but this site, and only the icon.
    assert.deepEqual(
      [...mail.html.matchAll(/ src="([^"]+)"/g)].map(([, src]) => src),
      [`${SITE}/email/fdn-icon-80.png`],
    );
  }
  const [invitation] = all["Your invitation: K7QM-2F9X"];
  assert.ok(invitation.html.includes(`href="${SITE}/#invitation=K7QM-2F9X"`));
});
