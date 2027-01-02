// POST /api/waitlist: a writer joins the waitlist for the accounts and sync
// to come. Only a first name, a last name and an email are stored, with when
// and from which app (web or desktop); no IP address, no browser
// identification, never any writing.
//
// Joining stores the entry unconfirmed and sends one email with a link to
// /api/waitlist/confirm (cloudflare/email.js). Only a hash of the link's
// token is stored, in waitlist_token. Opening the link confirms and shows
// the page that says so (cloudflare/confirm-page.js). Each link is valid
// for 7 days, and a newer one doesn't stop an older one. The site sends only
// so many emails a day (EMAILS_AT_MOST). Past that, or when one can't be
// sent, the entry waits: unconfirmed, with no sent_at. Every hour the
// Worker's scheduled run deletes the entries left unconfirmed for 7 days
// since their latest join and email (forgetUnconfirmed), then sends to those
// waiting, oldest first (sendWaiting).
//
// The app sends a random key with the join (`key`, base64url) and keeps it.
// Only the key's SHA-256 is stored, one row per join in waitlist_key, the
// newest 5 for each email; they are deleted with the entry. With the key in
// a header, GET
// /api/waitlist/status answers whether that entry is confirmed (status).
// It never takes an email, so nobody can ask about someone else's.
//
// Answers to joining: 201 {"status":"added"} for a new or still unconfirmed
// email whose email was sent, the same with "email":"later" if it waits (an
// older app reads that as added), 200 {"status":"sent-recently"} for an
// unconfirmed one emailed less than 24 hours ago (nothing is sent), 200
// {"status":"already"} for a confirmed one (nothing is changed), 400 for
// missing or invalid input, 429 for too many requests and 503 when no
// database is bound (a local preview, or before one is set up).
//
// The desktop app's page is faden://app and sends here across origins, so
// that origin alone gets CORS headers. The web app sends from its own origin.
//
// Bindings (wrangler.jsonc; the database is added at deploy time, see
// docs/maintainers/deploying-web.md):
// - WAITLIST: the D1 database, with the table in cloudflare/migrations/.
// - WAITLIST_LIMIT: Cloudflare's rate limiter, keyed by the visitor's
//   address. It counts in Cloudflare's memory and keeps nothing.
// - AHASEND_ACCOUNT_ID, AHASEND_API_KEY: Worker secrets, for sending the
//   confirmation email (cloudflare/email.js). Without them, as without a
//   database, joining answers 503 and nothing is stored.
// - SITE: "live" or "staging" (a var in wrangler.jsonc). The database names
//   the site it belongs to in its one-row table `site`, written once when it
//   is set up. Nothing is written unless the two match, so a database id
//   given to the wrong site answers 503 instead of mixing the lists.
import { PAGE_HEADERS, resultPage } from "./confirm-page.js";
import { canSend, confirmationEmail, sendEmail } from "./email.js";

export const DESKTOP_ORIGIN = "faden://app";
/** How long a link is valid, and an unconfirmed entry kept. */
export const KEEP_UNCONFIRMED = 7 * 24 * 60 * 60 * 1000;
/** The least time between two emails to one unconfirmed address. */
export const RESEND_AFTER = 24 * 60 * 60 * 1000;
/** How many emails the site sends in any EMAILS_WITHIN, to everyone together. */
export const EMAILS_AT_MOST = 20;
export const EMAILS_WITHIN = 24 * 60 * 60 * 1000;
/** How many of those waiting one hourly run tries: more than it may send, so
 *  that an address AhaSend refuses doesn't hold up the ones behind it. */
const TRIED_AT_ONCE = 40;
/** Where the links go when no request says: in the hourly run. */
const SITES = {
  live: "https://writer.fdn.md",
  staging: "https://staging.writer.fdn.md",
};
const TOKEN = /^[0-9a-f]{64}$/;
/** The app's key: at least 128 random bits, in base64url. */
const KEY = /^[A-Za-z0-9_-]{22,128}$/;
export const KEY_HEADER = "X-Waitlist-Key";
/** How many keys of one email are kept: the newest. */
export const KEYS_KEPT = 5;

/** Adds a token for an unconfirmed entry whose last email, if any, was sent
 *  at ?5 or before, while fewer than ?6 were made since ?4. `reserved`: how
 *  many of those are kept for others. */
const addToken = (reserved) =>
  `INSERT INTO waitlist_token (token_hash, email, created_at) SELECT ?1, entry.email, ?3 FROM waitlist AS entry WHERE entry.email = ?2 AND entry.confirmed_at IS NULL AND (entry.sent_at IS NULL OR entry.sent_at <= ?5) AND (SELECT COUNT(*) FROM waitlist_token WHERE created_at > ?4) + ${reserved} < ?6`;

// Every statement the waitlist runs (the unit tests' stand-in database
// answers these).
export const SQL = {
  site: "SELECT name FROM site",
  // Each join of an unconfirmed email sets its names, app and time afresh:
  // added_at is the latest join, from which the 7 days count. A confirmed
  // entry is never changed.
  join: "INSERT INTO waitlist (email, first_name, last_name, added_at, source) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (email) DO UPDATE SET first_name = excluded.first_name, last_name = excluded.last_name, added_at = excluded.added_at, source = excluded.source WHERE waitlist.confirmed_at IS NULL",
  find: "SELECT confirmed_at, sent_at FROM waitlist WHERE email = ?1",
  // For an account with this address (cloudflare/account/name.js).
  name: "SELECT first_name, last_name FROM waitlist WHERE email = ?1 AND confirmed_at IS NOT NULL",
  // Each join's key, so every device that joined can ask; only the newest
  // KEYS_KEPT of an email are kept.
  addKey:
    "INSERT OR IGNORE INTO waitlist_key (key_hash, email, created_at) VALUES (?1, ?2, ?3)",
  trimKeys:
    "DELETE FROM waitlist_key WHERE email = ?1 AND key_hash NOT IN (SELECT key_hash FROM waitlist_key WHERE email = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ?2)",
  status:
    "SELECT waitlist.confirmed_at FROM waitlist_key JOIN waitlist ON waitlist.email = waitlist_key.email WHERE waitlist_key.key_hash = ?1",
  // Every link has its own token; any one younger than 7 days confirms.
  // Added only if the entry is due an email and the site may still send one:
  // checked by the statement that adds it, so two at once never send twice or
  // past the limit. A join leaves room for those who have waited longer; the
  // hourly run, which sends to them, doesn't.
  addToken: addToken(
    "(SELECT COUNT(*) FROM waitlist WHERE confirmed_at IS NULL AND sent_at IS NULL AND rowid < entry.rowid)",
  ),
  addTokenWaiting: addToken("0"),
  // In one transaction with either, and only if that added the token: from
  // here on the entry counts as sent, and nobody else sends to it.
  sent: "UPDATE waitlist SET sent_at = ?1 WHERE email = ?2 AND EXISTS (SELECT 1 FROM waitlist_token WHERE token_hash = ?3)",
  // It couldn't be sent after all: the entry waits.
  notSent:
    "UPDATE waitlist SET sent_at = NULL WHERE email = ?1 AND sent_at = ?2",
  // Joined again, long enough after the last email, but there is no room.
  wait: "UPDATE waitlist SET sent_at = NULL WHERE email = ?1 AND confirmed_at IS NULL AND sent_at <= ?2",
  // By rowid: in the order they first joined. Joining again keeps the row.
  waiting:
    "SELECT email FROM waitlist WHERE confirmed_at IS NULL AND sent_at IS NULL AND added_at >= ?1 ORDER BY rowid LIMIT ?2",
  dropToken: "DELETE FROM waitlist_token WHERE token_hash = ?1",
  byToken: "SELECT email, created_at FROM waitlist_token WHERE token_hash = ?1",
  confirm:
    "UPDATE waitlist SET confirmed_at = ?1 WHERE email = ?2 AND confirmed_at IS NULL",
  forgetTokens: "DELETE FROM waitlist_token WHERE created_at < ?1",
  // The keys go with their entry, in one batch (one transaction), keys
  // first: a join in between can't keep an old key.
  forgetKeys:
    "DELETE FROM waitlist_key WHERE email IN (SELECT email FROM waitlist WHERE confirmed_at IS NULL AND added_at < ?1 AND (sent_at IS NULL OR sent_at < ?1))",
  // An email that went out late still has its 7 days.
  forget:
    "DELETE FROM waitlist WHERE confirmed_at IS NULL AND added_at < ?1 AND (sent_at IS NULL OR sent_at < ?1)",
};
const MAX_BODY = 4096;
const MAX_NAME = 100;
const MAX_EMAIL = 254;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const NOT_AVAILABLE = "The waitlist isn't available right now.";

const headersFor = (origin) => ({
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  Vary: "Origin",
  ...(origin === DESKTOP_ORIGIN && {
    "Access-Control-Allow-Origin": DESKTOP_ORIGIN,
  }),
});

const answer = (body, status, origin, more = {}) =>
  Response.json(body, {
    status,
    headers: { ...headersFor(origin), ...more },
  });

/** A trimmed name of 1 to 100 characters, or null. */
const nameOf = (value) => {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name.length >= 1 && name.length <= MAX_NAME ? name : null;
};

/** A trimmed, lower-case email of a plain shape, or null. */
const emailOf = (value) => {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= MAX_EMAIL && EMAIL.test(email) ? email : null;
};

/** The request's body as text, or null when it has more bytes than `most`. */
async function textOf(request, most) {
  // Counted in bytes: the stated length first, then what arrived.
  if (Number(request.headers.get("Content-Length")) > most) return null;
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > most) return null;
  return new TextDecoder().decode(bytes);
}

/** Reads the request's JSON object, or null. */
export async function bodyOf(request, most = MAX_BODY) {
  try {
    const body = JSON.parse(await textOf(request, most));
    return body && typeof body === "object" && !Array.isArray(body)
      ? body
      : null;
  } catch {
    return null;
  }
}

export async function waitlist(request, env) {
  const origin = request.headers.get("Origin");
  const own = new URL(request.url).origin;
  // A browser page on another site may not use the waitlist. Requests with
  // no Origin (not from a browser page) go on to the same checks.
  const allowed = !origin || origin === own || origin === DESKTOP_ORIGIN;
  if (request.method === "OPTIONS") {
    if (origin !== DESKTOP_ORIGIN)
      return new Response(null, { status: 403, headers: headersFor(null) });
    return new Response(null, {
      status: 204,
      headers: {
        ...headersFor(origin),
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  if (request.method !== "POST")
    return answer({ error: "Use POST." }, 405, origin, {
      Allow: "POST, OPTIONS",
    });
  if (!allowed)
    return answer({ error: "Not allowed from this page." }, 403, null);
  if (!env.WAITLIST || !canSend(env))
    return answer({ error: NOT_AVAILABLE }, 503, origin);
  try {
    if (env.WAITLIST_LIMIT) {
      const key = request.headers.get("CF-Connecting-IP") ?? "unknown";
      const { success } = await env.WAITLIST_LIMIT.limit({ key });
      if (!success)
        return answer(
          { error: "Too many requests. Try again in a minute." },
          429,
          origin,
        );
    }
    const body = await bodyOf(request);
    if (!body) return answer({ error: "Send a JSON object." }, 400, origin);
    // The hidden field people leave empty: answer as if added, keep nothing.
    if (typeof body.website === "string" && body.website.trim() !== "")
      return answer({ status: "added" }, 201, origin);
    const firstName = nameOf(body.firstName);
    const lastName = nameOf(body.lastName);
    const email = emailOf(body.email);
    if (!firstName || !lastName)
      return answer(
        { error: "First and last name: 1 to 100 characters each." },
        400,
        origin,
      );
    if (!email)
      return answer({ error: "That email address looks wrong." }, 400, origin);
    // Older apps send no key; their entries can't be asked about.
    if (
      body.key !== undefined &&
      !(typeof body.key === "string" && KEY.test(body.key))
    )
      return answer({ error: "That key looks wrong." }, 400, origin);
    if (!(await ownDatabase(env)))
      return answer({ error: NOT_AVAILABLE }, 503, origin);
    const db = env.WAITLIST;
    const now = Date.now();
    const at = new Date(now).toISOString();
    await db
      .prepare(SQL.join)
      .bind(
        email,
        firstName,
        lastName,
        at,
        origin === DESKTOP_ORIGIN ? "desktop" : "web",
      )
      .run();
    if (body.key) {
      await db
        .prepare(SQL.addKey)
        .bind(await hashOf(body.key), email, at)
        .run();
      await db.prepare(SQL.trimKeys).bind(email, KEYS_KEPT).run();
    }
    const known = await db.prepare(SQL.find).bind(email).first();
    if (known?.confirmed_at) return answer({ status: "already" }, 200, origin);
    // An email went out less than a day ago: its link still works, and no
    // new one is sent.
    if (known?.sent_at && Date.parse(known.sent_at) > now - RESEND_AFTER)
      return answer({ status: "sent-recently" }, 200, origin);
    if ((await sendLink(env, email, own, now)) === "sent")
      return answer({ status: "added" }, 201, origin);
    // Another join at the same moment may have sent it, or its link may be
    // confirmed by now.
    const then = await db.prepare(SQL.find).bind(email).first();
    if (then?.confirmed_at) return answer({ status: "already" }, 200, origin);
    if (then?.sent_at && Date.parse(then.sent_at) > now - RESEND_AFTER)
      return answer({ status: "sent-recently" }, 200, origin);
    await db
      .prepare(SQL.wait)
      .bind(email, new Date(now - RESEND_AFTER).toISOString())
      .run();
    return answer({ status: "added", email: "later" }, 201, origin);
  } catch {
    // No tables yet, or the database can't be reached. Nothing about the
    // request is logged.
    return answer({ error: NOT_AVAILABLE }, 503, origin);
  }
}

/**
 * Sends the entry a new link, if it is due one and the site may still send:
 * "sent", "no" (nothing changed), or "failed" (AhaSend didn't take it; the
 * entry waits). `waiting`: it is that entry's turn.
 */
async function sendLink(env, email, site, now, waiting = false) {
  const db = env.WAITLIST;
  const at = new Date(now).toISOString();
  const token = newToken();
  const hash = await hashOf(token);
  const [added] = await db.batch([
    db
      .prepare(waiting ? SQL.addTokenWaiting : SQL.addToken)
      .bind(
        hash,
        email,
        at,
        new Date(now - EMAILS_WITHIN).toISOString(),
        new Date(now - RESEND_AFTER).toISOString(),
        EMAILS_AT_MOST,
      ),
    db.prepare(SQL.sent).bind(at, email, hash),
  ]);
  if (added.meta.changes === 0) return "no";
  try {
    const link = `${site}/api/waitlist/confirm?token=${token}`;
    await sendEmail(env, { to: email, ...confirmationEmail(link) });
    return "sent";
  } catch {
    // Too many requests, no credits left, an address it refuses. If this
    // fails too, the entry counts as sent, and can join again after a day.
    await db
      .batch([
        db.prepare(SQL.dropToken).bind(hash),
        db.prepare(SQL.notSent).bind(email, at),
      ])
      .catch(() => {});
    return "failed";
  }
}

/** The hourly run: sends to the entries that wait, the oldest first, as far
 *  as the day's limit allows. Sending can take a while, so each reads the
 *  clock for itself. Returns how many were sent. */
export async function sendWaiting(env, clock = Date.now) {
  const site = SITES[env.SITE];
  if (!env.WAITLIST || !canSend(env) || !site || !(await ownDatabase(env)))
    return 0;
  const { results } = await env.WAITLIST.prepare(SQL.waiting)
    .bind(new Date(clock() - KEEP_UNCONFIRMED).toISOString(), TRIED_AT_ONCE)
    .all();
  let sent = 0;
  for (const { email } of results) {
    const outcome = await sendLink(env, email, site, clock(), true);
    // No room left. (Or this one joined again just now; the rest follow in
    // an hour.)
    if (outcome === "no") break;
    if (outcome === "sent") sent++;
  }
  return sent;
}

/** The name of the confirmed entry with this address, or null. */
export async function confirmedName(env, email) {
  if (!env.WAITLIST || !(await ownDatabase(env))) return null;
  const row = await env.WAITLIST.prepare(SQL.name).bind(email).first();
  const firstName = nameOf(row?.first_name);
  const lastName = nameOf(row?.last_name);
  return firstName && lastName ? { firstName, lastName } : null;
}

/** Whether the bound database names this site (see the top of this file). */
async function ownDatabase(env) {
  const { results } = await env.WAITLIST.prepare(SQL.site).all();
  return Boolean(
    env.SITE && results.length === 1 && results[0].name === env.SITE,
  );
}

const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

/** 32 random bytes, as 64 hex digits. */
const newToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));

/** The SHA-256 of a token, as stored. */
export const hashOf = async (token) =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));

/** GET /api/waitlist/status, with the app's key in the X-Waitlist-Key
 *  header: 200 {"status":"confirmed"} or {"status":"pending"} for the entry
 *  that key joined, 404 {"status":"not-found"} when there is none (deleted
 *  after 7 days unconfirmed, with its keys), 400 for a missing key, 429 for
 *  too many requests (the join's limit), 503 when the database can't
 *  answer.
 *
 *  Anyone may join with someone else's pending email and their own key,
 *  then ask here when it is confirmed. That tells them nothing new: joining
 *  again already answers "already" once an email is confirmed, under the
 *  same limit. */
export async function status(request, env) {
  const origin = request.headers.get("Origin");
  const own = new URL(request.url).origin;
  if (request.method === "OPTIONS") {
    if (origin !== DESKTOP_ORIGIN)
      return new Response(null, { status: 403, headers: headersFor(null) });
    return new Response(null, {
      status: 204,
      headers: {
        ...headersFor(origin),
        "Access-Control-Allow-Methods": "GET",
        "Access-Control-Allow-Headers": KEY_HEADER,
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  if (request.method !== "GET")
    return answer({ error: "Use GET." }, 405, origin, {
      Allow: "GET, OPTIONS",
    });
  if (origin && origin !== own && origin !== DESKTOP_ORIGIN)
    return answer({ error: "Not allowed from this page." }, 403, null);
  if (!env.WAITLIST) return answer({ error: NOT_AVAILABLE }, 503, origin);
  try {
    if (env.WAITLIST_LIMIT) {
      const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
      const { success } = await env.WAITLIST_LIMIT.limit({ key: ip });
      if (!success)
        return answer(
          { error: "Too many requests. Try again in a minute." },
          429,
          origin,
        );
    }
    const key = request.headers.get(KEY_HEADER) ?? "";
    if (!KEY.test(key)) return answer({ error: "Send the key." }, 400, origin);
    if (!(await ownDatabase(env)))
      return answer({ error: NOT_AVAILABLE }, 503, origin);
    const row = await env.WAITLIST.prepare(SQL.status)
      .bind(await hashOf(key))
      .first();
    if (!row) return answer({ status: "not-found" }, 404, origin);
    return answer(
      { status: row.confirmed_at ? "confirmed" : "pending" },
      200,
      origin,
    );
  } catch {
    return answer({ error: NOT_AVAILABLE }, 503, origin);
  }
}

const pageAnswer = (html, status) =>
  new Response(html, { status, headers: PAGE_HEADERS });

/** GET /api/waitlist/confirm: opening the link confirms, and the page says
 *  so. It says nothing about an entry beyond what the token's owner knows. */
export async function confirm(request, env) {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response("Use GET.", {
      status: 405,
      headers: { ...PAGE_HEADERS, Allow: "GET, HEAD" },
    });
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (!TOKEN.test(token)) return pageAnswer(resultPage("invalid"), 404);
  if (!env.WAITLIST) return pageAnswer(resultPage("busy"), 503);
  try {
    if (env.WAITLIST_LIMIT) {
      const key = request.headers.get("CF-Connecting-IP") ?? "unknown";
      const { success } = await env.WAITLIST_LIMIT.limit({ key });
      if (!success) return pageAnswer(resultPage("busy"), 429);
    }
    if (!(await ownDatabase(env))) return pageAnswer(resultPage("busy"), 503);
    const hash = await hashOf(token);
    const db = env.WAITLIST;
    const row = await db.prepare(SQL.byToken).bind(hash).first();
    const now = Date.now();
    if (!row || Date.parse(row.created_at) < now - KEEP_UNCONFIRMED)
      return pageAnswer(resultPage("invalid"), 404);
    // A mail scanner opening the link confirms too; accepted, as the link
    // only ever reached that inbox.
    const done = await db
      .prepare(SQL.confirm)
      .bind(new Date(now).toISOString(), row.email)
      .run();
    if (done.meta.changes > 0) return pageAnswer(resultPage("confirmed"), 200);
    // Confirmed before, by this link or another; or deleted by the daily
    // run just now, as the link ran out.
    const entry = await db.prepare(SQL.find).bind(row.email).first();
    return entry?.confirmed_at
      ? pageAnswer(resultPage("already"), 200)
      : pageAnswer(resultPage("invalid"), 404);
  } catch {
    return pageAnswer(resultPage("busy"), 503);
  }
}

/** In every scheduled run: deletes the tokens older than 7 days, and the
 *  entries left unconfirmed for more than 7 days since their latest join and
 *  their latest email (whose tokens are all older still). Only in this site's own database. */
export async function forgetUnconfirmed(env, now = Date.now()) {
  if (!env.WAITLIST || !(await ownDatabase(env))) return 0;
  const before = new Date(now - KEEP_UNCONFIRMED).toISOString();
  await env.WAITLIST.prepare(SQL.forgetTokens).bind(before).run();
  const [, result] = await env.WAITLIST.batch([
    env.WAITLIST.prepare(SQL.forgetKeys).bind(before),
    env.WAITLIST.prepare(SQL.forget).bind(before),
  ]);
  return result.meta.changes;
}
