// The transaction of a save or a deletion.
import { SIGNED_IN_DAYS } from "../account/sign-in.js";
import { checkDevice, checkKeys } from "./check.js";
import { dayOf } from "./limits.js";
import { SQL } from "./statements.js";

/** What MAY asks for first, in its order: ?3 to ?10. */
export const askedBy = ({ given, now }, restored, rows) => [
  given.tokenHash,
  dayOf(now) - SIGNED_IN_DAYS,
  given.set,
  given.proofHash,
  restored,
  now,
  rows,
  dayOf(now),
];

/**
 * Writes `change`: { account, act, restored, item, base, version, key, size,
 * state }, and for a deletion { locked, clearAt, names }. Gives the space the
 * account uses now, or null if something had changed and nothing was written.
 */
export async function write(context, change, cost) {
  const { env, now } = context;
  const { account, act, item, size, names } = change;
  const db = env.ACCOUNTS;
  const run = (sql, ...values) => db.prepare(sql).bind(account, act, ...values);
  const [decided] = await db.batch([
    run(
      SQL.decide,
      ...askedBy(context, change.restored, cost.rows),
      item,
      change.base,
      size,
      cost.bytes,
    ),
    run(SQL.keepOld, item, now),
    run(
      SQL.write,
      item,
      change.version,
      change.state,
      change.key,
      size,
      change.locked ?? null,
      now,
      change.clearAt ?? null,
    ),
    ...(names?.length ? [run(SQL.name, item, JSON.stringify(names))] : []),
    run(SQL.count, dayOf(now), cost.rows),
  ]);
  return decided.results[0]?.used ?? null;
}

/** Nothing was written, so something has changed since the first look. The same
 *  checks say what: first these, then those of the kind of request. */
export async function checkAgain(context, seen) {
  await checkDevice(context, seen);
  checkKeys(context, seen);
}
