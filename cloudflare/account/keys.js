// What an account keeps for the writer's keys (docs/development/encryption.md):
// the name of the key set, and the account key locked with the recovery key.
// The server can open neither. The first device sets them. After that only a
// device that has the account key can change them: signing in needs no more
// than the writer's email, and must not be enough to overwrite them.
import { answer, refuse } from "./answers.js";
import { sha256 } from "./hashes.js";
import { hexOf } from "./input.js";
import { nameOfAccount } from "./name.js";
import { signedInDevice } from "./sign-in.js";

export const SQL = {
  read: "SELECT key_set, recovery, recovery_number, proof_hash FROM account WHERE id = ?1",
  // All four in one statement, and what they are checked against too: so two
  // devices at once can't both be the first, and a number never goes down.
  write: `UPDATE account SET key_set = ?3, recovery = ?4, recovery_number = ?5, proof_hash = ?6
    WHERE id = ?1 AND EXISTS (SELECT 1 FROM session WHERE token_hash = ?2)
      AND (key_set IS NULL OR (key_set = ?3 AND proof_hash = ?6 AND recovery_number < ?5))`,
};

/** What a device is told of it: null before the first. */
export const keysOf = (row) =>
  row?.key_set ? { set: row.key_set, recovery: row.recovery } : null;

/** The number of a locked account key: format 1, the number as four bytes,
 *  then what the server can't read. */
function numberOf(recovery) {
  if (!recovery?.startsWith("01")) return null;
  return parseInt(recovery.slice(2, 10), 16) || null;
}

/** GET /api/account */
export async function readAccount(context) {
  const { account, id } = await signedInDevice(context);
  const { env } = context;
  const [row, name] = await Promise.all([
    env.ACCOUNTS.prepare(SQL.read).bind(account).first(),
    nameOfAccount(env, account),
  ]);
  return answer({
    account,
    device: id,
    keys: keysOf(row),
    ...(name && { name }),
  });
}

/** PUT /api/account/keys: { set, recovery, proof } */
export async function writeKeys(context) {
  const { account, tokenHash } = await signedInDevice(context);
  const { env, body } = context;
  const set = hexOf(body.set, 16);
  const recovery = hexOf(body.recovery, 97);
  const proof = hexOf(body.proof, 32);
  const number = numberOf(recovery);
  if (!set || !number || !proof) refuse(400, "bad-request");
  const proofHash = await sha256(proof);
  const db = env.ACCOUNTS;
  // One transaction: `before` is what the second statement found.
  const [before, written] = await db.batch([
    db.prepare(SQL.read).bind(account),
    db
      .prepare(SQL.write)
      .bind(account, tokenHash, set, recovery, number, proofHash),
  ]);
  const [had] = before.results;
  if (written.meta.changes)
    return answer({ set, recovery }, had.key_set ? 200 : 201);
  // Signed out, or the account deleted, since the request began.
  if (!had?.key_set) refuse(401, "signed-out");
  const keys = keysOf(had);
  if (had.key_set !== set) refuse(409, "other-set", { keys });
  if (had.proof_hash !== proofHash) refuse(403, "proof");
  if (had.recovery === recovery) return answer(keys);
  if (had.recovery_number > number) refuse(409, "older", { keys });
  if (had.recovery_number === number) refuse(409, "different", { keys });
  refuse(401, "signed-out");
}
