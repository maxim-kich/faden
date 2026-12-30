// Deleting an account, after a fresh code sent to its address. A device that
// is only signed in, one left lying around for instance, can't do it alone.
import { answer, refuse } from "./answers.js";
import { deleteCodeEmail, deletedEmail, mail } from "./emails.js";
import { keyedHash, randomCode, randomHex } from "./hashes.js";
import { codeOf, hexOf, networkOf } from "./input.js";
import { entered, signedInDevice, SQL as CODES } from "./sign-in.js";

const BEGUN =
  "EXISTS (SELECT 1 FROM attempt WHERE id_hash = ?2 AND won = 'deleting')";

export const SQL = {
  address: "SELECT email FROM account WHERE id = ?1",
  // The device may have been signed out since the code was checked. The other
  // three run in one transaction with this one, and only if it found it.
  begin: `UPDATE attempt SET won = 'deleting'
    WHERE id_hash = ?1 AND won = ?2 AND EXISTS (SELECT 1 FROM session WHERE token_hash = ?3)`,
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
    (await deleteAccount(env, device, attemptHash, won)) ??
    refuse(401, "signed-out");
  later(() => mail(env, email, deletedEmail(new URL(request.url).origin)));
}

/**
 * Deletes everything there is of an account, and gives its address for the
 * last email. The order matters once there are files:
 *
 * 1. Its mark, in the files' storage and not in this database: a database
 *    restored from an older copy then can't bring the account back. If
 *    anything after it fails, the writer deletes once more.
 * 2. The account, all at once.
 * 3. Its files.
 *
 * Nobody has files yet (cloudflare/sync/), so 1 and 3 have only their places
 * here. They have to be filled in before a site gets a bucket.
 */
async function deleteAccount(env, device, attemptHash, won) {
  // 1. The mark goes here.
  const db = env.ACCOUNTS;
  const results = await db.batch([
    db.prepare(SQL.begin).bind(attemptHash, won, device.tokenHash),
    ...[SQL.pairing, SQL.devices, SQL.account].map((sql) =>
      db.prepare(sql).bind(device.account, attemptHash),
    ),
  ]);
  // 3. The files go here.
  return results.at(-1).results[0]?.email;
}
