// What /api/account and /api/sync ask before anything else: is it a page of
// this site, and is everything there and open?
import { refuse } from "./answers.js";
import { canMail } from "./emails.js";

const enough = (secret) =>
  typeof secret === "string" && new TextEncoder().encode(secret).length >= 32;

/** Only pages of this very site. A browser sends no Origin when a page reads
 *  from its own site, but says so in Sec-Fetch-Site. There are no CORS
 *  headers, so another page can't send the token or JSON at all. */
export function refuseOthers(request) {
  const origin = request.headers.get("Origin");
  const site = request.headers.get("Sec-Fetch-Site");
  if (
    (origin !== null && origin !== new URL(request.url).origin) ||
    (site !== null && site !== "same-origin")
  )
    refuse(403, "wrong-site");
}

/** The operator closes accounts and sync together, while the database is
 *  restored for instance. */
export const isClosed = (env) => Boolean(env.ACCOUNTS_CLOSED);

/** Without the database, the secret or a way to send emails there are no
 *  accounts. */
export function refuseClosed(env) {
  if (
    isClosed(env) ||
    !env.ACCOUNTS ||
    !enough(env.ACCOUNT_SECRET) ||
    !canMail(env)
  )
    refuse(503, "not-available");
}

/** Whether the rows of `site` name this site, and only this. */
export const isOwnSite = (env, rows) =>
  Boolean(env.SITE && rows.length === 1 && rows[0].name === env.SITE);
