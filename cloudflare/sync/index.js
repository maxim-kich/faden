// /api/sync/*: the locked files of an account. Every device sends what it has
// changed and reads what the others have. Nothing in the app uses this yet.
//
// Everything is locked on the device (docs/development/encryption.md). The
// server knows an item by an id that says nothing, its size, its version and
// when it came. It never learns what an item is, and can open none.
//
// docs/maintainers/locked-files.md has every request, the numbers, the limits
// and the set-up.
//
// Bindings, besides those of the accounts (cloudflare/account/index.js), whose
// database this uses:
// - FILES: the bucket (R2) with the locked files. The deploy adds it from the
//   variable SYNC_BUCKET (scripts/wrangler.mjs, syncBinding). Its object
//   "site" says which site it belongs to.
// - SYNC_NETWORK, SYNC_LIMIT, SYNC_LIST: Cloudflare's rate limiters, the first
//   for each network and the others for each account. The last is for the list
//   of changes, which reads the most.
// - OPERATOR_EMAIL, a Worker secret: where the hourly run reports what is odd
//   (clean-up.js). Without it nobody is told.
// Without the bucket or what the accounts need everything answers 503. That is never
// to be taken for being signed out, or for a file that is gone.
import { answer, Refused, refuse } from "../account/answers.js";
import { sha256 } from "../account/hashes.js";
import { hexOf, networkOf } from "../account/input.js";
import { refuseClosed, refuseOthers } from "../account/site.js";
import { checkDevice, checkKeys, look, SQL } from "./check.js";
import { dayOf } from "./limits.js";
import { numberOf } from "./numbers.js";
import { deleteItem, nameVersions, readDeletion, readNames } from "./delete.js";
import { changes, item } from "./read.js";
import { readSave, save } from "./save.js";

const ROOT = "/api/sync";
export const isSyncPath = (path) =>
  path === ROOT || path.startsWith(`${ROOT}/`);

/** By the path, then the method: what does it, what reads the request, and
 *  which limit it counts for, if it isn't SYNC_LIMIT. */
const ROUTES = {
  "/changes": { GET: { run: changes, by: "SYNC_LIST" } },
  "/items/:id": {
    GET: { run: item },
    PUT: { run: save, reads: readSave },
  },
  "/items/:id/delete": {
    POST: { run: deleteItem, reads: readDeletion },
  },
  "/items/:id/versions": {
    POST: { run: nameVersions, reads: readNames },
  },
};

/** What every request says of the device it comes from. */
async function readDevice(request, after) {
  const { headers } = request;
  const [, token] =
    /^Bearer ([0-9a-f]{64})$/.exec(headers.get("Authorization") ?? "") ?? [];
  const set = hexOf(headers.get("Faden-Set"), 16);
  const proof = hexOf(headers.get("Faden-Proof"), 32);
  const said = headers.get("Faden-Restored");
  const restored = numberOf(said);
  const starts = after === 0 && said === null;
  if (!token || !set || !proof || (restored === null && !starts))
    refuse(400, "bad-request");
  const [tokenHash, proofHash] = await Promise.all([
    sha256(token),
    sha256(proof),
  ]);
  return { tokenHash, set, proofHash, restored, after };
}

/** Where in the list to go on from; an address of an item has nothing after
 *  its path. */
function readAfter(path, search) {
  if (path !== "/changes") return search ? refuse(400, "bad-request") : null;
  const [, after] = /^\?after=([0-9]+)$/.exec(search) ?? [];
  return numberOf(after) ?? refuse(400, "bad-request");
}

async function limit(limiter, key) {
  if (limiter && !(await limiter.limit({ key })).success)
    refuse(429, "too-many");
}

async function route(request, env, context, clock) {
  refuseOthers(request);
  const { pathname, search } = new URL(request.url);
  const asks = pathname.slice(ROOT.length);
  const [, id, more] = /^\/items\/([^/:]+)(\/[a-z]+)?$/.exec(asks) ?? [];
  const path = id ? `/items/:id${more ?? ""}` : asks;
  const methods = Object.hasOwn(ROUTES, path)
    ? ROUTES[path]
    : refuse(404, "not-found");
  if (!Object.hasOwn(methods, request.method)) refuse(405, "wrong-method");
  const { run, reads, by = "SYNC_LIMIT" } = methods[request.method];
  refuseClosed(env);
  if (!env.FILES) refuse(503, "not-available");
  await limit(env.SYNC_NETWORK, networkOf(request).near);

  const after = readAfter(path, search);
  if (id && !hexOf(id, 16)) refuse(400, "bad-request");
  const given = {
    ...(await readDevice(request, after)),
    sent: await reads?.(request, id),
  };
  /** The answer doesn't wait for `job`, but the Worker does. If it fails
   *  nobody is told, here or in a log. */
  const later = (job) =>
    context.waitUntil(
      Promise.resolve()
        .then(job)
        .catch(() => {}),
    );
  const now = clock();
  const asked = { env, request, now, clock, given, later };
  const seen = await look(asked, id ?? null);
  await checkDevice(asked, seen);
  await limit(env[by], seen.device.id);
  const today = dayOf(now);
  if (seen.device.seen_day < today)
    await env.ACCOUNTS.prepare(SQL.seen).bind(given.tokenHash, today).run();
  checkKeys(asked, seen);
  return await run(asked, seen, id);
}

export async function sync(request, env, context, clock = Date.now) {
  try {
    return await route(request, env, context, clock);
  } catch (error) {
    if (error instanceof Refused) {
      const { seconds } = error.more;
      return answer(
        { error: error.message, ...error.more },
        error.status,
        seconds && { "Retry-After": String(seconds) },
      );
    }
    // The database or the bucket can't be reached, or isn't set up.
    return answer({ error: "not-available" }, 503);
  }
}
