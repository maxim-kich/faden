// Deleting all files and items of an account that is gone, and its mark in the
// bucket: `deleted/{account}` with { at, done }. `done` says that the account
// really was deleted.
import { dayOf, LEFT_ROWS, RUN_ROWS } from "./limits.js";

export const MARKS = "deleted/";
const PAGE = 1000;
/** As often in one go. What is left then, the hourly run does. */
const PAGES = 20;

/** Deleted, and really not there: both are asked each time. */
export const GONE = `EXISTS (SELECT 1 FROM gone WHERE account_id = ?1)
  AND NOT EXISTS (SELECT 1 FROM account WHERE id = ?1)`;
const ofGone = (table, key) =>
  `DELETE FROM ${table} WHERE account_id = ?1 AND (${key}) IN
    (SELECT ${key} FROM ${table} WHERE account_id = ?1 LIMIT ${PAGE})
    AND ${GONE}`;
export const SQL = {
  items: ofGone("item", "id"),
  // One item can have many of them.
  copies: ofGone("old_copy", "id, save"),
};
/** The most rows one `erase` counts for. */
export const ERASE_ROWS = 2 * PAGE * LEFT_ROWS;

/** Rows written today for the whole site, without a request of a device. */
export const countRows = (db, now, rows) =>
  db
    .prepare(
      "UPDATE site SET sync_rows = CASE WHEN sync_day = ?1 THEN sync_rows ELSE 0 END + ?2, sync_day = ?1",
    )
    .bind(dayOf(now), rows)
    .run();
/** How many more rows the clearing up may write today: `site` as it is now. */
export const rowsLeft = ({ sync_day, sync_rows }, now) =>
  RUN_ROWS - (sync_day === dayOf(now) ? sync_rows : 0);

export const markDeleted = (env, account, at, done) =>
  env.FILES.put(MARKS + account, JSON.stringify({ at, done }));

/** Up to 1,000 files and as many rows, only if the account is gone. Gives
 *  { more, rows }: whether something may be left, and how many rows went. */
export async function erase(env, account) {
  const db = env.ACCOUNTS;
  const gone = await db
    .prepare(`SELECT 1 AS yes WHERE ${GONE}`)
    .bind(account)
    .first();
  if (!gone) return { more: false, rows: 0 };
  const { objects } = await env.FILES.list({
    prefix: `files/${account}/`,
    limit: PAGE,
  });
  if (objects.length) await env.FILES.delete(objects.map(({ key }) => key));
  const results = await db.batch(
    [SQL.items, SQL.copies].map((sql) => db.prepare(sql).bind(account)),
  );
  const rows = results.reduce((sum, { meta }) => sum + meta.changes, 0);
  return { more: Boolean(objects.length || rows), rows };
}
export async function eraseAll(env, account, now) {
  const db = env.ACCOUNTS;
  for (let page = 0; page < PAGES; page++) {
    const site = db.prepare("SELECT sync_day, sync_rows FROM site");
    if (rowsLeft(await site.first(), now) < ERASE_ROWS) return;
    const { more, rows } = await erase(env, account);
    if (rows) await countRows(db, now, rows * LEFT_ROWS);
    if (!more) return;
  }
}
