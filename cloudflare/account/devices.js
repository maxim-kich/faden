// The signed-in devices of an account: the list, their names, and signing one
// out.
import { answer, refuse } from "./answers.js";
import { deviceNameOf, hexOf } from "./input.js";
import { dayOf, SIGNED_IN_DAYS, signedInDevice } from "./sign-in.js";

export const SQL = {
  list: "SELECT id, name, made_at, seen_day FROM session WHERE account_id = ?1 AND seen_day >= ?2 ORDER BY made_at, id",
  rename: "UPDATE session SET name = ?3 WHERE account_id = ?1 AND id = ?2",
  signOut: "DELETE FROM session WHERE account_id = ?1 AND id = ?2",
  // Before the device goes, so that it can't finish what it began.
  stopPairing:
    "DELETE FROM pairing WHERE account_id = ?1 AND (new_device = ?2 OR old_device = ?2)",
};

/** GET /api/account/devices */
export async function listDevices(context) {
  const { account, id } = await signedInDevice(context);
  const { env, now } = context;
  const { results } = await env.ACCOUNTS.prepare(SQL.list)
    .bind(account, dayOf(now) - SIGNED_IN_DAYS)
    .all();
  return answer({
    devices: results.map((device) => ({
      id: device.id,
      name: device.name,
      added: device.made_at,
      seenDay: device.seen_day,
      this: device.id === id,
    })),
  });
}

/** PATCH /api/account/devices/{id}: { name } */
export async function renameDevice(context, given) {
  const { account } = await signedInDevice(context);
  const name = deviceNameOf(context.body.name);
  if (!name) refuse(400, "bad-request");
  const id = hexOf(given, 16) ?? refuse(404, "not-found");
  const { meta } = await context.env.ACCOUNTS.prepare(SQL.rename)
    .bind(account, id, name)
    .run();
  if (!meta.changes) refuse(404, "not-found");
}

/** DELETE /api/account/devices/{id}, or /devices/this. One that is gone
 *  already is no error. */
export async function signOutDevice(context, given) {
  const device = await signedInDevice(context);
  const id =
    given === "this"
      ? device.id
      : (hexOf(given, 16) ?? refuse(404, "not-found"));
  const db = context.env.ACCOUNTS;
  await db.batch([
    db.prepare(SQL.stopPairing).bind(device.account, id),
    db.prepare(SQL.signOut).bind(device.account, id),
  ]);
}
