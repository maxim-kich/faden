// Deleting an account: one request of a signed-in device, after the writer said
// yes in the app. Whoever holds such a device, unlocked, can do it. The email
// about it is how the owner of the address learns of it.
import { belong, SQL as LOOK } from "../sync/check.js";
import { eraseAll, GONE, markDeleted } from "../sync/erase.js";
import { refuse } from "./answers.js";
import { deletedEmail, mail } from "./emails.js";
import { hexOf } from "./input.js";
import { signedInDevice } from "./sign-in.js";

const NOTED = "EXISTS (SELECT 1 FROM gone WHERE account_id = ?1)";

export const SQL = {
  anyItem: "SELECT 1 AS yes FROM item WHERE account_id = ?1 LIMIT 1",
  isGone: `SELECT 1 AS yes WHERE ${GONE}`,
  // The device may have been signed out since it was checked, or the account
  // deleted by another one. The other three run in one transaction with this
  // one, and only if it found the device.
  note: `INSERT INTO gone (account_id, at) SELECT account_id, ?3 FROM session
    WHERE token_hash = ?2 AND account_id = ?1`,
  pairing: `DELETE FROM pairing WHERE account_id = ?1 AND ${NOTED}`,
  devices: `DELETE FROM session WHERE account_id = ?1 AND ${NOTED}`,
  account: `DELETE FROM account WHERE id = ?1 AND ${NOTED} RETURNING email`,
};

/**
 * POST /api/account/delete: { account }. Done, too, if that account was
 * deleted before, whoever asks: a device whose answer got lost has no sign-in
 * any more, and finds out in this way. Only devices know the id.
 *
 * The order matters:
 *
 * 1. Its mark, in the bucket and not in this database: a database restored
 *    from an older copy then can't bring the account back.
 * 2. The account, all at once, and a note that it is gone.
 * 3. Its files, which nobody waits for. The hourly run does what is left.
 *
 * If it stops after 1, the mark stays: whether the account was deleted all the
 * same, the hourly run finds out (cloudflare/sync/clean-up.js).
 */
export async function deleteAccount(context) {
  const { env, request, body, now, later } = context;
  const db = env.ACCOUNTS;
  const account = hexOf(body.account, 16) ?? refuse(400, "bad-request");
  const isGone = async () =>
    Boolean(await db.prepare(SQL.isGone).bind(account).first());
  let device;
  try {
    device = await signedInDevice(context);
  } catch (error) {
    if (await isGone()) return;
    throw error;
  }
  if (device.account !== account) refuse(400, "bad-request");
  const hasFiles = await filesOf(env, account, now);
  if (hasFiles) await markDeleted(env, account, now, false);
  const results = await db.batch([
    db.prepare(SQL.note).bind(account, device.tokenHash, now),
    ...[SQL.pairing, SQL.devices, SQL.account].map((sql) =>
      db.prepare(sql).bind(account),
    ),
  ]);
  const email = results.at(-1).results[0]?.email;
  if (!email && !(await isGone())) refuse(401, "signed-out");
  // Also if another request was first: this one's mark may have come later.
  if (hasFiles)
    later(async () => {
      await markDeleted(env, account, now, true);
      await eraseAll(env, account, now);
    });
  if (email)
    later(() => mail(env, email, deletedEmail(new URL(request.url).origin)));
}

/** Whether there is a bucket to delete files from. An account that has some
 *  isn't deleted while the bucket can't be reached. */
async function filesOf(env, account, now) {
  const db = env.ACCOUNTS;
  if (env.FILES) {
    const { results } = await db.prepare(LOOK.site).all();
    return (await belong(env, now, results)) || refuse(503, "not-available");
  }
  const item = await db.prepare(SQL.anyItem).bind(account).first();
  return item ? refuse(503, "not-available") : false;
}
