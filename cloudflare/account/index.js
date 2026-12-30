// /api/account/*: who somebody is. Accounts are by invitation; a writer signs
// in with a code sent by email. Nothing in the app uses this yet.
//
// A signed-in device has a random token and sends it in the Authorization
// header. There is no cookie. The database has the address of each account,
// its signed-in devices, its locked account key, the messages of a device
// being added and, as hashes only, codes, invitations, tokens and network
// addresses. Nothing about a request is logged.
//
// docs/maintainers/accounts.md has every request, the limits and the set-up.
//
// Bindings:
// - ACCOUNTS: the D1 database, with the tables in
//   cloudflare/migrations-accounts/. The deploy adds it from the variable
//   ACCOUNTS_DATABASE_ID (scripts/wrangler.mjs, accountsBinding).
// - ACCOUNT_SECRET, a Worker secret of at least 32 bytes: for the hashes.
// - OPERATOR_KEY, a Worker secret, 32 random bytes in hex: for invitations.
// - AHASEND_ACCOUNT_ID, AHASEND_API_KEY: for the emails (cloudflare/email.js).
// - SITE: "live" or "staging". The database has to name the same.
// - ACCOUNT_LIMIT: Cloudflare's rate limiter, before anything else.
// Without the database, the secret or a way to send emails, everything
// answers 503. That is never to be taken for being signed out.
import { bodyOf } from "../waitlist.js";
import { askToDelete, deleteWithCode } from "./delete.js";
import { listDevices, renameDevice, signOutDevice } from "./devices.js";
import { answer, done, Refused, refuse } from "./answers.js";
import { canMail } from "./emails.js";
import { networkOf } from "./input.js";
import { invite, withdraw } from "./invitations.js";
import { readAccount, writeKeys } from "./keys.js";
import {
  PAIRING_LASTS,
  passMessage,
  readPairing,
  SQL as PAIRING,
  startPairing,
  stopPairing,
  waitingPairing,
} from "./pairing.js";
import {
  askForCode,
  DAY,
  dayOf,
  INVITATION_LASTS,
  SIGNED_IN_DAYS,
  signIn,
  SQL,
} from "./sign-in.js";

const ROOT = "/api/account";
export const isAccountPath = (path) =>
  path === ROOT || path.startsWith(`${ROOT}/`);

/** The path after /api/account, then the method. What stands for ":id" and
 *  ":message" is passed on. */
const ROUTES = {
  "": { GET: readAccount },
  "/code": { POST: askForCode },
  "/sign-in": { POST: signIn },
  "/devices": { GET: listDevices },
  "/devices/:id": { PATCH: renameDevice, DELETE: signOutDevice },
  "/keys": { PUT: writeKeys },
  "/pairing": { GET: waitingPairing, POST: startPairing },
  "/pairing/:id": { GET: readPairing, DELETE: stopPairing },
  "/pairing/:id/:message": { PUT: passMessage },
  "/delete-code": { POST: askToDelete },
  "/delete": { POST: deleteWithCode },
  "/invitations": { POST: invite },
  "/invitations/:id": { DELETE: withdraw },
};

const enough = (secret) =>
  typeof secret === "string" && new TextEncoder().encode(secret).length >= 32;

async function ownDatabase(env) {
  const { results } = await env.ACCOUNTS.prepare("SELECT name FROM site").all();
  return Boolean(
    env.SITE && results.length === 1 && results[0].name === env.SITE,
  );
}

/** Only pages of this very site. A browser sends no Origin when a page reads
 *  from its own site, but says so in Sec-Fetch-Site. There are no CORS
 *  headers, so another page can't send the token or JSON at all. */
function fromElsewhere(request) {
  const origin = request.headers.get("Origin");
  const site = request.headers.get("Sec-Fetch-Site");
  return (
    (origin !== null && origin !== new URL(request.url).origin) ||
    (site !== null && site !== "same-origin")
  );
}

async function route(request, env, context, now) {
  if (fromElsewhere(request)) refuse(403, "wrong-site");
  const path = new URL(request.url).pathname.slice(ROOT.length);
  const [, folder, id, message] =
    /^((?:\/[a-z-]+)?)(?:\/([^/:]+)(?:\/([^/:]+))?)?$/.exec(path) ?? [];
  const name = `${folder}${id ? "/:id" : ""}${message ? "/:message" : ""}`;
  const methods = Object.hasOwn(ROUTES, name)
    ? ROUTES[name]
    : refuse(404, "not-found");
  if (!Object.hasOwn(methods, request.method)) refuse(405, "wrong-method");
  if (!env.ACCOUNTS || !enough(env.ACCOUNT_SECRET) || !canMail(env))
    refuse(503, "not-available");
  if (env.ACCOUNT_LIMIT) {
    const { success } = await env.ACCOUNT_LIMIT.limit({
      key: networkOf(request).near,
    });
    if (!success) refuse(429, "too-many");
  }
  let body = null;
  if (["POST", "PUT", "PATCH"].includes(request.method)) {
    if (
      !/^application\/json\b/i.test(request.headers.get("Content-Type") ?? "")
    )
      refuse(400, "bad-request");
    body = (await bodyOf(request)) ?? refuse(400, "bad-request");
  }
  if (!(await ownDatabase(env))) refuse(503, "not-available");
  /** Starts `job`, and the answer doesn't wait for it. If it fails nobody is
   *  told, here or in a log. */
  const later = (job) =>
    context.waitUntil(
      Promise.resolve()
        .then(job)
        .catch(() => {}),
    );
  const given = { env, request, body, now, later };
  return (await methods[request.method](given, id, message)) ?? done();
}

export async function account(request, env, context, now = Date.now()) {
  try {
    return await route(request, env, context, now);
  } catch (error) {
    if (error instanceof Refused)
      return answer({ error: error.message, ...error.more }, error.status);
    // The database can't be reached, or has no tables yet.
    return answer({ error: "not-available" }, 503);
  }
}

/** In every scheduled run: deletes what is over. Each stopped counting on
 *  time; only its row stays until here. */
export async function forgetOver(env, now = Date.now()) {
  if (!env.ACCOUNTS || !(await ownDatabase(env))) return;
  const db = env.ACCOUNTS;
  await db.batch([
    db.prepare(SQL.forgetAttempts).bind(now - DAY),
    db.prepare(SQL.forgetInvitations).bind(now - INVITATION_LASTS),
    db.prepare(PAIRING.forget).bind(now - PAIRING_LASTS),
    db.prepare(SQL.forgetSessions).bind(dayOf(now) - SIGNED_IN_DAYS),
  ]);
}
