// Whether a request may do what it asks, in one fixed order: the first check
// that fails is the answer (docs/maintainers/locked-files.md). `look` reads
// all that is needed at once, so the checks see one moment.
import { refuse } from "../account/answers.js";
import { SIGNED_IN_DAYS } from "../account/sign-in.js";
import { isOwnSite } from "../account/site.js";
import {
  BYTES_AHEAD,
  byteTime,
  CHANGE_ROWS,
  DAY,
  dayOf,
  NAME_ROWS,
  NEW_ROWS,
  RESTORE_STEP,
  ROW_TIME,
  ROWS_AHEAD,
  SITE_ROWS,
  SPACE,
  spaceOf,
} from "./limits.js";

const ITEM =
  "id, version, seq, state, key, save, size, locked, changed_at AS at";
export const PAGE = 200;
export const SQL = {
  site: "SELECT name, restored, sync_day, sync_rows FROM site",
  device: `SELECT s.seen_day, a.id, a.key_set, a.proof_hash, a.used, a.rows_until, a.bytes_until
    FROM session s JOIN account a ON a.id = s.account_id
    WHERE s.token_hash = ?1 AND s.seen_day >= ?2`,
  item: `SELECT ${ITEM} FROM item
    WHERE account_id = (SELECT account_id FROM session WHERE token_hash = ?1) AND id = ?2`,
  // One more than a page, to know whether there are more.
  changes: `SELECT ${ITEM} FROM item
    WHERE account_id = ?1 AND seq > ?2
    ORDER BY seq LIMIT ${PAGE + 1}`,
  named: `SELECT 1 FROM item WHERE account_id = ?1 AND id = ?2 AND save = ?3
    UNION ALL SELECT 1 FROM old_copy WHERE account_id = ?1 AND id = ?2 AND save = ?3`,
  seen: "UPDATE session SET seen_day = ?2 WHERE token_hash = ?1 AND seen_day < ?2",
};

/** What the database says now: { site, device, rows }, the last with the item
 *  of this id, if there is one. */
export async function look({ env, now, given }, item) {
  const db = env.ACCOUNTS;
  const [site, device, rows] = await db.batch([
    db.prepare(SQL.site),
    db.prepare(SQL.device).bind(given.tokenHash, dayOf(now) - SIGNED_IN_DAYS),
    db.prepare(SQL.item).bind(given.tokenHash, item),
  ]);
  return {
    site: site.results,
    device: device.results[0],
    rows: rows.results,
  };
}

/** Whether the database names a file, as the present one or as one that was
 *  replaced. To be asked before any file is deleted, and by its own name: a
 *  device that has been signed out says nothing about that. */
export async function isNamed({ ACCOUNTS }, account, item, save) {
  const { results } = await ACCOUNTS.prepare(SQL.named)
    .bind(account, item, save)
    .all();
  return results.length > 0;
}

/** How long a running Worker goes by what the bucket said. It changes only
 *  while everything has been closed for longer than this. */
const SITE_LASTS = 60_000;
const read = new WeakMap();
/** The bucket's own word on whose it is: { site, restored }. */
async function siteOfFiles(files, now) {
  const known = read.get(files);
  if (known && now >= known.at && now - known.at < SITE_LASTS)
    return known.said;
  const object = await files.get("site");
  const said = object && (await object.json());
  if (said) read.set(files, { at: now, said });
  return said;
}

/** Whether the database (the rows of `site`) and the bucket both belong to
 *  this site and are of the same time. */
export async function belong(env, now, site) {
  const files = await siteOfFiles(env.FILES, now);
  return (
    isOwnSite(env, site) &&
    files?.site === env.SITE &&
    files.restored === site[0].restored
  );
}

/** The checks every request goes through once the database was asked. */
export async function checkDevice({ env, now, given }, { site, device }) {
  if (!(await belong(env, now, site))) refuse(503, "not-available");
  if (!device) refuse(401, "signed-out");
}
/** After those, and the limit on requests. */
export function checkKeys({ given }, { site, device }) {
  if (device.key_set !== given.set) refuse(409, "other-set");
  if (device.proof_hash !== given.proofHash) refuse(403, "proof");
  const { restored } = site[0];
  // Only a device that starts from the beginning may not know it.
  if (given.restored !== null && given.restored !== restored)
    refuse(409, "restored", { restored });
}

/** An item as a device is told of it. */
export const itemOf = ({ id, version, state, key, size, at, locked }) => ({
  id,
  version,
  state,
  key,
  size,
  at,
  ...(state === "deleted" && { locked }),
});

/** Whether `change` ({ base, version, size, names? }) may be made; with
 *  `names`, the ids of a file's versions, it is a deletion. Gives what it
 *  costs: { rows, bytes }, the second as time. */
export function checkChange(context, seen, change) {
  const { device } = seen;
  const [site] = seen.site;
  const [row] = seen.rows;
  if (row && row.version !== change.base)
    refuse(409, "newer", { item: itemOf(row) });
  const lowest = site.restored * RESTORE_STEP;
  if (
    change.version <= change.base ||
    change.version < lowest ||
    change.version >= lowest + RESTORE_STEP
  )
    refuse(400, "bad-request");
  const more = spaceOf(change) - spaceOf(row);
  if (more > 0 && device.used + more > SPACE)
    refuse(413, "full", { used: device.used, limit: SPACE });
  const cost = {
    rows: change.names
      ? CHANGE_ROWS + NAME_ROWS * change.names.length
      : row
        ? CHANGE_ROWS
        : NEW_ROWS,
    bytes: byteTime(change.size),
  };
  checkAllowance(context, seen, cost);
  return cost;
}

/** Whether the account and the whole site may still write this much. */
export function checkAllowance({ now }, { site: [site], device }, cost) {
  const over = Math.max(
    Math.max(device.rows_until, now) + cost.rows * ROW_TIME - ROWS_AHEAD,
    Math.max(device.bytes_until, now) + cost.bytes - BYTES_AHEAD,
  );
  if (over > now)
    refuse(429, "later", { seconds: Math.ceil((over - now) / 1000) });
  const today = dayOf(now);
  if (site.sync_day === today && site.sync_rows + cost.rows > SITE_ROWS)
    refuse(429, "today", {
      seconds: Math.ceil(((today + 1) * DAY - now) / 1000),
    });
}
