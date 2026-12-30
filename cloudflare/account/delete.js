// Deleting an account, after a fresh code sent to its address. A device that
// is only signed in, one left lying around for instance, can't do it alone.
import { belong, SQL as LOOK } from "../sync/check.js";
import { eraseAll, markDeleted } from "../sync/erase.js";
import { answer, refuse } from "./answers.js";
import { deleteCodeEmail, deletedEmail, mail } from "./emails.js";
import { keyedHash, randomCode, randomHex } from "./hashes.js";
import { codeOf, hexOf, networkOf } from "./input.js";
import { entered, signedInDevice, SQL as CODES } from "./sign-in.js";

const BEGUN =
  "EXISTS (SELECT 1 FROM attempt WHERE id_hash = ?2 AND won = 'deleting')";

export const SQL = {
  anyItem: "SELECT 1 AS yes FROM item WHERE account_id = ?1 LIMIT 1",
  address: "SELECT email FROM account WHERE id = ?1",
  // The device may have been signed out since the code was checked. The other
  // four run in one transaction with this one, and only if it found it.
  begin: `UPDATE attempt SET won = 'deleting'
    WHERE id_hash = ?1 AND won = ?2 AND EXISTS (SELECT 1 FROM session WHERE token_hash = ?3)`,
  gone: `INSERT INTO gone (account_id, at) SELECT ?1, ?3 WHERE ${BEGUN}`,
  pairing: `DELETE FROM pairing WHERE account_id = ?1 AND ${BEGUN}`,
  devices: `DELETE FROM session WHERE account_id = ?1 AND ${BEGUN}`,
  account: `DELETE FROM account WHERE id = ?1 AND ${BEGUN} RETURNING email`,
};

/** Works only for this account, on this device, with this attempt. */
const codeHashOf = (env, attempt, device, code) =>
  keyedHash(env, "code", "delete", attempt, device.account, device.id, code);

/** POST /api/account/delete-code gives { attempt }. The writer is signed in,
 *  so this one can say that the email wasn't sent. */
export async function askToDelete(context) {
  const device = await signedInDevice(context);
  const { env, request, now } = context;
  const db = env.ACCOUNTS;
  const account = await db.prepare(SQL.address).bind(device.account).first();
  if (!account) refuse(401, "signed-out");
  const network = networkOf(request);
  const attempt = randomHex(32);
  const code = randomCode();
  const values = await Promise.all([
    keyedHash(env, "attempt", attempt),
    // Counted by the account, apart from the codes to sign in: so nobody
    // who isn't signed in can use these up.
    keyedHash(env, "account", device.account),
    keyedHash(env, "network", network.near),
    network.wide && keyedHash(env, "network", network.wide),
    codeHashOf(env, attempt, device, code),
  ]);
  const added = await db
    .prepare(CODES.ask)
    .bind(...values, null, now, "delete")
    .run();
  if (!added.meta.changes) refuse(429, "too-many");
  try {
    await mail(
      env,
      account.email,
      deleteCodeEmail(code, new URL(request.url).origin),
    );
  } catch {
    refuse(502, "not-sent");
  }
  return answer({ attempt });
}

/** POST /api/account/delete: { attempt, code } */
export async function deleteWithCode(context) {
  const device = await signedInDevice(context);
  const { env, request, body, now, later } = context;
  const attempt = hexOf(body.attempt, 32);
  const code = codeOf(body.code);
  if (!attempt || !code) refuse(400, "bad-request");
  const attemptHash = await keyedHash(env, "attempt", attempt);
  // Only marks the code as used, by this request.
  const won = randomHex(32);
  const { results } = await env.ACCOUNTS.prepare(CODES.enter)
    .bind(
      attemptHash,
      await codeHashOf(env, attempt, device, code),
      won,
      now,
      "delete",
    )
    .run();
  entered(results);
  const email =
    (await deleteAccount(context, device, attemptHash, won)) ??
    refuse(401, "signed-out");
  later(() => mail(env, email, deletedEmail(new URL(request.url).origin)));
}

/**
 * Deletes everything there is of an account, and gives its address for the
 * last email. The order matters:
 *
 * 1. Its mark, in the bucket and not in this database: a database restored
 *    from an older copy then can't bring the account back.
 * 2. The account, all at once, and a note that it is gone.
 * 3. Its files, which nobody waits for. The hourly run does what is left.
 *
 * If it stops after 1, the mark stays: whether the account was deleted all the
 * same, the hourly run finds out (cloudflare/sync/clean-up.js).
 */
async function deleteAccount(context, device, attemptHash, won) {
  const { env, now, later } = context;
  const { account } = device;
  const db = env.ACCOUNTS;
  const hasFiles = await filesOf(env, account, now);
  if (hasFiles) await markDeleted(env, account, now, false);
  const results = await db.batch([
    db.prepare(SQL.begin).bind(attemptHash, won, device.tokenHash),
    db.prepare(SQL.gone).bind(account, attemptHash, now),
    ...[SQL.pairing, SQL.devices, SQL.account].map((sql) =>
      db.prepare(sql).bind(account, attemptHash),
    ),
  ]);
  const email = results.at(-1).results[0]?.email;
  if (email && hasFiles)
    later(async () => {
      await markDeleted(env, account, now, true);
      await eraseAll(env, account, now);
    });
  return email;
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
