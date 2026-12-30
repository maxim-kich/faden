// Making and withdrawing invitations: for whoever runs Faden, with
// scripts/invite.mjs and the secret OPERATOR_KEY. That key can do nothing
// else.
import { answer, refuse } from "./answers.js";
import { invitationEmail, mail } from "./emails.js";
import { keyedHash, randomHex, randomInvitation, sha256 } from "./hashes.js";
import { addressOf, hexOf } from "./input.js";
import { DAY, INVITATION_LASTS } from "./sign-in.js";

export const INVITATIONS_PER_DAY = 10;

export const SQL = {
  // Withdrawn ones count too.
  invite: `INSERT INTO invite (code_hash, id, made_at) SELECT ?1, ?2, ?3
    WHERE (SELECT COUNT(*) FROM invite WHERE made_at > ?3 - ${DAY}) < ${INVITATIONS_PER_DAY}`,
  withdraw: "UPDATE invite SET withdrawn = 1 WHERE id = ?1 AND used_by IS NULL",
};

async function operatorOnly({ env, request }) {
  // Never from a web page, not even our own.
  if (request.headers.has("Origin")) refuse(403, "wrong-site");
  if (!hexOf(env.OPERATOR_KEY, 32)) refuse(503, "not-available");
  const given = (request.headers.get("Authorization") ?? "").replace(
    /^Bearer /,
    "",
  );
  // By their hashes, so the time it takes says nothing about the key.
  if ((await sha256(given)) !== (await sha256(env.OPERATOR_KEY)))
    refuse(401, "operator");
}

/** POST /api/account/invitations: { email } sends it there and gives { id };
 *  without an email it gives { id, code }, to pass on by hand. */
export async function invite(context) {
  await operatorOnly(context);
  const { env, request, body, now } = context;
  const byEmail = body.email !== undefined;
  const email = addressOf(body.email);
  if (byEmail && !email) refuse(400, "bad-request");
  const code = randomInvitation();
  const id = randomHex(16);
  const db = env.ACCOUNTS;
  const added = await db
    .prepare(SQL.invite)
    .bind(await keyedHash(env, "invitation", code), id, now)
    .run();
  if (!added.meta.changes) refuse(429, "too-many");
  const shown = `${code.slice(0, 4)}-${code.slice(4)}`;
  if (!byEmail) return answer({ id, code: shown }, 201);
  try {
    const site = new URL(request.url).origin;
    // It ends in the middle of a day, so the day before is the one to name.
    const until = now + INVITATION_LASTS - DAY;
    await mail(env, email, invitationEmail(shown, site, until));
  } catch {
    await db.prepare(SQL.withdraw).bind(id).run();
    refuse(502, "not-sent");
  }
  return answer({ id }, 201);
}

/** DELETE /api/account/invitations/{id}: it can't be used any more. */
export async function withdraw(context, given) {
  await operatorOnly(context);
  const id = hexOf(given, 16) ?? refuse(404, "not-found");
  const { meta } = await context.env.ACCOUNTS.prepare(SQL.withdraw)
    .bind(id)
    .run();
  if (!meta.changes) refuse(404, "not-found");
}
