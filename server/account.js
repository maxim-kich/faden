// The account server of the local server (`npm start`, and previews of a
// branch): the Worker's own code (cloudflare/account/ and cloudflare/sync/),
// with a database and a bucket in memory until the server stops. No email is sent: it is shown on the
// terminal, with its code. scripts/invite.mjs makes an invitation here too.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { account } from "../cloudflare/account/index.js";
import { isSyncPath, sync } from "../cloudflare/sync/index.js";
import { openD1 } from "./d1.js";
import { openR2 } from "./r2.js";

/** No secret: it opens only a server on this computer. */
export const LOCAL_OPERATOR_KEY = "0".repeat(64);

const folder = new URL("../cloudflare/migrations-accounts/", import.meta.url);
export const accountTables = () =>
  readdirSync(folder)
    .sort()
    .map((name) => readFileSync(new URL(name, folder), "utf8"));

/** Answers an Express request whose body is still bytes. */
export function localAccounts(
  show = ({ to, subject, text }) =>
    console.log(`Email, not sent. To ${to}: ${subject}\n\n${text}\n`),
) {
  const env = {
    SITE: "staging",
    ACCOUNTS: openD1([
      ...accountTables(),
      "INSERT INTO site (name) VALUES ('staging')",
    ]),
    ACCOUNT_SECRET: randomBytes(32).toString("hex"),
    OPERATOR_KEY: LOCAL_OPERATOR_KEY,
    MAIL: show,
    FILES: openR2({ site: JSON.stringify({ site: "staging", restored: 0 }) }),
  };
  return async (req, res) => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers))
      if (typeof value === "string") headers.set(name, value);
    headers.set("CF-Connecting-IP", req.socket.remoteAddress ?? "");
    // The server has checked that an Origin has this very host. Behind
    // something that adds https, only the Origin knows about that.
    const site = req.headers.origin ?? `${req.protocol}://${req.headers.host}`;
    const address = new URL(req.originalUrl, site);
    const answer = await (isSyncPath(address.pathname) ? sync : account)(
      new Request(address, {
        method: req.method,
        headers,
        ...(Buffer.isBuffer(req.body) && req.body.length && { body: req.body }),
      }),
      env,
      { waitUntil() {} },
    );
    res.status(answer.status);
    for (const [name, value] of answer.headers) res.setHeader(name, value);
    res.end(Buffer.from(await answer.arrayBuffer()));
  };
}
