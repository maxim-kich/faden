// The writer's name, as they gave it when they joined the waitlist. It is
// copied from there the first time one of their devices asks about the account,
// and kept with it: the waitlist's entry may be deleted later. Only the
// account's own devices are told.
import { confirmedName } from "../waitlist.js";

export const SQL = {
  read: "SELECT email, first_name AS firstName, last_name AS lastName FROM account WHERE id = ?1",
  write:
    "UPDATE account SET first_name = ?2, last_name = ?3 WHERE id = ?1 AND first_name IS NULL",
};

/** The account's answer waits so long for the waitlist, and no longer. */
const WAITS = 1000;
/** What `job` gives, or null if it takes too long. */
async function inTime(job) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(resolve, WAITS, null);
  });
  try {
    return await Promise.race([job, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** { firstName, lastName }, or null. Nothing that goes wrong here stops the
 *  request: the waitlist may be out of reach, or this database may not have the
 *  columns yet. */
export async function nameOfAccount(env, account) {
  const db = env.ACCOUNTS;
  try {
    const { email, firstName, lastName } = await db
      .prepare(SQL.read)
      .bind(account)
      .first();
    if (firstName) return { firstName, lastName };
    const name = await inTime(confirmedName(env, email));
    if (name)
      await db
        .prepare(SQL.write)
        .bind(account, name.firstName, name.lastName)
        .run();
    return name;
  } catch {
    return null;
  }
}
