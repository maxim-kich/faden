// After the accounts' database was put back to an older state: makes database
// and bucket fit together again, before anybody can use them. For whoever runs
// the site; docs/maintainers/locked-files.md (After a restore) has all steps.
//
//   node scripts/restore-accounts.mjs staging --database <id>        looks only
//   node scripts/restore-accounts.mjs staging --database <id> --yes  does it
//
// --delete <account> and --keep <account> answer what the script can't know.
// It uses Wrangler's login on this computer, and shows ids and times only.
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { hexOf } from "../cloudflare/account/input.js";
import { isOwnSite } from "../cloudflare/account/site.js";
import { markDeleted, MARKS } from "../cloudflare/sync/erase.js";
import { LEAST_SPACE, VERSIONS_STAY } from "../cloudflare/sync/limits.js";
import { numberOf } from "../cloudflare/sync/numbers.js";
import {
  ACCOUNTS_DATABASES,
  SYNC_BUCKETS,
  TARGETS,
  writeConfig,
} from "./wrangler.mjs";

const USAGE =
  "Use: node scripts/restore-accounts.mjs <staging | live> --database <id> [--delete account]… [--keep account]… [--yes]";
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** `restored` counts hours from here on, so it goes up even if the bucket's
 *  own number were lost. */
const FIRST = Date.UTC(2026, 0, 1);
/** Longer than an hourly run can last, 15 minutes: it asks only once whether
 *  the site is closed. */
const CLOSED_FOR = 16 * 60_000;
const ROWS = 5000;
/** How many rows are made anew in one transaction. */
const ANEW = 500;

const SQL = {
  site: "SELECT name, restored FROM site",
  accounts: `SELECT id, key_set, (SELECT MAX(seen_day) FROM session WHERE account_id = account.id) AS seen
    FROM account`,
  gone: "SELECT account_id AS id FROM gone",
  items: `SELECT account_id, id, save, version, state FROM item
    WHERE (account_id, id) > (?1, ?2) ORDER BY account_id, id LIMIT ${ROWS}`,
  copies: `SELECT account_id, id, save FROM old_copy
    WHERE (account_id, id, save) > (?1, ?2, ?3) ORDER BY account_id, id, save LIMIT ${ROWS}`,
};
const IN_LIST = "IN (SELECT value FROM json_each(?1))";
/** All at once. Who was signed in at that time may have been signed out since,
 *  and codes and invitations may have been used: so none of them counts. */
const CHANGE = [
  [
    "INSERT INTO gone (account_id, at) SELECT value, ?2 FROM json_each(?1) WHERE true ON CONFLICT DO NOTHING",
    ({ gone, now }) => [gone, now],
  ],
  ["DELETE FROM pairing"],
  ["DELETE FROM session"],
  ["DELETE FROM attempt"],
  ["DELETE FROM invite"],
  [`DELETE FROM account WHERE id ${IN_LIST}`, ({ gone }) => [gone]],
  // Devices may have brought a file back since. They need time to say so
  // again, before its versions are cleared.
  [
    "UPDATE item SET clear_at = ?1 WHERE clear_at IS NOT NULL",
    ({ now }) => [now + VERSIONS_STAY],
  ],
  ["UPDATE account SET rows_until = 0, bytes_until = 0"],
  [
    "UPDATE site SET restored = ?1, sync_day = 0, sync_rows = 0, sweep = NULL, sweep_bytes = 0",
    ({ restored }) => [restored],
  ],
];

/** Rows as the bucket knows them, newer than those in the database. ?1 the
 *  account, ?2 JSON: [[id, version, save, key, size, when], …]. */
const TAKE = [
  "UPDATE account SET seq = seq + json_array_length(?2) WHERE id = ?1",
  `INSERT INTO item (account_id, id, version, save, key, size, changed_at, state, seq)
    SELECT a.id, ${[0, 1, 2, 3, 4, 5].map((n) => `json_extract(value, '$[${n}]')`)}, 'there', a.seq - j.key
    FROM json_each(?2) j, account a WHERE a.id = ?1
    ON CONFLICT (account_id, id) DO UPDATE SET version = excluded.version, save = excluded.save,
      key = excluded.key, size = excluded.size, changed_at = excluded.changed_at, state = 'there',
      seq = excluded.seq, locked = NULL, file = NULL, clear_at = NULL`,
  `UPDATE account SET used = (SELECT COALESCE(SUM(MAX(${LEAST_SPACE}, size)), 0) FROM item WHERE account_id = ?1)
    WHERE id = ?1 AND json_array_length(?2)`,
];

const all = async (db, sql, ...values) =>
  (
    await db
      .prepare(sql)
      .bind(...values)
      .all()
  ).results;
/** Every row of a list that comes in pages. */
async function pages(db, sql, keys) {
  const rows = [];
  let last = keys.map(() => "");
  for (;;) {
    const page = await all(db, sql, ...last);
    rows.push(...page);
    if (page.length < ROWS) return rows;
    last = keys.map((key) => page.at(-1)[key]);
  }
}
async function filesIn(files, prefix) {
  const found = [];
  let cursor;
  do {
    const page = await files.list({
      prefix,
      include: ["customMetadata"],
      ...(cursor && { cursor }),
    });
    // Plain copies, and a moment to breathe: each look at a field asks the
    // Worker behind it, and with thousands of files that broke off.
    for (const { key, size, uploaded, customMetadata } of page.objects)
      found.push({ key, size, uploaded, customMetadata });
    await wait(20);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return found;
}
/** What a file says of itself as a row, or null if it isn't as saves are. */
function rowOf({ key: name, size, uploaded, customMetadata }) {
  const [, account_id, id, save] = name.split("/");
  const version = numberOf(customMetadata?.version);
  const key = hexOf(customMetadata?.key, 61);
  if (!version || !key || !hexOf(id, 16) || !hexOf(save, 16)) return null;
  return { account_id, id, save, version, key, size, at: uploaded.getTime() };
}
async function jsonAt(files, name) {
  const object = await files.get(name);
  try {
    return object ? await object.json() : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/** What is there, and what is to be done about it. Changes nothing. */
export async function look(env, now, answers) {
  const { ACCOUNTS: db, FILES: files } = env;
  const rows = await all(db, SQL.site).catch((error) => {
    if (!/no such (column|table)/.test(error.message)) throw error;
    throw new Error(
      "The database is from before it had the tables for the locked files. First run the files in cloudflare/migrations-accounts/ that are newer than it.",
    );
  });
  const bucket = await jsonAt(files, "site");
  if (!isOwnSite(env, rows) || bucket?.site !== env.SITE)
    throw new Error(
      `The database and the bucket don't both say that they belong to the ${env.SITE} site.`,
    );
  if (!Number.isSafeInteger(bucket.restored))
    throw new Error('The bucket\'s object "site" has no number `restored`.');
  const restored = Math.max(
    Math.floor((now - FIRST) / HOUR),
    bucket.restored + 1,
    rows[0].restored,
  );
  const accounts = new Map(
    (await all(db, SQL.accounts)).map((account) => [account.id, account]),
  );
  const known = new Set((await all(db, SQL.gone)).map(({ id }) => id));

  // The marks: what the bucket knows of deletions.
  const gone = new Set();
  const marked = new Set();
  const finish = new Map();
  const unmark = [];
  const questions = [];
  for (const { key } of await filesIn(files, MARKS)) {
    const id = key.slice(MARKS.length);
    const mark = await jsonAt(files, key);
    marked.add(id);
    const isOver = known.has(id) && !accounts.has(id);
    if ((mark?.done === true || isOver) && answers.keep.has(id))
      throw new Error(`The deletion of ${id} was finished: it can't be kept.`);
    if (mark?.done === true) gone.add(id);
    else if (isOver) continue;
    else if (answers.delete.has(id)) finish.set(id, mark?.at ?? now);
    else if (!answers.keep.has(id))
      questions.push({
        id,
        at: mark?.at,
        there: accounts.has(id),
        seen: accounts.get(id)?.seen,
      });
    else if (accounts.has(id)) unmark.push(key);
  }

  // The newest file of each item. Of two with the same number one was left by
  // a save that failed. Mostly that is the earlier one, so the later is taken,
  // and the operator is told.
  const there = new Map();
  const newestAt = new Map();
  for (const file of await filesIn(files, "files/")) {
    const [, id] = file.key.split("/");
    there.set(file.key, rowOf(file));
    newestAt.set(id, Math.max(newestAt.get(id) ?? 0, file.uploaded.getTime()));
  }
  for (const question of questions) question.file = newestAt.get(question.id);
  const nameOf = (r) => `files/${r.account_id}/${r.id}/${r.save}`;
  const itemOf = (r) => `${r.account_id}/${r.id}`;
  const newest = new Map();
  const twice = new Set();
  for (const row of there.values()) {
    if (!row) continue;
    const other = newest.get(itemOf(row));
    if (row.version === other?.version) twice.add(itemOf(row));
    else if (!other || row.version > other.version) twice.delete(itemOf(row));
    else continue;
    if (row.version !== other?.version || row.at > other.at)
      newest.set(itemOf(row), row);
  }

  // Rows without a file, items with a newer file than their row, and files
  // without a row.
  const stays = (id) => accounts.has(id) && !gone.has(id) && !finish.has(id);
  const missing = [];
  const named = new Set();
  for (const row of await pages(db, SQL.items, ["account_id", "id"])) {
    const newer = newest.get(itemOf(row));
    if (newer?.version > row.version) continue;
    newest.delete(itemOf(row));
    if (row.state !== "there") continue;
    named.add(nameOf(row));
    if (!there.has(nameOf(row)) && stays(row.account_id)) missing.push(row);
  }
  const anew = [...newest.values()].filter((row) => stays(row.account_id));
  for (const row of [
    ...anew,
    ...(await pages(db, SQL.copies, ["account_id", "id", "save"])),
  ])
    named.add(nameOf(row));
  const unnamed = [...there.keys()].filter((name) => !named.has(name)).length;
  const unknown = new Map();
  for (const name of there.keys()) {
    const id = name.split("/")[1];
    if (accounts.has(id) || known.has(id) || marked.has(id)) continue;
    if (answers.delete.has(id)) finish.set(id, now);
    else unknown.set(id, (unknown.get(id) ?? 0) + 1);
  }
  for (const id of finish.keys()) gone.add(id);
  for (const id of answers.delete)
    if (!gone.has(id)) throw new Error(`Nothing is to be decided about ${id}.`);
  return {
    restored,
    again: [...gone].filter((id) => accounts.has(id)),
    gone: [...gone],
    finish,
    unmark,
    questions,
    anew,
    twice: anew.filter((row) => twice.has(itemOf(row))),
    keyless: [...newestAt.keys()].filter(
      (id) => stays(id) && !accounts.get(id).key_set,
    ),
    missing,
    unknown,
    unnamed,
  };
}

const time = (at) =>
  Number.isSafeInteger(at)
    ? `${new Date(at).toISOString().slice(0, 16)}Z`
    : "?";

function tell(found, say) {
  say(`The number \`restored\` becomes ${found.restored}.`);
  say("Every device is signed out; codes and invitations are over.");
  say(
    `Accounts that were deleted, and are deleted again: ${found.again.length}`,
  );
  for (const id of found.again) say(`  ${id}`);
  say(
    `Marks of deletions that failed, to be taken away: ${found.unmark.length}`,
  );
  say(
    `Items saved after that time, taken from the bucket: ${found.anew.length}`,
  );
  say(
    `Of these, items with two files of the same number, the later one taken: ${found.twice.length}`,
  );
  for (const { account_id, id, version } of found.twice.slice(0, 50))
    say(`  account ${account_id}, item ${id}, version ${version}`);
  say(`Accounts with files but no keys: ${found.keyless.length}`);
  for (const id of found.keyless) say(`  ${id}`);
  say(`Items whose file isn't in the bucket: ${found.missing.length}`);
  for (const { account_id, id, version } of found.missing.slice(0, 50))
    say(`  account ${account_id}, item ${id}, version ${version}`);
  if (found.missing.length)
    say("  A device that still has such an item sends it again.");
  say(`Accounts made after that time, with files: ${found.unknown.size}`);
  for (const [id, files] of found.unknown) say(`  ${id}: ${files} files`);
  if (found.unknown.size)
    say(
      "  Their writers need a new invitation and still have everything on their devices. The files stay, unless you run this with --delete <account>.",
    );
  say(`Files that no row names: ${found.unnamed}`);
  say(`To be decided: ${found.questions.length}`);
  for (const { id, at, there, seen, file } of found.questions)
    say(
      `  ${id}: a deletion was begun at ${time(at)}, and it isn't known whether it was finished. The account ${
        there
          ? `is there, a device last seen on ${seen ? time(seen * DAY).slice(0, 10) : "?"}`
          : "isn't there"
      }. ${file ? `Its newest file in the bucket came at ${time(file)}` : "It has no file in the bucket"}. Add --delete or --keep with this id.`,
    );
}

/** `env`: { SITE, ACCOUNTS, FILES }. */
export async function restore(
  env,
  { yes = false, answers, isClosed, now = Date.now, pause = wait, say },
) {
  const first = await look(env, now(), answers);
  tell(first, say);
  if (!yes) return say("\nNothing was changed. With --yes it is done.");
  if (first.questions.length)
    throw new Error("Nothing was changed: first decide what is open.");
  const closed = async () => {
    if (!(await isClosed()))
      throw new Error(
        "Nothing was changed: the site isn't closed. Set ACCOUNTS_CLOSED first.",
      );
  };
  await closed();
  say("\nThe site is closed. Waiting 16 minutes for what was still running…");
  await pause(CLOSED_FOR);
  await closed();
  // What was still running may have changed something.
  const found = await look(env, now(), answers);
  if (found.questions.length)
    throw new Error("Nothing was changed: look again, something is open now.");

  const { ACCOUNTS: db, FILES: files } = env;
  // First the bucket learns what was decided: if this stops, the next go finds
  // it there.
  for (const [id, at] of found.finish) await markDeleted(env, id, at, true);
  const given = {
    gone: JSON.stringify(found.gone),
    now: now(),
    restored: found.restored,
  };
  await db.batch(
    CHANGE.map(([sql, values = () => []]) =>
      db.prepare(sql).bind(...values(given)),
    ),
  );
  for (const account of new Set(found.anew.map((row) => row.account_id))) {
    const rows = found.anew
      .filter((row) => row.account_id === account)
      .map((r) => [r.id, r.version, r.save, r.key, r.size, r.at]);
    for (let n = 0; n < rows.length; n += ANEW) {
      const some = JSON.stringify(rows.slice(n, n + ANEW));
      await db.batch(TAKE.map((sql) => db.prepare(sql).bind(account, some)));
    }
  }
  if (found.unmark.length) await files.delete(found.unmark);
  // Last. ACCOUNTS_CLOSED has to stay set until here.
  await files.put(
    "site",
    JSON.stringify({ site: env.SITE, restored: found.restored }),
  );
  say("Done.");
  say(
    found.missing.length
      ? "Before you open the site again: is it all right that these files are missing?"
      : "The site can be opened again.",
  );
}

/** Whether both parts of the site answer 503. */
const isClosedAt = (host) => async () => {
  const answers = await Promise.all(
    ["account", "sync/changes?after=0"].map((path) =>
      fetch(`https://${host}/api/${path}`, { redirect: "error" }),
    ),
  );
  return answers.every(({ status }) => status === 503);
};

/** The site's own database and bucket, through Wrangler: { env, dispose }. */
async function connect(site, database) {
  const { getPlatformProxy } = await import("wrangler");
  const { file, remove } = writeConfig({
    name: "restore-accounts",
    compatibility_date: "2026-11-01",
    d1_databases: [
      {
        binding: "ACCOUNTS",
        database_name: ACCOUNTS_DATABASES[site],
        database_id: database,
        remote: true,
      },
    ],
    r2_buckets: [
      {
        binding: "FILES",
        bucket_name: SYNC_BUCKETS[site],
        jurisdiction: "eu",
        remote: true,
      },
    ],
  });
  try {
    const { env, dispose } = await getPlatformProxy({
      configPath: file,
      envFiles: [],
      persist: false,
    });
    return {
      env: { SITE: site, ACCOUNTS: env.ACCOUNTS, FILES: env.FILES },
      dispose: async () => {
        await dispose();
        remove();
      },
    };
  } catch (error) {
    remove();
    throw error;
  }
}

export function readArgs(args) {
  let given;
  try {
    given = parseArgs({
      args,
      allowPositionals: true,
      options: {
        database: { type: "string" },
        delete: { type: "string", multiple: true, default: [] },
        keep: { type: "string", multiple: true, default: [] },
        yes: { type: "boolean", default: false },
      },
    });
  } catch {
    throw new Error(USAGE);
  }
  const { database, yes, ...ids } = given.values;
  const [site, ...more] = given.positionals;
  if (
    more.length ||
    !Object.hasOwn(TARGETS, site ?? "") ||
    !/^[0-9a-f-]{36}$/.test(database ?? "") ||
    ![...ids.delete, ...ids.keep].every((id) => /^[0-9a-f]{32}$/.test(id)) ||
    ids.delete.some((id) => ids.keep.includes(id))
  )
    throw new Error(USAGE);
  return {
    site,
    database,
    yes,
    answers: { delete: new Set(ids.delete), keep: new Set(ids.keep) },
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  let connection;
  try {
    const { site, database, ...options } = readArgs(process.argv.slice(2));
    connection = await connect(site, database);
    await restore(connection.env, {
      ...options,
      isClosed: isClosedAt(TARGETS[site].host),
      say: console.log,
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await connection?.dispose();
  }
}
