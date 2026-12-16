// POST /api/waitlist: a writer joins the waitlist for the accounts and sync
// to come. Only a first name, a last name and an email are stored, with when
// and from which app (web or desktop); no IP address, no browser
// identification, never any writing. Nothing is sent to the writer.
//
// Answers: 201 {"status":"added"}, 200 {"status":"already"} (nothing is
// changed), 400 for missing or invalid input, 429 for too many requests and
// 503 when no database is bound (a local preview, or before one is set up).
//
// The desktop app's page is faden://app and sends here across origins, so
// that origin alone gets CORS headers. The web app sends from its own origin.
//
// Bindings (wrangler.jsonc; the database is added at deploy time, see
// docs/maintainers/deploying-web.md):
// - WAITLIST: the D1 database, with the table in cloudflare/migrations/.
// - WAITLIST_LIMIT: Cloudflare's rate limiter, keyed by the visitor's
//   address. It counts in Cloudflare's memory and keeps nothing.
// - SITE: "live" or "staging" (a var in wrangler.jsonc). The database names
//   the site it belongs to in its one-row table `site`, written once when it
//   is set up. Nothing is written unless the two match, so a database id
//   given to the wrong site answers 503 instead of mixing the lists.
export const DESKTOP_ORIGIN = "faden://app";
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

/** Reads the request's JSON object, or null. */
async function bodyOf(request) {
  try {
    // Counted in bytes: the stated length first, then what arrived.
    if (Number(request.headers.get("Content-Length")) > MAX_BODY) return null;
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > MAX_BODY) return null;
    const text = new TextDecoder().decode(bytes);
    const body = JSON.parse(text);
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
  if (!env.WAITLIST) return answer({ error: NOT_AVAILABLE }, 503, origin);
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
    // The database must be this site's.
    const { results } = await env.WAITLIST.prepare(
      "SELECT name FROM site",
    ).all();
    if (!env.SITE || results.length !== 1 || results[0].name !== env.SITE)
      return answer({ error: NOT_AVAILABLE }, 503, origin);
    const result = await env.WAITLIST.prepare(
      "INSERT INTO waitlist (email, first_name, last_name, added_at, source) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (email) DO NOTHING",
    )
      .bind(
        email,
        firstName,
        lastName,
        new Date().toISOString(),
        origin === DESKTOP_ORIGIN ? "desktop" : "web",
      )
      .run();
    return result.meta.changes > 0
      ? answer({ status: "added" }, 201, origin)
      : answer({ status: "already" }, 200, origin);
  } catch {
    // No tables yet, or the database can't be reached. Nothing about the
    // request is logged.
    return answer({ error: NOT_AVAILABLE }, 503, origin);
  }
}
