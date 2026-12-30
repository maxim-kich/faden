// Making and withdrawing invitations: for whoever runs Faden, with
// scripts/invite.mjs and the secret OPERATOR_KEY. That key can do nothing
// else.
//
// An invitation is for an address. The email about it holds no secret: only
// who gets the address's emails can sign in with it.
import { answer, refuse } from "./answers.js";
import { invitationEmail, mail } from "./emails.js";
import { randomHex, sha256 } from "./hashes.js";
import { addressOf, hexOf } from "./input.js";
import { DAY, INVITATION_LASTS, invitedHash } from "./sign-in.js";

export const INVITATIONS_PER_DAY = 10;

export const SQL = {
  // Withdrawn ones count too.
  invite: `INSERT INTO invite (id, address_hash, made_at) SELECT ?1, ?2, ?3
    WHERE (SELECT COUNT(*) FROM invite WHERE made_at > ?3 - ${DAY}) < ${INVITATIONS_PER_DAY}`,
  // With every other one the address has: it isn't invited any more.
  withdraw: `UPDATE invite SET withdrawn = 1 WHERE used_by IS NULL
    AND address_hash = (SELECT address_hash FROM invite WHERE id = ?1)`,
  // One sent before stays good.
  withdrawOne: "UPDATE invite SET withdrawn = 1 WHERE id = ?1",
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

/** POST /api/account/invitations: { email } gives { id }. */
export async function invite(context) {
  await operatorOnly(context);
  const { env, request, body, now } = context;
  const email = addressOf(body.email) ?? refuse(400, "bad-request");
  const id = randomHex(16);
  const db = env.ACCOUNTS;
  const added = await db
    .prepare(SQL.invite)
    .bind(id, await invitedHash(env, email), now)
    .run();
  if (!added.meta.changes) refuse(429, "too-many");
  try {
    const site = new URL(request.url).origin;
    // It ends in the middle of a day, so the day before is the one to name.
    const until = now + INVITATION_LASTS - DAY;
    await mail(env, email, invitationEmail(email, site, until));
  } catch {
    await db.prepare(SQL.withdrawOne).bind(id).run();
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
