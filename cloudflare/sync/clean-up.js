// What the hourly run does for the locked files. Each part goes by what is
// certain: a file is only deleted if a row says that it was replaced long ago,
// or that its account is gone. What nobody knows is left alone and reported.
import { mail } from "../account/emails.js";
import { randomHex } from "../account/hashes.js";
import { isClosed, isOwnSite } from "../account/site.js";
import { belong, SQL as LOOK } from "./check.js";
import {
  countRows,
  erase,
  ERASE_ROWS,
  markDeleted,
  MARKS,
  rowsLeft,
} from "./erase.js";
import {
  COPIES_STAY,
  DAY,
  dayOf,
  EMPTY_ROWS,
  LEFT_ROWS,
  MARKS_STAY,
  NONE_ROWS,
  SITE_ROWS,
} from "./limits.js";
import { reportEmail } from "./report.js";
import { EMPTIED, NONE, SQL as WRITE } from "./statements.js";

const FILES = 20;
const COPIES = 500;
const PAGE = 1000;
const UNMARKED = 100;
/** The bucket is reported from here on. Its free plan ends at 10 GB. */
export const MUCH = 7_000_000_000;

const IN_LIST = "IN (SELECT value FROM json_each(?1))";
const HAS = (table, alias) =>
  `SELECT 1 FROM ${table} WHERE account_id = ${alias}.account_id AND id = ${alias}.id AND save = ${alias}.save`;
/** Names of files as rows: ?1 is JSON, [[account, item, save], …]. */
const NAMED = `(SELECT json_extract(value, '$[0]') AS account_id, json_extract(value, '$[1]') AS id,
  json_extract(value, '$[2]') AS save FROM json_each(?1))`;
export const SQL = {
  due: `SELECT account_id, id FROM item
    WHERE clear_at < ?1 AND EXISTS (SELECT 1 FROM account a WHERE a.id = item.account_id)
    ORDER BY clear_at LIMIT ${FILES}`,
  // `stays`: after a restore a row may name a file again that was replaced, or
  // its account isn't there. Those of deleted accounts go by their marks.
  copies: `SELECT account_id, id, save, EXISTS (${HAS("item", "c")} AND state = 'there')
      OR NOT EXISTS (SELECT 1 FROM account WHERE id = c.account_id) AS stays
    FROM old_copy c WHERE since < ?1 ORDER BY since LIMIT ${COPIES}`,
  forgetCopies: `DELETE FROM old_copy WHERE EXISTS (SELECT 1 FROM ${NAMED} n
    WHERE n.account_id = old_copy.account_id AND n.id = old_copy.id AND n.save = old_copy.save)`,
  accounts: `SELECT id FROM account WHERE id ${IN_LIST}`,
  gone: `SELECT account_id AS id FROM gone WHERE account_id ${IN_LIST}`,
  noteLeft: `INSERT INTO old_copy (account_id, id, save, since)
    SELECT account_id, id, save, ?2 FROM ${NAMED} n
    WHERE NOT EXISTS (${HAS("item", "n")} AND state = 'there') AND NOT EXISTS (${HAS("old_copy", "n")})`,
  sweep: "SELECT sweep, sweep_bytes FROM site",
  swept: "UPDATE site SET sweep = ?1, sweep_bytes = ?2",
  forgetGone: "DELETE FROM gone WHERE account_id = ?1",
  // ?1 the accounts that have a mark.
  unmarked: `SELECT account_id AS id, at FROM gone g WHERE NOT account_id ${IN_LIST}
    AND NOT EXISTS (SELECT 1 FROM account WHERE id = g.account_id) LIMIT ${UNMARKED}`,
  forgetWithoutFiles: `DELETE FROM gone WHERE at < ?1
    AND NOT EXISTS (SELECT 1 FROM item WHERE account_id = gone.account_id)
    AND NOT EXISTS (SELECT 1 FROM old_copy WHERE account_id = gone.account_id)`,
  reported: "SELECT reported_day, sync_day, sync_rows FROM site",
  report:
    "UPDATE site SET reported_day = ?2 WHERE reported_day = ?1 RETURNING 1 AS yes",
};

/** In every scheduled run. `odd` is what the operator is told. */
export async function cleanUp(env, now = Date.now()) {
  if (isClosed(env) || !env.ACCOUNTS) return;
  const db = env.ACCOUNTS;
  const { results: site } = await db.prepare(LOOK.site).all();
  if (!env.FILES) {
    // Nothing of a deleted account is in a bucket. Only the note has to go.
    if (isOwnSite(env, site))
      await db
        .prepare(SQL.forgetWithoutFiles)
        .bind(now - MARKS_STAY)
        .run();
    return;
  }
  if (!(await belong(env, now, site))) return;
  let left = rowsLeft(site[0], now);
  const run = {
    env,
    db,
    now,
    odd: { unknown: new Set(), marks: new Set(), bytes: 0, left: 0, failed: 0 },
    /** How many more rows it may write today. */
    left: () => left,
    count: async (rows) => {
      if (!rows) return;
      left -= rows;
      await countRows(db, now, rows);
    },
  };
  let failed;
  // One after the other, and one that fails doesn't stop the next.
  for (const part of [clearVersions, deleteCopies, readMarks, findLeft])
    try {
      await part(run);
    } catch (error) {
      failed ??= error;
      run.odd.failed++;
    }
  await report(run);
  if (failed) throw failed;
}

/** Does `job` for each. One that fails doesn't stop the next. */
async function forEach(list, job) {
  let failed;
  for (const one of list)
    try {
      await job(one);
    } catch (error) {
      failed ??= error;
    }
  if (failed) throw failed;
}

/** 1. The versions of files that were deleted 30 days ago. */
async function clearVersions({ db, now, left, count }) {
  if (left() < NONE * NONE_ROWS) return;
  const { meta } = await db.prepare(WRITE.clearNone).bind(now).run();
  await count(meta.changes * NONE_ROWS);
  const { results } = await db.prepare(SQL.due).bind(now).all();
  await forEach(results, async ({ account_id, id }) => {
    let emptied;
    do {
      if (left() < EMPTIED * EMPTY_ROWS) return;
      const act = randomHex(16);
      const [, , changed] = await db.batch(
        [WRITE.clear, WRITE.keepCleared, WRITE.empty, WRITE.cleared].map(
          (sql) => db.prepare(sql).bind(account_id, act, id, now),
        ),
      );
      emptied = changed.meta.changes;
      await count(emptied * EMPTY_ROWS);
    } while (emptied === EMPTIED);
  });
}

const nameOf = ({ account_id, id, save }) =>
  `files/${account_id}/${id}/${save}`;

/** 2. Files that were replaced long ago. First the files go, then the notes:
 *  stopped in between, the next run does it again. */
async function deleteCopies({ env, db, now }) {
  const { results } = await db
    .prepare(SQL.copies)
    .bind(now - COPIES_STAY)
    .all();
  if (!results.length) return;
  const over = results.filter(({ stays }) => !stays);
  if (over.length) await env.FILES.delete(over.map(nameOf));
  const names = results.map((r) => [r.account_id, r.id, r.save]);
  await db.prepare(SQL.forgetCopies).bind(JSON.stringify(names)).run();
}

/** Which of `ids` are accounts, and which are gone. */
async function knownOf(db, ids) {
  const list = JSON.stringify([...ids]);
  const results = await db.batch(
    [SQL.accounts, SQL.gone].map((sql) => db.prepare(sql).bind(list)),
  );
  const [accounts, gone] = results.map(
    ({ results }) => new Set(results.map(({ id }) => id)),
  );
  return { accounts, gone };
}

/** 3. Deleted accounts, by their marks: whether it was finished, and what is
 *  left of them. An upload that came late is found here too. */
async function readMarks({ env, db, now, odd, left, count }) {
  const marks = [];
  let cursor;
  do {
    const page = await env.FILES.list({ prefix: MARKS, cursor });
    marks.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const idOf = ({ key }) => key.slice(MARKS.length);
  const known = await knownOf(db, marks.map(idOf));
  const marked = new Set(marks.map(idOf));
  const read = async (mark) => {
    const account = idOf(mark);
    const isGone = known.gone.has(account);
    const isThere = known.accounts.has(account);
    const { at, done } = await readMark(env, mark.key);
    if (isGone && !isThere && done === false)
      await markDeleted(env, account, at, true);
    else if (isGone && !isThere && done) {
      if (left() < ERASE_ROWS) return;
      const { more, rows } = await erase(env, account);
      await count(rows * LEFT_ROWS);
      if (!more && at < now - MARKS_STAY) {
        // In this order: a note without a mark gets one again, and both go
        // the next time.
        await env.FILES.delete(mark.key);
        await db.prepare(SQL.forgetGone).bind(account).run();
      }
    } else if (!isGone && isThere && done === false) {
      // That deletion failed. A day, because it could still be going on.
      if (at < now - DAY) {
        await env.FILES.delete(mark.key);
        marked.delete(account);
      }
    } else odd.marks.add(account);
  };
  // Only then: a deletion may have been finished since its mark was read, and
  // the mark that was taken away was the new one.
  const markAgain = async () => {
    const list = JSON.stringify([...marked]);
    const { results } = await db.prepare(SQL.unmarked).bind(list).all();
    await forEach(results, ({ id, at }) => markDeleted(env, id, at, true));
  };
  await forEach([...marks.map((mark) => () => read(mark)), markAgain], (job) =>
    job(),
  );
}
async function readMark(env, key) {
  try {
    const mark = await (await env.FILES.get(key)).json();
    return Number.isSafeInteger(mark?.at) ? mark : {};
  } catch (error) {
    // Not a mark as they are written here. The bucket's own trouble goes on.
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

/** 4. Files that no row names: a page of the bucket each time, round and
 *  round. They are only noted, and go like those that were replaced. */
async function findLeft({ env, db, now, odd, left, count }) {
  if (left() < PAGE * LEFT_ROWS) return;
  const { sweep, sweep_bytes } = await db.prepare(SQL.sweep).first();
  const { objects, truncated } = await env.FILES.list({
    prefix: "files/",
    limit: PAGE,
    ...(sweep && { startAfter: sweep }),
  });
  const files = objects.map(({ key, uploaded }) => {
    const [, account, item, save] = key.split("/");
    return { account, item, save, uploaded };
  });
  const known = await knownOf(db, new Set(files.map((f) => f.account)));
  const isKnown = ({ account }) =>
    known.accounts.has(account) || known.gone.has(account);
  for (const file of files) if (!isKnown(file)) odd.unknown.add(file.account);
  const names = files
    .filter((f) => isKnown(f) && f.uploaded.getTime() < now - DAY)
    .map((f) => [f.account, f.item, f.save]);
  if (names.length) {
    const { meta } = await db
      .prepare(SQL.noteLeft)
      .bind(JSON.stringify(names), now)
      .run();
    odd.left = meta.changes;
    await count(meta.changes * LEFT_ROWS);
  }
  const bytes = objects.reduce(
    (sum, o) => sum + o.size,
    sweep ? sweep_bytes : 0,
  );
  odd.bytes = bytes;
  await db
    .prepare(SQL.swept)
    .bind(truncated ? objects.at(-1).key : null, bytes)
    .run();
}

/** 5. An email to the operator, once a day at most, and only if something is
 *  to be looked at. */
async function report({ env, db, now, odd }) {
  if (!env.OPERATOR_EMAIL) return;
  const { reported_day, sync_day, sync_rows } = await db
    .prepare(SQL.reported)
    .first();
  const today = dayOf(now);
  const found = {
    unknown: [...odd.unknown],
    marks: [...odd.marks],
    bytes: odd.bytes > MUCH ? odd.bytes : 0,
    left: odd.left,
    failed: odd.failed,
    // Yesterday's too, as long as nothing was written since.
    busy: sync_day >= today - 1 && sync_rows > SITE_ROWS * 0.95,
  };
  if (
    reported_day >= today ||
    !Object.values(found).some((x) => (Array.isArray(x) ? x.length : x))
  )
    return;
  // The day is noted first: if that fails, there is no email every hour.
  const note = async (from, to) =>
    (await db.prepare(SQL.report).bind(from, to).all()).results.length > 0;
  if (!(await note(reported_day, today))) return;
  try {
    await mail(env, env.OPERATOR_EMAIL, reportEmail(env.SITE, found));
  } catch (error) {
    await note(today, reported_day);
    throw error;
  }
}
