// POST /api/waitlist: a writer joins the waitlist for the accounts and sync
// to come. Only a first name, a last name and an email are stored, with when
// and from which app (web or desktop); no IP address, no browser
// identification, never any writing.
//
// Joining stores the entry unconfirmed and sends one email with a link to
// /api/waitlist/confirm (cloudflare/email.js). Only a hash of the link's
// token is stored, in waitlist_token. Opening the link confirms and shows
// the page that says so (cloudflare/confirm-page.js). Each link is valid
// for 7 days, and a newer one doesn't stop an older one. Every day the
// Worker's scheduled run deletes the entries left unconfirmed for 7 days
// since their latest join (forgetUnconfirmed).
//
// The app sends a random key with the join (`key`, base64url) and keeps it.
// Only the key's SHA-256 is stored, one row per join in waitlist_key, the
// newest 5 for each email; they are deleted with the entry. With the key in
// a header, GET
// /api/waitlist/status answers whether that entry is confirmed (status).
// It never takes an email, so nobody can ask about someone else's.
//
// Answers to joining: 201 {"status":"added"} for a new or still unconfirmed
// email whose email was sent, 200 {"status":"sent-recently"} for an
// unconfirmed one emailed less than 24 hours ago (nothing is sent), 200
// {"status":"already"} for a confirmed one (nothing is changed), 400 for
// missing or invalid input, 429 for too many requests and 503 when no
// database is bound (a local preview, or before one is set up) or the email
// couldn't be sent.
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
const TOKEN = /^[0-9a-f]{64}$/;
/** The app's key: at least 128 random bits, in base64url. */
const KEY = /^[A-Za-z0-9_-]{22,128}$/;
export const KEY_HEADER = "X-Waitlist-Key";
/** How many keys of one email are kept: the newest. */
export const KEYS_KEPT = 5;

// Every statement the waitlist runs (the unit tests' stand-in database
// answers these).
export const SQL = {
  site: "SELECT name FROM site",
  // Each join of an unconfirmed email sets its names, app and time afresh:
  // added_at is the latest join, from which the 7 days count. A confirmed
  // entry is never changed.
  join: "INSERT INTO waitlist (email, first_name, last_name, added_at, source) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (email) DO UPDATE SET first_name = excluded.first_name, last_name = excluded.last_name, added_at = excluded.added_at, source = excluded.source WHERE waitlist.confirmed_at IS NULL",
  find: "SELECT confirmed_at, sent_at FROM waitlist WHERE email = ?1",
  // Each join's key, so every device that joined can ask; only the newest
  // KEYS_KEPT of an email are kept.
  addKey:
    "INSERT OR IGNORE INTO waitlist_key (key_hash, email, created_at) VALUES (?1, ?2, ?3)",
  trimKeys:
    "DELETE FROM waitlist_key WHERE email = ?1 AND key_hash NOT IN (SELECT key_hash FROM waitlist_key WHERE email = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ?2)",
  status:
    "SELECT waitlist.confirmed_at FROM waitlist_key JOIN waitlist ON waitlist.email = waitlist_key.email WHERE waitlist_key.key_hash = ?1",
  // Every link has its own token; any one younger than 7 days confirms.
  addToken:
    "INSERT INTO waitlist_token (token_hash, email, created_at) VALUES (?1, ?2, ?3)",
  dropToken: "DELETE FROM waitlist_token WHERE token_hash = ?1",
  // When an email was last taken by AhaSend.
  sent: "UPDATE waitlist SET sent_at = ?1 WHERE email = ?2",
  byToken: "SELECT email, created_at FROM waitlist_token WHERE token_hash = ?1",
  confirm:
    "UPDATE waitlist SET confirmed_at = ?1 WHERE email = ?2 AND confirmed_at IS NULL",
  forgetTokens: "DELETE FROM waitlist_token WHERE created_at < ?1",
  // The keys go with their entry, in one batch (one transaction), keys
  // first: a join in between can't keep an old key.
  forgetKeys:
    "DELETE FROM waitlist_key WHERE email IN (SELECT email FROM waitlist WHERE confirmed_at IS NULL AND added_at < ?1)",
  forget: "DELETE FROM waitlist WHERE confirmed_at IS NULL AND added_at < ?1",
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

/** The request's body as text, or null when it is over 4 KB. */
async function textOf(request) {
  // Counted in bytes: the stated length first, then what arrived.
  if (Number(request.headers.get("Content-Length")) > MAX_BODY) return null;
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_BODY) return null;
  return new TextDecoder().decode(bytes);
}

/** Reads the request's JSON object, or null. */
async function bodyOf(request) {
  try {
    const body = JSON.parse(await textOf(request));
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
    // Two joins at once may both get here: two emails, both links work.
    const token = newToken();
    const hash = await hashOf(token);
    await db.prepare(SQL.addToken).bind(hash, email, at).run();
    const link = `${own}/api/waitlist/confirm?token=${token}`;
    try {
      await sendEmail(env, { to: email, ...confirmationEmail(link) });
    } catch {
      // Not sent (too many requests, or no credits left, say). Joining
      // again sends at once; untouched, the entry is deleted after 7 days.
      await db
        .prepare(SQL.dropToken)
        .bind(hash)
        .run()
        .catch(() => {});
      return answer(
        { error: "Faden couldn't send the email just now. Try again later." },
        503,
        origin,
      );
    }
    // Sent, and its link works. Should this fail, the next join only sends
    // another.
    await db
      .prepare(SQL.sent)
      .bind(at, email)
      .run()
      .catch(() => {});
    return answer({ status: "added" }, 201, origin);
  } catch {
    // No tables yet, or the database can't be reached. Nothing about the
    // request is logged.
    return answer({ error: NOT_AVAILABLE }, 503, origin);
  }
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

/** The daily scheduled run: deletes the tokens older than 7 days, and the
 *  entries left unconfirmed for more than 7 days since their latest join
 *  (whose tokens are all older still). Only in this site's own database. */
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
