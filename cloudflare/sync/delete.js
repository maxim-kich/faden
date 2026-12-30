// POST /api/sync/items/{id}/delete and /versions: deleting an item, and saying
// which items are the versions of a file. The server doesn't know that by
// itself, and needs it to clear the versions once their file is long deleted.
import { answer, refuse } from "../account/answers.js";
import { randomHex } from "../account/hashes.js";
import { hexOf } from "../account/input.js";
import { bodyOf } from "../waitlist.js";
import { checkAllowance, checkChange, isNamed, look } from "./check.js";
import {
  dayOf,
  LEAST,
  NAME_ROWS,
  NAMES,
  SPACE,
  VERSIONS_STAY,
} from "./limits.js";
import { SQL } from "./statements.js";
import { askedBy, checkAgain, write } from "./write.js";

const MOST_JSON = 65_536;
const MOST_LOCKED = 4096;

const isNumber = (value) => Number.isSafeInteger(value) && value >= 0;

/** The body, with its `versions` each once. */
async function readBody(request, id, least) {
  if (!/^application\/json\b/i.test(request.headers.get("Content-Type") ?? ""))
    refuse(400, "bad-request");
  const body = await bodyOf(request, MOST_JSON);
  const names = body?.versions;
  if (
    !Array.isArray(names) ||
    names.length < least ||
    names.length > NAMES ||
    !names.every((name) => hexOf(name, 16) && name !== id)
  )
    refuse(400, "bad-request");
  return { ...body, names: [...new Set(names)] };
}

export async function readDeletion(request, id) {
  const { base, version, key, locked, names } = await readBody(request, id, 0);
  if (
    !isNumber(base) ||
    !isNumber(version) ||
    !hexOf(key, 61) ||
    typeof locked !== "string" ||
    locked.length % 2 ||
    locked.length < LEAST * 2 ||
    locked.length > MOST_LOCKED * 2 ||
    !hexOf(locked, locked.length / 2)
  )
    refuse(400, "bad-request");
  return { base, version, key, locked, names };
}
export const readNames = (request, id) => readBody(request, id, 1);

export async function deleteItem(context, seen, item) {
  const { given, now } = context;
  const change = { ...given.sent, item, size: 0 };
  const account = seen.device.id;
  const act = randomHex(16);
  const cost = checkChange(context, seen, change);
  const used = await write(
    context,
    {
      ...change,
      account,
      restored: seen.site[0].restored,
      act,
      state: "deleted",
      clearAt: now + VERSIONS_STAY,
    },
    cost,
  );
  if (used !== null)
    return answer({ version: change.version, used, limit: SPACE });
  const then = await look(context, item);
  // Should the database ever have run it twice, it was taken the first time.
  if (then.device && (await isNamed(context.env, account, item, act)))
    return answer({
      version: change.version,
      used: then.device.used,
      limit: SPACE,
    });
  await checkAgain(context, then);
  checkChange(context, then, change);
  refuse(503, "not-available");
}

/** For a file with more versions than one deletion can name: first the rest
 *  here, then the deletion. Stopped in between, no harm is done. */
export async function nameVersions(context, seen, file) {
  const { env, given, now } = context;
  const { names } = given.sent;
  const cost = { rows: NAME_ROWS * (1 + names.length), bytes: 0 };
  checkAllowance(context, seen, cost);
  const db = env.ACCOUNTS;
  const act = randomHex(16);
  const run = (sql, ...values) =>
    db.prepare(sql).bind(seen.device.id, act, ...values);
  const [decided] = await db.batch([
    run(SQL.mayName, ...askedBy(context, seen.site[0].restored, cost.rows)),
    run(SQL.name, file, JSON.stringify(names)),
    run(SQL.count, dayOf(now), cost.rows),
  ]);
  if (decided.meta.changes) return answer({});
  // Something has changed since the first look: the same checks say what.
  const then = await look(context, file);
  await checkAgain(context, then);
  checkAllowance(context, then, cost);
  refuse(503, "not-available");
}
