// PUT /api/sync/items/{id}: a new version of an item, or a new item.
//
// First the file goes to the bucket under a name nobody has used, then the
// database decides (statements.js). So the row never names a file that isn't
// there, and nothing is written over: a replaced file stays for some days.
import { answer, refuse } from "../account/answers.js";
import { randomHex } from "../account/hashes.js";
import { hexOf } from "../account/input.js";
import { SIGNED_IN_DAYS } from "../account/sign-in.js";
import { checkDevice, checkKeys, checkSave, isNamed, look } from "./check.js";
import { dayOf, LEAST, MOST, SPACE } from "./limits.js";
import { numberOf } from "./numbers.js";
import { SQL } from "./statements.js";

/** The file of one save. */
export const fileOf = (account, item, save) =>
  `files/${account}/${item}/${save}`;

/** What the headers say of it. A length that is missing is told later. */
export function readSave({ headers }) {
  const length = headers.get("Content-Length");
  const size = length === null ? null : numberOf(length);
  const base = numberOf(headers.get("Faden-Base"));
  const version = numberOf(headers.get("Faden-Version"));
  const key = hexOf(headers.get("Faden-Key"), 61);
  const sum = hexOf(headers.get("Faden-Sum"), 32);
  if (
    base === null ||
    version === null ||
    (length !== null && size === null) ||
    !key ||
    !sum ||
    headers.get("Content-Type") !== "application/octet-stream"
  )
    refuse(400, "bad-request");
  return { base, version, key, sum, size };
}

function checkSize(size) {
  if (size === null) refuse(411, "no-length");
  if (size < LEAST) refuse(400, "bad-request");
  if (size > MOST) refuse(413, "too-large");
}

export async function save(context, seen, item) {
  const { given, later } = context;
  checkSize(given.save.size);
  const change = { ...given.save, item };
  const cost = checkSave(context, seen, change);
  const saving = store(context, seen, change, cost);
  // It is finished even if the device is gone by now.
  later(() => saving);
  return saving;
}

async function store(context, seen, change, cost) {
  const { env, request, clock } = context;
  const { item, version, key, sum, size } = change;
  const account = seen.device.id;
  const [{ restored }] = seen.site;
  const act = randomHex(16);
  const name = fileOf(account, item, act);
  // The bucket works out the sum itself, and keeps nothing if it is another.
  const file = await env.FILES.put(name, request.body, {
    sha256: sum,
    // Enough to write the row anew from the bucket alone.
    customMetadata: {
      version: String(version),
      key,
      restored: String(restored),
    },
  });
  const taken = (used) => answer({ version, used, limit: SPACE });
  // The file may have taken minutes, past midnight even.
  const then = { ...context, now: clock() };
  if (file.size === size) {
    // If this throws, it may have been taken all the same: the file stays,
    // and the hourly run finds out.
    const used = await decide(
      then,
      { ...change, account, act, restored },
      cost,
    );
    if (used !== null) return taken(used);
  }
  // Should the database ever have run it twice, it was taken the first time.
  const isTaken = await isNamed(env, account, item, act);
  if (!isTaken) await env.FILES.delete(name).catch(() => {});
  const now = await look(then, "item", item);
  if (isTaken && now.device) return taken(now.device.used);
  // More or fewer bytes came than were announced.
  if (file.size !== size) refuse(400, "bad-request");
  // Something has changed since the first look: the same checks say what.
  await checkDevice(then, now);
  checkKeys(then, now);
  checkSave(then, now, change);
  refuse(503, "not-available");
}

/** The space the account uses now, or null if it wasn't taken. */
async function decide({ env, now, given }, change, cost) {
  const { account, act, item, base, version, key, size, restored } = change;
  const db = env.ACCOUNTS;
  const today = dayOf(now);
  const run = (sql, ...values) => db.prepare(sql).bind(account, act, ...values);
  const [decided] = await db.batch([
    run(
      SQL.decide,
      given.tokenHash,
      today - SIGNED_IN_DAYS,
      given.set,
      given.proofHash,
      restored,
      now,
      cost.rows,
      today,
      item,
      base,
      size,
      cost.bytes,
    ),
    run(SQL.keepOld, item, now),
    run(SQL.write, item, version, "there", key, size, null, now, null),
    run(SQL.count, today, cost.rows),
  ]);
  return decided.results[0]?.used ?? null;
}
