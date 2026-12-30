// Signing in with a code sent by email.
//
// Asking for a code gives the device an attempt, 32 random bytes that only it
// has. The code works only with that attempt and that address. An address
// with neither an account nor an invitation gets the same answer, after the
// same work: the email goes out after the answer, so neither its words nor
// the time they take say who has an account. For the same reason the answer
// can't say that an email couldn't be sent.
import { answer, refuse } from "./answers.js";
import { codeEmail, mail, signedInEmail } from "./emails.js";
import { keyedHash, randomCode, randomHex, sha256 } from "./hashes.js";
import {
  addressOf,
  codeOf,
  deviceNameOf,
  hexOf,
  invitationOf,
  networkOf,
} from "./input.js";

const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;
export const CODE_LASTS = 10 * MINUTE;
export const TRIES = 5;
export const INVITATION_LASTS = 30 * DAY;
export const CODES_PER_INVITATION = 10;
/** An address gets this many codes in a day at once, then one each time
 *  SLOWER has passed. So nobody is ever shut out for a whole day. */
export const CODES_AT_ONCE = 5;
export const SLOWER = 90 * MINUTE;
export const CODES_PER_NETWORK = 20;
export const CODES_PER_WIDE_NETWORK = 60;
/** Without contact for this many days, a device is signed out. */
export const SIGNED_IN_DAYS = 180;

export const dayOf = (now) => Math.floor(now / DAY);

const OPEN_INVITATION =
  "used_by IS NULL AND withdrawn = 0 AND made_at > ?2 AND codes < ?3";
/** This request entered the right code: `won` has its own token's hash. */
const WON =
  "EXISTS (SELECT 1 FROM attempt WHERE id_hash = ?1 AND purpose = 'sign-in' AND won = ?2)";

export const SQL = {
  hasAccount: "SELECT 1 AS yes FROM account WHERE email = ?1",
  openInvitation: `SELECT 1 AS yes FROM invite WHERE code_hash = ?1 AND ${OPEN_INVITATION}`,
  // The limits are counted by the statement that adds the attempt, so that
  // two at once can't both be the last one allowed.
  ask: `INSERT INTO attempt (id_hash, purpose, address_hash, network_hash, wide_hash, code_hash, invite_hash, made_at)
    SELECT ?1, 'sign-in', ?2, ?3, ?4, ?5, ?6, ?7
    WHERE ((SELECT COUNT(*) FROM attempt WHERE address_hash = ?2 AND purpose = 'sign-in' AND made_at > ?7 - ${DAY}) < ${CODES_AT_ONCE}
        OR NOT EXISTS (SELECT 1 FROM attempt WHERE address_hash = ?2 AND purpose = 'sign-in' AND made_at > ?7 - ${SLOWER}))
      AND (SELECT COUNT(*) FROM attempt WHERE network_hash = ?3 AND made_at > ?7 - ${60 * MINUTE}) < ${CODES_PER_NETWORK}
      AND (SELECT COUNT(*) FROM attempt WHERE wide_hash = ?4 AND made_at > ?7 - ${60 * MINUTE}) < ${CODES_PER_WIDE_NETWORK}
      AND (?6 IS NULL OR EXISTS (SELECT 1 FROM invite WHERE code_hash = ?6 AND codes < ${CODES_PER_INVITATION}))`,
  // In one transaction with `ask`, and only if that added its row.
  countCode:
    "UPDATE invite SET codes = codes + 1 WHERE code_hash = ?1 AND EXISTS (SELECT 1 FROM attempt WHERE id_hash = ?2)",
  // Counts the try and checks it, in one statement.
  enter: `UPDATE attempt SET tries = tries + 1, won = CASE WHEN code_hash = ?2 THEN ?3 END
    WHERE id_hash = ?1 AND purpose = 'sign-in' AND won IS NULL AND tries < ${TRIES} AND made_at > ?4 - ${CODE_LASTS}
    RETURNING won IS NOT NULL AS won, ${TRIES} - tries AS left, invite_hash IS NOT NULL AS invited`,
  // The three below run in one transaction with `enter`. A statement that
  // changes nothing is no error and the next one still runs, so each checks
  // by itself that this request won.
  useInvitation: `UPDATE invite SET used_by = ?3
    WHERE ${WON} AND used_by IS NULL AND withdrawn = 0 AND made_at > ?4 - ${INVITATION_LASTS}
      AND code_hash = (SELECT invite_hash FROM attempt WHERE id_hash = ?1)
      AND NOT EXISTS (SELECT 1 FROM account WHERE email = ?5)`,
  makeAccount: `INSERT INTO account (id, email, made_at)
    SELECT ?3, ?4, ?5 WHERE ${WON} AND EXISTS (SELECT 1 FROM invite WHERE used_by = ?3)`,
  signIn: `INSERT INTO session (token_hash, id, account_id, name, made_at, seen_day)
    SELECT ?2, ?3, id, ?4, ?5, ?6 FROM account WHERE email = ?7 AND ${WON}
    RETURNING account_id`,
  session:
    "SELECT id, account_id, seen_day FROM session WHERE token_hash = ?1 AND seen_day >= ?2",
  seen: "UPDATE session SET seen_day = ?2 WHERE token_hash = ?1 AND seen_day < ?2",
  signOut: "DELETE FROM session WHERE token_hash = ?1",
  forgetAttempts: "DELETE FROM attempt WHERE made_at <= ?1",
  forgetInvitations: "DELETE FROM invite WHERE made_at <= ?1",
  forgetSessions: "DELETE FROM session WHERE seen_day < ?1",
};

/** POST /api/account/code: { email, invitation? } gives { attempt }. */
export async function askForCode({ env, request, body, now, later }) {
  const email = addressOf(body.email);
  if (!email) refuse(400, "bad-request");
  const invited = body.invitation !== undefined && body.invitation !== null;
  const invitation = invitationOf(body.invitation);
  // Mistyped so that no invitation can look like it.
  if (invited && !invitation) refuse(400, "invitation");
  const db = env.ACCOUNTS;
  const network = networkOf(request);
  const attempt = randomHex(32);
  const code = randomCode();
  const [address, near, wide, attemptHash, codeHash, inviteHash] =
    await Promise.all([
      keyedHash(env, "address", email),
      keyedHash(env, "network", network.near),
      network.wide && keyedHash(env, "network", network.wide),
      keyedHash(env, "attempt", attempt),
      keyedHash(env, "code", "sign-in", attempt, email, code),
      invited ? keyedHash(env, "invitation", invitation) : null,
    ]);
  const [account, open] = await db.batch([
    db.prepare(SQL.hasAccount).bind(email),
    db
      .prepare(SQL.openInvitation)
      .bind(inviteHash, now - INVITATION_LASTS, CODES_PER_INVITATION),
  ]);
  const add = (...values) => db.prepare(SQL.ask).bind(attemptHash, ...values);
  if (invited && !open.results.length) {
    // Whatever the address is. It counts for the network and not for the
    // address, so that typing mistakes don't use up the writer's codes.
    const added = await add(null, near, wide, null, null, now).run();
    refuse(...(added.meta.changes ? [400, "invitation"] : [429, "too-many"]));
  }
  const sends = invited || account.results.length > 0;
  const [added] = await db.batch([
    add(address, near, wide, sends ? codeHash : null, inviteHash, now),
    db.prepare(SQL.countCode).bind(inviteHash, attemptHash),
  ]);
  if (!added.meta.changes) refuse(429, "too-many");
  if (sends)
    later(() => mail(env, email, codeEmail(code, new URL(request.url).origin)));
  return answer({ attempt });
}

/** POST /api/account/sign-in: { attempt, email, code, name } gives { token,
 *  account, device }. */
export async function signIn({ env, request, body, now, later }) {
  // Everything is checked before the database is asked: a statement that
  // failed would take back the counted try with it.
  const attempt = hexOf(body.attempt, 32);
  const email = addressOf(body.email);
  const code = codeOf(body.code);
  const name = deviceNameOf(body.name);
  if (!attempt || !email || !code || !name) refuse(400, "bad-request");
  const token = randomHex(32);
  const device = randomHex(16);
  const newAccount = randomHex(16);
  const [attemptHash, codeHash, tokenHash] = await Promise.all([
    keyedHash(env, "attempt", attempt),
    keyedHash(env, "code", "sign-in", attempt, email, code),
    sha256(token),
  ]);
  const db = env.ACCOUNTS;
  const [entered, , , signedIn] = await db.batch([
    db.prepare(SQL.enter).bind(attemptHash, codeHash, tokenHash, now),
    db
      .prepare(SQL.useInvitation)
      .bind(attemptHash, tokenHash, newAccount, now, email),
    db
      .prepare(SQL.makeAccount)
      .bind(attemptHash, tokenHash, newAccount, email, now),
    db
      .prepare(SQL.signIn)
      .bind(attemptHash, tokenHash, device, name, now, dayOf(now), email),
  ]);
  const [result] = entered.results;
  // Used, too old, out of tries or never there: which one isn't said.
  if (!result) refuse(410, "code-over");
  if (!result.won) refuse(401, "wrong-code", { left: result.left });
  const [session] = signedIn.results;
  if (!session)
    // Meanwhile the invitation was used by somebody else, was withdrawn or
    // ran out; or the account was deleted.
    refuse(...(result.invited ? [409, "invitation"] : [410, "code-over"]));
  const account = session.account_id;
  if (account !== newAccount)
    later(() =>
      mail(env, email, signedInEmail(now, new URL(request.url).origin)),
    );
  return answer({ token, account, device }, 201);
}

/** The device a request comes from: { tokenHash, id, account }. */
export async function signedInDevice({ env, request, now }) {
  const [, token] =
    /^Bearer ([0-9a-f]{64})$/.exec(
      request.headers.get("Authorization") ?? "",
    ) ?? [];
  if (!token) refuse(401, "signed-out");
  const db = env.ACCOUNTS;
  const today = dayOf(now);
  const tokenHash = await sha256(token);
  const row = await db
    .prepare(SQL.session)
    .bind(tokenHash, today - SIGNED_IN_DAYS)
    .first();
  if (!row) refuse(401, "signed-out");
  if (row.seen_day < today)
    await db.prepare(SQL.seen).bind(tokenHash, today).run();
  return { tokenHash, id: row.id, account: row.account_id };
}

/** GET /api/account */
export async function readAccount(context) {
  const { account, id } = await signedInDevice(context);
  return answer({ account, device: id });
}

/** DELETE /api/account/devices/this */
export async function signOut(context) {
  const { tokenHash } = await signedInDevice(context);
  await context.env.ACCOUNTS.prepare(SQL.signOut).bind(tokenHash).run();
}
