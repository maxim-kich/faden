// Adding a device: passes four messages between two signed-in devices of one
// account (docs/development/encryption.md, "Adding a device"). The server
// can't open the last, which has the account key, and the devices don't trust
// it: what is checked here only keeps order.
//
// 1 and 3 come from the new device; 2 and 4 from one other, the old one. After
// wrong digits it stops the pairing, and the new one starts the next. The
// same bytes may come again, as after a lost answer. Other bytes for a
// message that is there are refused.
import { answer, refuse } from "./answers.js";
import { randomHex, sha256 } from "./hashes.js";
import { hexOf } from "./input.js";
import { signedInDevice } from "./sign-in.js";

export const PAIRING_LASTS = 10 * 60_000;

/** The bytes each message has, at least and at most. */
const LENGTHS = { 1: [84, 283], 2: [83, 83], 3: [34, 34], 4: [66, 66] };

const SIGNED_IN = "EXISTS (SELECT 1 FROM session WHERE token_hash = ?3)";
const OPEN = `id = ?1 AND account_id = ?2 AND made_at > ?5 - ${PAIRING_LASTS}`;

export const SQL = {
  // Whatever was there before goes, unless this is the same start again.
  start: `INSERT INTO pairing (account_id, id, new_device, made_at, message_1)
    SELECT account_id, ?2, id, ?3, ?4 FROM session WHERE token_hash = ?1
    ON CONFLICT (account_id) DO UPDATE SET id = excluded.id, new_device = excluded.new_device,
      old_device = NULL, made_at = excluded.made_at, message_1 = excluded.message_1,
      message_2 = NULL, message_3 = NULL, message_4 = NULL
    WHERE new_device <> excluded.new_device OR message_1 <> excluded.message_1
      OR made_at <= excluded.made_at - ${PAIRING_LASTS}`,
  started:
    "SELECT id FROM pairing WHERE account_id = ?1 AND new_device = ?2 AND message_1 = ?3",
  // For the old device: what another device started and no third one answered.
  waiting: `SELECT id, message_1 FROM pairing WHERE account_id = ?1 AND new_device <> ?2
    AND (old_device IS NULL OR old_device = ?2) AND made_at > ?3 - ${PAIRING_LASTS}`,
  read: `SELECT * FROM pairing WHERE id = ?1 AND account_id = ?2 AND made_at > ?3 - ${PAIRING_LASTS}`,
  signedIn:
    "SELECT key_set, recovery, proof_hash FROM account WHERE id = ?1 AND EXISTS (SELECT 1 FROM session WHERE token_hash = ?2)",
  stop: "DELETE FROM pairing WHERE id = ?1 AND account_id = ?2",
  forget: "DELETE FROM pairing WHERE made_at <= ?1",
  // Who may send each message, and when, is in its statement.
  // ?1 pairing, ?2 account, ?3 token, ?4 device, ?5 now, ?6 message.
  2: `UPDATE pairing SET message_2 = ?6, old_device = ?4
    WHERE ${OPEN} AND ${SIGNED_IN} AND new_device <> ?4 AND message_2 IS NULL
      AND EXISTS (SELECT 1 FROM account WHERE id = ?2 AND key_set = ?7 AND proof_hash = ?8)`,
  3: `UPDATE pairing SET message_3 = ?6
    WHERE ${OPEN} AND ${SIGNED_IN} AND new_device = ?4 AND message_2 IS NOT NULL AND message_3 IS NULL`,
  4: `UPDATE pairing SET message_4 = ?6
    WHERE ${OPEN} AND ${SIGNED_IN} AND old_device = ?4 AND message_3 IS NOT NULL AND message_4 IS NULL`,
};

/** Message `number` as hex: protocol 2, its type, and a length it can have. */
function messageOf(value, number) {
  const [least, most] = LENGTHS[number];
  const length = typeof value === "string" ? value.length / 2 : 0;
  return Number.isInteger(length) &&
    length >= least &&
    length <= most &&
    value.startsWith(`020${number}`)
    ? hexOf(value, length)
    : null;
}

/** POST /api/account/pairing: { message }, the first, from the new device. */
export async function startPairing(context) {
  const { account, id, tokenHash } = await signedInDevice(context);
  const message = messageOf(context.body.message, 1);
  if (!message) refuse(400, "bad-request");
  const db = context.env.ACCOUNTS;
  const [, started] = await db.batch([
    db.prepare(SQL.start).bind(tokenHash, randomHex(16), context.now, message),
    db.prepare(SQL.started).bind(account, id, message),
  ]);
  const [pairing] = started.results;
  if (!pairing) refuse(401, "signed-out");
  return answer({ pairing: pairing.id }, 201);
}

/** GET /api/account/pairing: for the old device, after Add a device. */
export async function waitingPairing(context) {
  const { account, id } = await signedInDevice(context);
  const row = await context.env.ACCOUNTS.prepare(SQL.waiting)
    .bind(account, id, context.now)
    .first();
  return answer(
    row ? { pairing: row.id, message: row.message_1 } : { pairing: null },
  );
}

const messagesOf = (row) =>
  [row.message_1, row.message_2, row.message_3, row.message_4].filter(Boolean);

/** GET /api/account/pairing/{id}: the messages so far, for its two devices. */
export async function readPairing(context, pairing) {
  const { account, id } = await signedInDevice(context);
  const row = await context.env.ACCOUNTS.prepare(SQL.read)
    .bind(pairing, account, context.now)
    .first();
  if (!row || (row.new_device !== id && row.old_device !== id))
    refuse(404, "not-found");
  return answer({ messages: messagesOf(row) });
}

/** PUT /api/account/pairing/{id}/{2, 3 or 4}: { message }. The second gives
 *  the new device a key set to trust, so it needs the proof as well. */
export async function passMessage(context, pairing, number) {
  const { account, id, tokenHash } = await signedInDevice(context);
  if (!["2", "3", "4"].includes(number)) refuse(404, "not-found");
  const { env, body, now } = context;
  const message = messageOf(body.message, number);
  if (!message) refuse(400, "bad-request");
  const more = [];
  if (number === "2") {
    const proof = hexOf(body.proof, 32) ?? refuse(400, "bad-request");
    // After protocol and type come the 16 bytes of the key set.
    more.push(message.slice(4, 36), await sha256(proof));
  }
  const db = env.ACCOUNTS;
  const [passed, found, signedIn] = await db.batch([
    db
      .prepare(SQL[number])
      .bind(pairing, account, tokenHash, id, now, message, ...more),
    db.prepare(SQL.read).bind(pairing, account, now),
    db.prepare(SQL.signedIn).bind(account, tokenHash),
  ]);
  if (passed.meta.changes) return;
  const [row] = found.results;
  const [keys] = signedIn.results;
  if (!keys) refuse(401, "signed-out");
  if (!row) refuse(404, "not-found");
  if (number === "2") {
    if (row.new_device === id) refuse(403, "wrong-device");
    if (keys.key_set !== more[0]) refuse(409, "other-set");
    if (keys.proof_hash !== more[1]) refuse(403, "proof");
    if (row.old_device !== id) refuse(409, "taken");
  } else if ((number === "3" ? row.new_device : row.old_device) !== id)
    refuse(403, "wrong-device");
  const there = row[`message_${number}`];
  if (!there) refuse(409, "out-of-order");
  if (there !== message) refuse(409, "changed");
}

/** DELETE /api/account/pairing/{id}: wrong digits, Cancel, or finished. */
export async function stopPairing(context, pairing) {
  const { account } = await signedInDevice(context);
  await context.env.ACCOUNTS.prepare(SQL.stop).bind(pairing, account).run();
}
