// The statements of saving, deleting and clearing. Each time they run in one
// transaction. The first decides for all of them, on the row of the account:
// if every condition holds it leaves this request's mark (`act`) there, and
// the others do something only if they find it. A statement that changes
// nothing is no error.
//
// ?1 is always the account and ?2 the mark, which also names the new file.
import {
  BYTES_AHEAD,
  LEAST_SPACE,
  ROW_TIME,
  ROWS_AHEAD,
  SITE_ROWS,
  SPACE,
} from "./limits.js";

const MINE = "EXISTS (SELECT 1 FROM account WHERE id = ?1 AND act = ?2)";
const HAD = `COALESCE((SELECT MAX(${LEAST_SPACE}, size) FROM item WHERE account_id = ?1 AND id = ?11), 0)`;
const HAS = `MAX(${LEAST_SPACE}, ?13)`;
const ROWS_UNTIL = `MAX(rows_until, ?8) + ?9 * ${ROW_TIME}`;
const BYTES_UNTIL = "MAX(bytes_until, ?8) + ?14";

/**
 * All that has to hold at the very moment of saving. Each was checked before
 * the file was taken (check.js), but that can be a minute ago.
 *
 * ?3 the token's hash, ?4 the last day that still counts, ?5 the key set,
 * ?6 the proof's hash, ?7 `restored`, ?8 now, ?9 the rows it costs, ?10
 * today, ?11 the item, ?12 the version it builds on, ?13 its size, ?14 the
 * time its bytes cost.
 */
export const MAY = {
  set: "key_set = ?5",
  proof: "proof_hash = ?6",
  session:
    "EXISTS (SELECT 1 FROM session WHERE token_hash = ?3 AND account_id = ?1 AND seen_day >= ?4)",
  restored: "EXISTS (SELECT 1 FROM site WHERE restored = ?7)",
  // Without a row the server knows less than the device, after a restore for
  // instance, and takes what it gets.
  base: "COALESCE((SELECT version FROM item WHERE account_id = ?1 AND id = ?11), ?12) = ?12",
  // What needs no more space than before is taken also in a full account.
  space: `(${HAS} <= ${HAD} OR used + ${HAS} - ${HAD} <= ${SPACE})`,
  rows: `${ROWS_UNTIL} <= ?8 + ${ROWS_AHEAD}`,
  bytes: `${BYTES_UNTIL} <= ?8 + ${BYTES_AHEAD}`,
  site: `EXISTS (SELECT 1 FROM site WHERE sync_day <> ?10 OR sync_rows + ?9 <= ${SITE_ROWS})`,
};

/** It can't be noted twice; if it ever is, the later one counts. */
const NOTED =
  "ON CONFLICT (account_id, id, save) DO UPDATE SET since = excluded.since";

/** How many deleted files without versions one run is done with. */
export const NONE = 1000;
/** How many versions one transaction empties. */
export const EMPTIED = 500;
/** The next of them, in the same order for each statement. By itself the
 *  database would read all items of the account. */
const NEXT = (columns) =>
  `SELECT ${columns} FROM item INDEXED BY item_file WHERE account_id = ?1 AND file = ?3 AND state = 'there' ORDER BY id LIMIT ${EMPTIED}`;

export const SQL = {
  decide: `UPDATE account SET act = ?2, seq = seq + 1, used = used + ${HAS} - ${HAD},
      rows_until = ${ROWS_UNTIL}, bytes_until = ${BYTES_UNTIL}
    WHERE id = ?1 AND ${Object.values(MAY).join(" AND ")}
    RETURNING used`,
  // ?3 the item, ?4 now. The file that is replaced stays for some days. Not
  // this request's own, should the database ever run all of it twice.
  keepOld: `INSERT INTO old_copy (account_id, id, save, since)
    SELECT account_id, id, save, ?4 FROM item
    WHERE account_id = ?1 AND id = ?3 AND state = 'there' AND save <> ?2 AND ${MINE} ${NOTED}`,
  // ?3 the item, ?4 its version, ?5 the state, ?6 the key, ?7 the size, ?8 the
  // locked deletion, ?9 now, ?10 when to clear its versions.
  write: `INSERT INTO item (account_id, id, version, seq, state, key, save, size, locked, changed_at, clear_at)
    SELECT id, ?3, ?4, seq, ?5, ?6, ?2, ?7, ?8, ?9, ?10 FROM account WHERE id = ?1 AND act = ?2
    ON CONFLICT (account_id, id) DO UPDATE SET version = excluded.version, seq = excluded.seq,
      state = excluded.state, key = excluded.key, save = excluded.save, size = excluded.size,
      locked = excluded.locked, changed_at = excluded.changed_at, file = NULL, clear_at = excluded.clear_at`,
  // ?3 the file, ?4 the ids of its versions as JSON. It is a fact about each
  // version and does nothing by itself.
  name: `UPDATE item SET file = ?3
    WHERE account_id = ?1 AND id IN (SELECT value FROM json_each(?4))
      AND id <> ?3 AND state = 'there' AND file IS NOT ?3 AND ${MINE}`,
  // ?3 today, ?4 the rows.
  count: `UPDATE site SET sync_rows = CASE WHEN sync_day = ?3 THEN sync_rows ELSE 0 END + ?4, sync_day = ?3
    WHERE ${MINE}`,

  // Naming alone, before `name` and `count`. ?3 to ?10 as in MAY. It costs the
  // same if none is left to name: looking for them reads much.
  mayName: `UPDATE account SET act = ?2, rows_until = ${ROWS_UNTIL}
    WHERE id = ?1 AND ${[MAY.set, MAY.proof, MAY.session, MAY.restored, MAY.rows, MAY.site].join(" AND ")}`,

  // Deleted files that have no versions, all at once. ?1 now.
  clearNone: `UPDATE item SET clear_at = NULL WHERE (account_id, id) IN
    (SELECT account_id, id FROM item f WHERE clear_at < ?1
      AND NOT EXISTS (SELECT 1 FROM item v WHERE v.account_id = f.account_id AND v.file = f.id)
      LIMIT ${NONE})`,
  // Clearing the versions of a file that was deleted long ago, some at a time.
  // ?3 the file, ?4 now. That it is still deleted is part of the first.
  clear: `UPDATE account SET act = ?2,
      seq = seq + (SELECT COUNT(*) FROM (${NEXT("1")})),
      used = used - (SELECT COALESCE(SUM(MAX(${LEAST_SPACE}, size) - ${LEAST_SPACE}), 0) FROM (${NEXT("size")}))
    WHERE id = ?1 AND EXISTS (SELECT 1 FROM item WHERE account_id = ?1 AND id = ?3 AND state = 'deleted' AND clear_at < ?4)`,
  keepCleared: `INSERT INTO old_copy (account_id, id, save, since)
    SELECT account_id, id, save, ?4 FROM (${NEXT("account_id, id, save")}) WHERE ${MINE} ${NOTED}`,
  // The version number stays. Each gets a place of its own in the list.
  empty: `UPDATE item SET state = 'emptied', size = 0, seq = n.seq, changed_at = ?4, file = NULL
    FROM (SELECT i.id AS id, a.seq + 1 - ROW_NUMBER() OVER (ORDER BY i.id DESC) AS seq
      FROM (${NEXT("id")}) i, account a WHERE a.id = ?1 AND a.act = ?2) n
    WHERE item.account_id = ?1 AND item.id = n.id`,
  cleared: `UPDATE item SET clear_at = NULL
    WHERE account_id = ?1 AND id = ?3 AND clear_at < ?4 AND ${MINE}
      AND NOT EXISTS (SELECT 1 FROM item v INDEXED BY item_file WHERE v.account_id = ?1 AND v.file = ?3 AND v.state = 'there')`,
};
