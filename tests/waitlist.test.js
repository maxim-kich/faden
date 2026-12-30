// POST /api/waitlist on Cloudflare (cloudflare/waitlist.js), through the
// Worker, with a stand-in D1 database and rate limiter. And the deploy's
// binding of the database (scripts/wrangler.mjs).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import worker from "../cloudflare/worker.js";
import { PAGE_HEADERS, resultPage } from "../cloudflare/confirm-page.js";
import {
  forgetUnconfirmed,
  hashOf,
  KEEP_UNCONFIRMED,
  KEY_HEADER,
  KEYS_KEPT,
  SQL,
} from "../cloudflare/waitlist.js";
import { loadConfig, waitlistBinding } from "../scripts/wrangler.mjs";
import { loadTs } from "./load-ts.js";

const { readStatus } = await loadTs("core/waitlist.ts");

const SITE = "https://writer.fdn.md";
const DESKTOP = "faden://app";
const ID = "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b";

/** A stand-in D1 database holding rows by email and tokens by hash, as
 *  the migrations' tables, answering the statements the waitlist runs
 *  (SQL). `fail` names statements that throw, as D1 can. */
function standInDatabase(site = ["live"]) {
  const rows = new Map();
  const tokens = new Map();
  const keys = new Map();
  const statements = [];
  const fail = new Set();
  const changes = (n) => ({ meta: { changes: n } });
  const run = (sql, values) => {
    if (fail.has(sql)) throw new Error("D1_ERROR: network");
    switch (sql) {
      case SQL.join: {
        const [email, first_name, last_name, added_at, source] = values;
        const row = rows.get(email);
        if (row?.confirmed_at) return changes(0);
        rows.set(email, {
          sent_at: null,
          confirmed_at: null,
          ...row,
          first_name,
          last_name,
          added_at,
          source,
        });
        return changes(1);
      }
      case SQL.addKey: {
        const [key_hash, email, created_at] = values;
        if (keys.has(key_hash)) return changes(0);
        keys.set(key_hash, { email, created_at });
        return changes(1);
      }
      case SQL.trimKeys: {
        const [email, kept] = values;
        // Newest first: by time, then by the order they were added in.
        const own = [...keys]
          .map(([hash, key], order) => ({ hash, ...key, order }))
          .filter((key) => key.email === email)
          .sort(
            (a, b) =>
              b.created_at.localeCompare(a.created_at) || b.order - a.order,
          );
        for (const key of own.slice(kept)) keys.delete(key.hash);
        return changes(Math.max(0, own.length - kept));
      }
      case SQL.status: {
        const key = keys.get(values[0]);
        const row = key && rows.get(key.email);
        return row ? { confirmed_at: row.confirmed_at } : null;
      }
      case SQL.forgetKeys: {
        let n = 0;
        for (const [hash, key] of keys) {
          const row = rows.get(key.email);
          if (
            row &&
            !row.confirmed_at &&
            row.added_at < values[0] &&
            !(row.sent_at >= values[0])
          )
            n += keys.delete(hash) ? 1 : 0;
        }
        return changes(n);
      }
      case SQL.find: {
        const row = rows.get(values[0]);
        return row
          ? { confirmed_at: row.confirmed_at, sent_at: row.sent_at }
          : null;
      }
      case SQL.addToken: {
        // What it keeps to is tested on SQLite (waitlist-later.test.js).
        const [token_hash, email, created_at, , resend] = values;
        assert.ok(!tokens.has(token_hash));
        const row = rows.get(email);
        if (!row || row.confirmed_at || row.sent_at > resend) return changes(0);
        tokens.set(token_hash, { email, created_at });
        return changes(1);
      }
      case SQL.dropToken:
        return changes(tokens.delete(values[0]) ? 1 : 0);
      case SQL.sent: {
        const row = rows.get(values[1]);
        if (!row || !tokens.has(values[2])) return changes(0);
        row.sent_at = values[0];
        return changes(1);
      }
      case SQL.notSent:
      case SQL.wait: {
        const row = rows.get(values[0]);
        if (row) row.sent_at = null;
        return changes(1);
      }
      case SQL.waiting: {
        const results = [...rows]
          .filter(([, r]) => !r.confirmed_at && !r.sent_at)
          .map(([email]) => ({ email }));
        return { results };
      }
      case SQL.byToken:
        return tokens.get(values[0]) ?? null;
      case SQL.confirm: {
        const row = rows.get(values[1]);
        if (!row || row.confirmed_at) return changes(0);
        row.confirmed_at = values[0];
        return changes(1);
      }
      case SQL.forgetTokens: {
        let n = 0;
        for (const [hash, token] of tokens)
          if (token.created_at < values[0]) n += tokens.delete(hash) ? 1 : 0;
        return changes(n);
      }
      case SQL.forget: {
        let n = 0;
        for (const [email, row] of rows)
          if (
            !row.confirmed_at &&
            row.added_at < values[0] &&
            !(row.sent_at >= values[0])
          )
            n += rows.delete(email) ? 1 : 0;
        return changes(n);
      }
    }
    assert.fail(`unexpected statement: ${sql}`);
  };
  return {
    rows,
    tokens,
    keys,
    fail,
    statements,
    batches: [],
    /** D1 runs a batch as one transaction; here, in order. */
    async batch(prepared) {
      this.batches.push(prepared.map((p) => p.sql));
      const results = [];
      for (const p of prepared) results.push(await p.run());
      return results;
    },
    prepare(sql) {
      statements.push(sql);
      return {
        async all() {
          assert.equal(sql, SQL.site);
          return { results: site.map((name) => ({ name })) };
        },
        bind: (...values) => ({
          sql,
          first: async () => run(sql, values),
          all: async () => run(sql, values),
          run: async () => run(sql, values),
        }),
      };
    },
  };
}

/** Stand-in AhaSend accounts, by API key: each keeps what it was asked to
 *  send, or answers with `refuse` ({ status, body }) instead. */
const accounts = new Map();
const AHASEND = "https://api.ahasend.com/v2/accounts/";
function standInEmail(refuse) {
  const key = `aha-sk-${accounts.size}`;
  const account = { key, sent: [], refuse };
  accounts.set(key, account);
  return account;
}
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), `${AHASEND}account-1/messages`);
  assert.equal(init.method, "POST");
  assert.equal(init.headers["Content-Type"], "application/json");
  const account = accounts.get(
    init.headers.Authorization.replace(/^Bearer /, ""),
  );
  if (!account)
    return Response.json({ message: "Invalid API key" }, { status: 401 });
  if (account.refuse)
    return Response.json(account.refuse.body, {
      status: account.refuse.status,
    });
  const body = JSON.parse(init.body);
  account.sent.push({
    from: body.from,
    replyTo: body.reply_to,
    to: body.recipients.map((r) => r.email),
    subject: body.subject,
    text: body.text_content,
    html: body.html_content,
    tracking: body.tracking,
    retention: body.retention,
  });
  return Response.json(
    {
      object: "list",
      data: [{ object: "message", id: "1", status: "queued", error: null }],
    },
    { status: 202 },
  );
};

/** The token in a sent email's link. */
const tokenIn = (message) =>
  new URL(message.text.match(/https:\S+/)[0]).searchParams.get("token");

/** A stand-in rate limiter that allows `limit` requests a key. */
function standInLimit(limit = 5) {
  const counts = new Map();
  return {
    counts,
    async limit({ key }) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return { success: counts.get(key) <= limit };
    },
  };
}

/** A Worker's environment. EMAIL is the stand-in AhaSend account its
 *  secrets name (the Worker itself never reads EMAIL). */
function environment(more = {}) {
  const EMAIL = "EMAIL" in more ? more.EMAIL : standInEmail();
  return {
    WAITLIST: standInDatabase(),
    WAITLIST_LIMIT: standInLimit(),
    SITE: "live",
    ASSETS: { fetch: () => assert.fail("no file is served for /api/*") },
    EMAIL,
    AHASEND_ACCOUNT_ID: EMAIL && "account-1",
    AHASEND_API_KEY: EMAIL?.key,
    ...more,
  };
}

const entry = {
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  website: "",
};

function send(env, body, { origin = SITE, method = "POST", headers } = {}) {
  return worker.fetch(
    new Request(`${SITE}/api/waitlist`, {
      method,
      headers: {
        ...(origin && { Origin: origin }),
        "Content-Type": "application/json",
        "CF-Connecting-IP": "192.0.2.1",
        ...headers,
      },
      ...(body !== undefined && {
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    }),
    env,
  );
}

test("a new writer is added, with names trimmed and the app they came from", async () => {
  const env = environment();
  const response = await send(env, {
    ...entry,
    firstName: "  Ada ",
    lastName: " Lovelace\t",
  });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { status: "added" });
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
  const row = env.WAITLIST.rows.get("ada@example.com");
  assert.equal(row.first_name, "Ada");
  assert.equal(row.last_name, "Lovelace");
  assert.equal(row.source, "web");
  assert.ok(!Number.isNaN(Date.parse(row.added_at)));
  // Nothing else is kept: no address, no browser identification.
  assert.deepEqual(Object.keys(row).sort(), [
    "added_at",
    "confirmed_at",
    "first_name",
    "last_name",
    "sent_at",
    "source",
  ]);
  // Sent without a key (an older app): nothing to ask about.
  assert.equal(env.WAITLIST.keys.size, 0);
  // Unconfirmed, with one email sent: from Faden, with the link and no name.
  assert.equal(row.confirmed_at, null);
  assert.equal(row.sent_at, row.added_at);
  const [mail] = env.EMAIL.sent;
  assert.equal(env.EMAIL.sent.length, 1);
  assert.deepEqual(mail.from, { email: "hello@fdn.md", name: "Faden" });
  assert.deepEqual(mail.replyTo, { email: "contact@fdn.md" });
  assert.deepEqual(mail.to, ["ada@example.com"]);
  // No tracking, kept by AhaSend for a day.
  assert.deepEqual(mail.tracking, { open: false, click: false });
  assert.deepEqual(mail.retention, { metadata: 1, data: 1 });
  assert.match(mail.subject, /Confirm/);
  for (const part of [mail.text, mail.html]) {
    assert.match(part, /valid for 7 days/);
    assert.doesNotMatch(part, /Ada|Lovelace/);
  }
  // Only the token's hash is stored; the link carries the token.
  const token = tokenIn(mail);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.deepEqual(
    [...env.WAITLIST.tokens],
    [
      [
        await hashOf(token),
        { email: "ada@example.com", created_at: row.added_at },
      ],
    ],
  );
  const link = `${SITE}/api/waitlist/confirm?token=${token}`;
  // The button, the plain link to paste, and the preview line; the plain
  // text says the same.
  assert.ok(mail.html.includes(`<a class="btn" href="${link}"`));
  assert.ok(
    mail.html.includes(
      `<v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${link}"`,
    ),
  );
  assert.ok(mail.html.includes(`Or paste this link into your browser:`));
  assert.ok(mail.html.includes(`>${link}</a>`));
  assert.match(mail.html, /One press and you’re on the waitlist/);
  assert.match(mail.html, /Questions\? Reply to this email\./);
  assert.ok(mail.text.includes(`\n${link}\n`));
  assert.match(mail.text, /Questions\? Reply to this email\./);
  // Its pictures come from the site, at one address for everyone: nothing
  // in them says who it went to.
  const pictures = [...mail.html.matchAll(/<img [^>]*src="([^"]+)"/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(pictures, [
    `${SITE}/email/window-band-light.jpg`,
    `${SITE}/email/window-band-dark.jpg`,
    `${SITE}/email/fdn-icon-80.png`,
  ]);
  for (const picture of pictures)
    assert.ok(
      existsSync(
        new URL(`../public${new URL(picture).pathname}`, import.meta.url),
      ),
      picture,
    );
  await send(env, { ...entry, email: "grace@example.com" });
  const other = env.EMAIL.sent[1].html;
  for (const picture of pictures) assert.ok(other.includes(`src="${picture}"`));
});

test("an unconfirmed email joining again within a day answers 'sent-recently' and sends nothing; after a day, a new email", async (t) => {
  const env = environment();
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-01T10:00:00Z"),
  });
  assert.equal((await send(env, entry)).status, 201);
  const again = await send(env, { ...entry, email: "  ADA@Example.COM " });
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { status: "sent-recently" });
  assert.equal(env.EMAIL.sent.length, 1);
  // A day later: a new email with a new link, and a fresh start. The
  // earlier link still works.
  t.mock.timers.tick(24 * 60 * 60 * 1000 + 1);
  assert.equal(
    (await send(env, { ...entry, firstName: "Augusta" })).status,
    201,
  );
  assert.equal(env.EMAIL.sent.length, 2);
  const row = env.WAITLIST.rows.get("ada@example.com");
  assert.equal(row.first_name, "Augusta");
  assert.equal(row.added_at, "2026-12-02T10:00:00.001Z");
  assert.equal(env.WAITLIST.tokens.size, 2);
  assert.equal(env.WAITLIST.rows.size, 1);
  const older = await confirmWith(env, tokenIn(env.EMAIL.sent[0]));
  assert.match(await older.text(), /You’re on the waitlist/);
  const newer = await confirmWith(env, tokenIn(env.EMAIL.sent[1]));
  assert.match(await newer.text(), /already on the waitlist/);
});

test("two joins of one email at once send one email", async () => {
  const env = environment({ WAITLIST_LIMIT: standInLimit(100) });
  const both = await Promise.all([send(env, entry), send(env, entry)]);
  // Either of the two may be first.
  const answers = await Promise.all(both.map((r) => r.json()));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [
    "added",
    "sent-recently",
  ]);
  assert.equal(env.EMAIL.sent.length, 1);
  const confirmed = await confirmWith(env, tokenIn(env.EMAIL.sent[0]));
  assert.match(await confirmed.text(), /You’re on the waitlist/);
});

test("a new link that can't be sent leaves the earlier link working, and isn't kept", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-01T10:00:00Z"),
  });
  const env = environment({ WAITLIST_LIMIT: standInLimit(100) });
  await send(env, entry);
  t.mock.timers.tick(24 * 60 * 60 * 1000 + 1);
  env.EMAIL.refuse = { status: 429, body: { message: "Too many requests" } };
  const failed = await send(env, { ...entry, firstName: "Augusta" });
  assert.deepEqual(await failed.json(), { status: "added", email: "later" });
  assert.equal(env.WAITLIST.tokens.size, 1);
  const confirmed = await confirmWith(env, tokenIn(env.EMAIL.sent[0]));
  assert.equal(confirmed.status, 200);
  assert.match(await confirmed.text(), /You’re on the waitlist/);
});

test("a link whose entry the daily run just deleted says the link doesn't work, not 'already'", async () => {
  const env = environment({ WAITLIST_LIMIT: standInLimit(100) });
  await send(env, entry);
  // As if the daily run came between reading the token and confirming.
  env.WAITLIST.rows.delete("ada@example.com");
  const page = await confirmWith(env, tokenIn(env.EMAIL.sent[0]));
  assert.equal(page.status, 404);
  assert.match(await page.text(), /Join the waitlist again/);
});

test("when the database can't note that an email goes out, none does, and the next join sends it", async () => {
  const env = environment({ WAITLIST_LIMIT: standInLimit(100) });
  env.WAITLIST.fail.add(SQL.addToken);
  assert.equal((await send(env, entry)).status, 503);
  assert.equal(env.EMAIL.sent.length, 0);
  assert.equal(env.WAITLIST.rows.get("ada@example.com").sent_at, null);
  env.WAITLIST.fail.clear();
  assert.equal((await send(env, entry)).status, 201);
  assert.equal(env.EMAIL.sent.length, 1);
});

test("joining again after 7 days unconfirmed starts afresh, and the daily run keeps it", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-01T10:00:00Z"),
  });
  const env = environment({ WAITLIST_LIMIT: standInLimit(100) });
  await send(env, entry);
  t.mock.timers.tick(8 * 24 * 60 * 60 * 1000);
  // The daily run comes while the new email is on its way.
  const fetched = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    await worker.scheduled({}, env);
    return fetched(...args);
  };
  try {
    assert.equal((await send(env, entry)).status, 201);
  } finally {
    globalThis.fetch = fetched;
  }
  await worker.scheduled({}, env);
  assert.equal(env.WAITLIST.rows.size, 1);
  // The old link is too old; the new one confirms.
  const old = await confirmWith(env, tokenIn(env.EMAIL.sent[0]));
  assert.equal(old.status, 404);
  const confirmed = await confirmWith(env, tokenIn(env.EMAIL.sent[1]));
  assert.match(await confirmed.text(), /You’re on the waitlist/);
});

test("a confirmed email answers 'already' and changes nothing, in any case and with spaces", async () => {
  const env = environment();
  assert.equal((await send(env, entry)).status, 201);
  const page = await confirmWith(env, tokenIn(env.EMAIL.sent[0]));
  assert.equal(page.status, 200);
  const before = { ...env.WAITLIST.rows.get("ada@example.com") };
  const again = await send(env, {
    ...entry,
    firstName: "Augusta",
    email: "  ADA@Example.COM ",
  });
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { status: "already" });
  assert.equal(env.WAITLIST.rows.size, 1);
  assert.deepEqual(env.WAITLIST.rows.get("ada@example.com"), before);
  assert.equal(env.EMAIL.sent.length, 1);
});

/** Opening the email's link. */
function confirmWith(env, token) {
  return worker.fetch(
    new Request(`${SITE}/api/waitlist/confirm?token=${token}`, {
      headers: { "CF-Connecting-IP": "192.0.2.1" },
    }),
    env,
  );
}

test("opening the link confirms and says so; opening it again says 'already'", async () => {
  const env = environment({ WAITLIST_LIMIT: standInLimit(100) });
  await send(env, entry);
  const token = tokenIn(env.EMAIL.sent[0]);
  const link = env.EMAIL.sent[0].text.match(/https:\S+/)[0];
  assert.equal(link, `${SITE}/api/waitlist/confirm?token=${token}`);
  assert.equal(env.WAITLIST.rows.get("ada@example.com").confirmed_at, null);
  const opened = await worker.fetch(new Request(link), env);
  assert.equal(opened.status, 200);
  assert.match(opened.headers.get("Content-Type"), /^text\/html/);
  assert.equal(opened.headers.get("Cache-Control"), "no-store");
  assert.equal(opened.headers.get("Referrer-Policy"), "no-referrer");
  assert.match(
    opened.headers.get("Content-Security-Policy"),
    /default-src 'none'; img-src 'self';/,
  );
  const done = await opened.text();
  assert.match(done, /You’re on the waitlist/);
  assert.doesNotMatch(done, /<form|<button/);
  assert.ok(done.includes('<a href="/">Back to writing in Faden</a>'));
  assert.ok(env.WAITLIST.rows.get("ada@example.com").confirmed_at);
  // Opened again: already confirmed.
  const twice = await confirmWith(env, token);
  assert.equal(twice.status, 200);
  assert.match(await twice.text(), /already on the waitlist/);
  // A link with no token, or a wrong or unknown one, doesn't work.
  for (const address of [
    "/api/waitlist/confirm",
    "/api/waitlist/confirm?token=abc",
    `/api/waitlist/confirm?token=${"0".repeat(64)}`,
  ]) {
    const page = await worker.fetch(new Request(`${SITE}${address}`), env);
    assert.equal(page.status, 404, address);
    const text = await page.text();
    assert.match(text, /doesn’t work/);
    assert.ok(text.includes('<a href="/">Open Faden</a>'), address);
  }
  for (const method of ["POST", "PUT"]) {
    const other = await worker.fetch(
      new Request(link, { method, body: "" }),
      env,
    );
    assert.equal(other.status, 405, method);
  }
});

test("opening the link with no database, or too often, confirms nothing and asks to open it again", async () => {
  const env = environment({ WAITLIST_LIMIT: standInLimit(100) });
  await send(env, entry);
  const token = tokenIn(env.EMAIL.sent[0]);
  const none = await confirmWith({ ...env, WAITLIST: undefined }, token);
  assert.equal(none.status, 503);
  assert.match(await none.text(), /open the link again/);
  const limited = await confirmWith(
    { ...env, WAITLIST_LIMIT: standInLimit(0) },
    token,
  );
  assert.equal(limited.status, 429);
  assert.equal(env.WAITLIST.rows.get("ada@example.com").confirmed_at, null);
});

test("the confirm page shows the desk photo until the email is on the list, then the seal", () => {
  const desk = [
    '<source srcset="/email/window-band-dark.jpg" media="(prefers-color-scheme: dark)">',
    '<img src="/email/window-band-light.jpg" alt="">',
  ];
  const seal = [
    "/email/seal-phone-dark.jpg",
    "/email/seal-phone-light.jpg",
    "/email/seal-band-dark.jpg",
    '<img src="/email/seal-band-light.jpg" alt="">',
  ];
  const pages = {
    confirmed: resultPage("confirmed"),
    already: resultPage("already"),
    busy: resultPage("busy"),
    invalid: resultPage("invalid"),
  };
  for (const [name, html] of Object.entries(pages)) {
    const onList = name === "confirmed" || name === "already";
    for (const part of desk) assert.equal(html.includes(part), !onList, name);
    for (const part of seal) assert.equal(html.includes(part), onList, name);
    // Every image is from the site itself, which the policy allows.
    for (const [, srcset, src] of html.matchAll(
      /srcset="([^"]+)"|src="([^"]+)"/g,
    ))
      assert.match(srcset ?? src, /^\/email\/[a-z-]+\.jpg$/, name);
    // The phone layout, also where the viewport tag is ignored.
    assert.ok(
      html.includes("@media (max-width: 600px), (max-device-width: 600px)"),
      name,
    );
  }
  for (const name of ["band", "phone"])
    for (const scheme of ["light", "dark"]) {
      const file = new URL(
        `../public/email/seal-${name}-${scheme}.jpg`,
        import.meta.url,
      );
      assert.ok(readFileSync(file).length < 60_000, file.pathname);
    }
  assert.equal(
    PAGE_HEADERS["Content-Security-Policy"],
    "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  );
});

test("a link more than 7 days old doesn't confirm, and the daily run deletes what was left unconfirmed", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-01T10:00:00Z"),
  });
  const env = environment({ WAITLIST_LIMIT: standInLimit(100) });
  await send(env, entry);
  await send(env, { ...entry, email: "grace@example.com" });
  await confirmWith(env, tokenIn(env.EMAIL.sent[1]));
  t.mock.timers.tick(KEEP_UNCONFIRMED - 1);
  // Not yet.
  await worker.scheduled({}, env);
  assert.equal(env.WAITLIST.rows.size, 2);
  t.mock.timers.tick(2);
  const late = await confirmWith(env, tokenIn(env.EMAIL.sent[0]));
  assert.equal(late.status, 404);
  const lateText = await late.text();
  assert.match(lateText, /more than 7 days old/);
  assert.ok(lateText.includes('<a href="/">Open Faden</a>'));
  await worker.scheduled({}, env);
  assert.deepEqual([...env.WAITLIST.rows.keys()], ["grace@example.com"]);
  // Only in the site's own database.
  const other = environment({ WAITLIST: standInDatabase(["staging"]) });
  await send(environment(), entry);
  await worker.scheduled({}, other);
  assert.ok(!other.WAITLIST.statements.includes(SQL.forget));
  // With no database bound it does nothing.
  await worker.scheduled({}, environment({ WAITLIST: undefined }));
});

test("an email AhaSend doesn't take goes out later: the entry waits unconfirmed, and joining again sends it", async () => {
  const refusals = [
    { status: 429, body: { message: "Too many requests, rate limited." } },
    { status: 401, body: { message: "Invalid API key" } },
    {
      status: 403,
      body: { message: "Sending from domain 'fdn.md' is paused." },
    },
    { status: 500, body: { message: "Internal error" } },
    { status: 503, body: null },
    // Taken, but the recipient refused.
    {
      status: 202,
      body: {
        object: "list",
        data: [{ id: null, status: "error", error: "x" }],
      },
    },
  ];
  for (const refuse of refusals) {
    const env = environment({
      EMAIL: standInEmail(refuse),
      WAITLIST_LIMIT: standInLimit(100),
    });
    const failed = await send(env, entry);
    assert.equal(failed.status, 201, String(refuse.status));
    assert.deepEqual(await failed.json(), { status: "added", email: "later" });
    const row = env.WAITLIST.rows.get("ada@example.com");
    assert.equal(row.sent_at, null);
    assert.equal(row.confirmed_at, null);
    // Sending works again: the next join sends at once.
    env.EMAIL.refuse = undefined;
    assert.equal((await send(env, entry)).status, 201);
    assert.equal(env.EMAIL.sent.length, 1);
  }
  // No connection to AhaSend at all.
  const env = environment();
  const fetched = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  try {
    const later = await (await send(env, entry)).json();
    assert.equal(later.email, "later");
  } finally {
    globalThis.fetch = fetched;
  }
  // With no AhaSend secrets, or only one, nothing is stored.
  for (const more of [
    { EMAIL: undefined },
    { AHASEND_API_KEY: undefined },
    { AHASEND_ACCOUNT_ID: "" },
  ]) {
    const none = environment(more);
    const response = await send(none, entry);
    assert.equal(response.status, 503);
    assert.equal(none.WAITLIST.rows.size, 0);
    assert.deepEqual(none.WAITLIST.statements, []);
  }
});

test("an upper-case, spaced email is stored trimmed and in lower case", async () => {
  const env = environment();
  const response = await send(env, { ...entry, email: " Ada@EXAMPLE.com  " });
  assert.equal(response.status, 201);
  assert.deepEqual([...env.WAITLIST.rows.keys()], ["ada@example.com"]);
});

test("the hidden field filled in answers as if added and stores nothing", async () => {
  const env = environment();
  const response = await send(env, { ...entry, website: "https://spam.test" });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { status: "added" });
  assert.equal(env.WAITLIST.rows.size, 0);
  assert.deepEqual(env.WAITLIST.statements, []);
});

test("missing or invalid input answers 400 and stores nothing", async () => {
  const env = environment({ WAITLIST_LIMIT: standInLimit(100) });
  const cases = [
    "not json",
    "[]",
    "null",
    { ...entry, firstName: undefined },
    { ...entry, firstName: "   " },
    { ...entry, lastName: "" },
    { ...entry, lastName: 42 },
    { ...entry, firstName: "a".repeat(101) },
    { ...entry, email: undefined },
    { ...entry, email: "ada" },
    { ...entry, email: "ada@example" },
    { ...entry, email: "ada lovelace@example.com" },
    { ...entry, email: "ada@@example.com" },
    { ...entry, email: `${"a".repeat(243)}@example.com` },
    { ...entry, website: "x".repeat(5000) },
  ];
  for (const body of cases) {
    const response = await send(env, body);
    assert.equal(response.status, 400, JSON.stringify(body)?.slice(0, 80));
    assert.equal(typeof (await response.json()).error, "string");
  }
  assert.equal(env.WAITLIST.rows.size, 0);
  // The longest allowed: 100-character names, a 254-character email.
  const longest = await send(env, {
    ...entry,
    firstName: "a".repeat(100),
    email: `${"a".repeat(242)}@example.com`,
  });
  assert.equal(longest.status, 201);
});

test("a database that names another site, or none, is never written to", async () => {
  for (const [site, names] of [
    ["staging", ["live"]],
    ["live", ["staging"]],
    ["live", []],
    ["live", ["live", "staging"]],
    [undefined, ["live"]],
  ]) {
    const env = environment({ SITE: site, WAITLIST: standInDatabase(names) });
    const response = await send(env, entry);
    assert.equal(response.status, 503, `${site} with ${names}`);
    assert.equal(env.WAITLIST.rows.size, 0);
  }
  const staging = environment({
    SITE: "staging",
    WAITLIST: standInDatabase(["staging"]),
  });
  assert.equal((await send(staging, entry)).status, 201);
});

test("the 4 KB limit counts bytes, and a stated length over it is refused", async () => {
  const env = environment();
  // 2,000 three-byte characters: under 4,096 characters, over 4,096 bytes.
  const wide = await send(env, { ...entry, note: "界".repeat(2000) });
  assert.equal(wide.status, 400);
  // A stated length over the limit is refused before the body is read.
  const stated = await send(env, entry, {
    headers: { "Content-Length": "5000" },
  });
  assert.equal(stated.status, 400);
  assert.equal(env.WAITLIST.rows.size, 0);
  // Just under the limit in bytes is read.
  const fits = await send(env, { ...entry, note: "界".repeat(1300) });
  assert.equal(fits.status, 201);
});

test("too many requests from one address answer 429, before anything is read", async () => {
  const env = environment({ WAITLIST_LIMIT: standInLimit(2) });
  assert.equal((await send(env, entry)).status, 201);
  assert.equal(
    (await send(env, { ...entry, email: "b@example.com" })).status,
    201,
  );
  const third = await send(env, { ...entry, email: "c@example.com" });
  assert.equal(third.status, 429);
  assert.equal(typeof (await third.json()).error, "string");
  assert.equal(env.WAITLIST.rows.size, 2);
  // Another address has its own count.
  const other = await send(
    env,
    { ...entry, email: "d@example.com" },
    { headers: { "CF-Connecting-IP": "192.0.2.2" } },
  );
  assert.equal(other.status, 201);
});

test("with no database bound, or one that fails, the waitlist answers 503 and the app is still served", async () => {
  const none = environment({ WAITLIST: undefined });
  const response = await send(none, entry);
  assert.equal(response.status, 503);
  assert.equal(typeof (await response.json()).error, "string");
  // A database with no table yet.
  const broken = environment({
    WAITLIST: {
      prepare: () => ({
        all: async () => {
          throw new Error("D1_ERROR: no such table: site");
        },
        bind: () => ({
          run: async () => {
            throw new Error("D1_ERROR: no such table: waitlist");
          },
        }),
      }),
    },
  });
  const failed = await send(broken, entry);
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /no such table|ada/);
  // The rest of the Worker is as before.
  const page = await worker.fetch(new Request(`${SITE}/`), {
    ASSETS: {
      fetch: async () =>
        new Response("<!doctype html>", {
          headers: { "Content-Type": "text/html" },
        }),
    },
  });
  assert.equal(page.status, 200);
  assert.equal(await page.text(), "<!doctype html>");
  const local = environment({ WAITLIST: undefined, WAITLIST_LIMIT: undefined });
  assert.equal((await send(local, entry)).status, 503);
});

/** Asks GET /api/waitlist/status with a key. */
function ask(env, key, { origin = SITE, method = "GET", headers } = {}) {
  return worker.fetch(
    new Request(`${SITE}/api/waitlist/status`, {
      method,
      headers: {
        ...(origin && { Origin: origin }),
        ...(key !== undefined && { [KEY_HEADER]: key }),
        "CF-Connecting-IP": "192.0.2.1",
        ...headers,
      },
    }),
    env,
  );
}
const KEY_A = "a".repeat(43);
const KEY_B = "B-_".repeat(10);

test("each device's key asks whether its join is confirmed; only the keys' hashes are stored", async () => {
  const env = environment({ WAITLIST_LIMIT: standInLimit(100) });
  const said = async (key, options) => {
    const response = await ask(env, key, options);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    return [response.status, await response.json()];
  };
  assert.deepEqual(await said(KEY_A), [404, { status: "not-found" }]);
  // Device A joins.
  assert.equal((await send(env, { ...entry, key: KEY_A })).status, 201);
  const [stored] = env.WAITLIST.keys.values();
  assert.deepEqual([...env.WAITLIST.keys.keys()], [await hashOf(KEY_A)]);
  assert.equal(stored.email, "ada@example.com");
  assert.ok(
    !JSON.stringify([...env.WAITLIST.rows, ...env.WAITLIST.keys]).includes(
      KEY_A,
    ),
  );
  assert.deepEqual(await said(KEY_A), [200, { status: "pending" }]);
  // Device B joins with the same email (no new email within a day): both
  // keys ask.
  assert.equal(
    (await (await send(env, { ...entry, key: KEY_B })).json()).status,
    "sent-recently",
  );
  assert.deepEqual(await said(KEY_A), [200, { status: "pending" }]);
  assert.deepEqual(await said(KEY_B), [200, { status: "pending" }]);
  // Confirmed from the email: both devices hear it.
  const confirmed = await worker.fetch(
    new Request(
      `${SITE}/api/waitlist/confirm?token=${tokenIn(env.EMAIL.sent[0])}`,
    ),
    env,
  );
  assert.equal(confirmed.status, 200);
  assert.deepEqual(await said(KEY_A), [200, { status: "confirmed" }]);
  assert.deepEqual(await said(KEY_B), [200, { status: "confirmed" }]);
  // The desktop app asks across origins.
  const preflight = await ask(env, undefined, {
    origin: DESKTOP,
    method: "OPTIONS",
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), DESKTOP);
  assert.equal(preflight.headers.get("Access-Control-Allow-Methods"), "GET");
  assert.equal(
    preflight.headers.get("Access-Control-Allow-Headers"),
    KEY_HEADER,
  );
  const desktop = await ask(env, KEY_B, { origin: DESKTOP });
  assert.equal(desktop.headers.get("Access-Control-Allow-Origin"), DESKTOP);
  assert.deepEqual(await desktop.json(), { status: "confirmed" });
});

test("only the newest keys of an email are kept, and the daily run deletes them with their entry", async (t) => {
  const env = environment({ WAITLIST_LIMIT: standInLimit(100) });
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-01T10:00:00Z"),
  });
  const keyOf = (n) => `key-${n}`.padEnd(43, "x");
  for (let n = 0; n < KEYS_KEPT + 2; n++) {
    t.mock.timers.tick(1000);
    await send(env, { ...entry, key: keyOf(n) });
  }
  await send(env, { ...entry, email: "grace@example.com", key: KEY_B });
  assert.equal(env.WAITLIST.keys.size, KEYS_KEPT + 1);
  // The two oldest are gone; the newest ask.
  for (const n of [0, 1])
    assert.equal((await ask(env, keyOf(n))).status, 404, String(n));
  for (let n = 2; n < KEYS_KEPT + 2; n++)
    assert.equal((await ask(env, keyOf(n))).status, 200, String(n));
  // Grace confirms; Ada doesn't, and after 7 days her entry and keys go.
  const graceMail = env.EMAIL.sent.find((m) =>
    m.to.includes("grace@example.com"),
  );
  await worker.fetch(
    new Request(`${SITE}/api/waitlist/confirm?token=${tokenIn(graceMail)}`),
    env,
  );
  t.mock.timers.tick(KEEP_UNCONFIRMED + 1000);
  assert.equal(await forgetUnconfirmed(env), 1);
  // Keys and entry in one batch, keys first.
  assert.deepEqual(env.WAITLIST.batches.at(-1), [SQL.forgetKeys, SQL.forget]);
  assert.deepEqual(
    [...env.WAITLIST.keys.values()].map((k) => k.email),
    ["grace@example.com"],
  );
  assert.deepEqual(await (await ask(env, keyOf(6))).json(), {
    status: "not-found",
  });
  assert.deepEqual(await (await ask(env, KEY_B)).json(), {
    status: "confirmed",
  });
});

test("a key dropped after newer joins is not found, which the app reads as neutral, and joining again heals it", async () => {
  const env = environment({ WAITLIST_LIMIT: standInLimit(100) });
  // Device A joins, then KEYS_KEPT more joins of the same email.
  await send(env, { ...entry, key: KEY_A });
  for (let n = 0; n < KEYS_KEPT; n++)
    await send(env, { ...entry, key: `more-${n}`.padEnd(43, "x") });
  await worker.fetch(
    new Request(
      `${SITE}/api/waitlist/confirm?token=${tokenIn(env.EMAIL.sent[0])}`,
    ),
    env,
  );
  // Confirmed, yet A's key is gone: not found, which the app keeps as
  // "not-found" ("Your waitlist entry wasn’t found"), saying nothing of
  // the deadline.
  const asked = await ask(env, KEY_A);
  assert.equal(asked.status, 404);
  assert.equal(readStatus(asked.status, await asked.json()), "not-found");
  // "Send the email again" from A answers "already", which the app keeps
  // as confirmed.
  const again = await send(env, { ...entry, key: KEY_A });
  assert.deepEqual(await again.json(), { status: "already" });
});

test("asking about a join needs a whole key, in the header, from the app; it takes no email and is rate limited", async () => {
  const env = environment({ WAITLIST_LIMIT: standInLimit(100) });
  await send(env, { ...entry, key: KEY_A });
  for (const key of [undefined, "", "short", "a".repeat(21), "a+b".repeat(10)])
    assert.equal((await ask(env, key)).status, 400, String(key));
  // The key in the address isn't read.
  const inUrl = await worker.fetch(
    new Request(`${SITE}/api/waitlist/status?key=${KEY_A}`),
    env,
  );
  assert.equal(inUrl.status, 400);
  // An email is no way in.
  const byEmail = await worker.fetch(
    new Request(`${SITE}/api/waitlist/status?email=ada@example.com`),
    env,
  );
  assert.equal(byEmail.status, 400);
  // Another site's page, or another method.
  assert.equal(
    (await ask(env, KEY_A, { origin: "https://evil.example" })).status,
    403,
  );
  assert.equal(
    (await ask(env, undefined, { origin: SITE, method: "OPTIONS" })).status,
    403,
  );
  assert.equal((await ask(env, KEY_A, { method: "POST" })).status, 405);
  // A join with a key that isn't one is refused, and nothing stored.
  for (const key of ["", "short", 42, "a b".repeat(10)]) {
    const wrong = await send(env, {
      ...entry,
      email: "grace@example.com",
      key,
    });
    assert.equal(wrong.status, 400, String(key));
  }
  assert.ok(!env.WAITLIST.rows.has("grace@example.com"));
  // The join's limit: 5 a minute from one address, joins and questions
  // together.
  const limited = environment({ WAITLIST_LIMIT: standInLimit(2) });
  await send(limited, { ...entry, key: KEY_A });
  assert.equal((await ask(limited, KEY_A)).status, 200);
  const third = await ask(limited, KEY_A);
  assert.equal(third.status, 429);
  // No database, or one that fails: 503, which the app ignores.
  assert.equal(
    (await ask(environment({ WAITLIST: undefined }), KEY_A)).status,
    503,
  );
  env.WAITLIST.fail.add(SQL.status);
  assert.equal((await ask(env, KEY_A)).status, 503);
});

test("every other /api/* address keeps its 404", async () => {
  const env = environment();
  for (const address of [
    "/api",
    "/api/status",
    "/api/waitlist/x",
    "/api/Waitlist",
  ]) {
    const response = await worker.fetch(
      new Request(`${SITE}${address}`, { method: "POST", body: "{}" }),
      env,
    );
    assert.equal(response.status, 404, address);
  }
  assert.deepEqual(env.WAITLIST.statements, []);
});

test("the desktop app's page gets CORS: its preflight, its answers, and the app it came from", async () => {
  const env = environment();
  const preflight = await send(env, undefined, {
    origin: DESKTOP,
    method: "OPTIONS",
    headers: {
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), DESKTOP);
  assert.equal(preflight.headers.get("Access-Control-Allow-Methods"), "POST");
  assert.match(
    preflight.headers.get("Access-Control-Allow-Headers"),
    /content-type/i,
  );
  const added = await send(env, entry, { origin: DESKTOP });
  assert.equal(added.status, 201);
  assert.equal(added.headers.get("Access-Control-Allow-Origin"), DESKTOP);
  assert.equal(env.WAITLIST.rows.get("ada@example.com").source, "desktop");
  const again = await send(env, entry, { origin: DESKTOP });
  assert.equal(again.status, 200);
  assert.equal(again.headers.get("Access-Control-Allow-Origin"), DESKTOP);
  // The link goes to the web app's server the desktop app sent to.
  assert.match(
    env.EMAIL.sent[0].text,
    /https:\/\/writer\.fdn\.md\/api\/waitlist\/confirm\?token=/,
  );
  const invalid = await send(
    env,
    { ...entry, email: "x" },
    { origin: DESKTOP },
  );
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get("Access-Control-Allow-Origin"), DESKTOP);
});

test("pages on other sites are refused: no CORS, and nothing stored", async () => {
  const env = environment();
  for (const origin of [
    "https://evil.example",
    "http://writer.fdn.md",
    "https://staging.writer.fdn.md",
    "null",
    "faden://other",
  ]) {
    const preflight = await send(env, undefined, { origin, method: "OPTIONS" });
    assert.equal(preflight.status, 403, origin);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), null);
    const post = await send(env, entry, { origin });
    assert.equal(post.status, 403, origin);
    assert.equal(post.headers.get("Access-Control-Allow-Origin"), null);
  }
  assert.equal(env.WAITLIST.rows.size, 0);
  // The site's own page needs no CORS; a request with no Origin, not from a
  // page, goes through the same checks.
  assert.equal((await send(env, entry, { origin: null })).status, 201);
  // Only POST adds.
  const get = await send(env, undefined, { method: "GET" });
  assert.equal(get.status, 405);
});

test("the deploy binds each site's database only when WAITLIST_DATABASE_ID is set, and never prints it", () => {
  const unset = loadConfig().config;
  assert.equal(waitlistBinding(unset, "live", {}), false);
  assert.equal(unset.d1_databases, undefined);
  assert.equal(unset.env.staging.d1_databases, undefined);

  const live = loadConfig().config;
  assert.equal(
    waitlistBinding(live, "live", { WAITLIST_DATABASE_ID: ID }),
    true,
  );
  assert.deepEqual(live.d1_databases, [
    { binding: "WAITLIST", database_name: "faden-waitlist", database_id: ID },
  ]);
  assert.equal(live.env.staging.d1_databases, undefined);

  const staging = loadConfig().config;
  waitlistBinding(staging, "staging", { WAITLIST_DATABASE_ID: ID });
  assert.equal(staging.d1_databases, undefined);
  assert.deepEqual(staging.env.staging.d1_databases, [
    {
      binding: "WAITLIST",
      database_name: "faden-waitlist-staging",
      database_id: ID,
    },
  ]);

  const odd = "not-an-id-0000";
  assert.throws(
    () =>
      waitlistBinding(loadConfig().config, "live", {
        WAITLIST_DATABASE_ID: odd,
      }),
    (error) =>
      /isn't a database id/.test(error.message) && !error.message.includes(odd),
  );
});

test("the committed config names no database id, and each site has its own rate limiter", () => {
  const text = readFileSync(
    new URL("../wrangler.jsonc", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(text, /database_id|d1_databases"/);
  const { config } = loadConfig();
  const live = config.ratelimits.find((r) => r.name === "WAITLIST_LIMIT");
  const staging = config.env.staging.ratelimits.find(
    (r) => r.name === "WAITLIST_LIMIT",
  );
  assert.ok(live && staging);
  assert.notEqual(live.namespace_id, staging.namespace_id);
});
