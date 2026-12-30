// What the tests of the accounts share: the server's own code
// (cloudflare/account/) on SQLite with the real tables, and a clock.
import assert from "node:assert/strict";
import { account as handle } from "../cloudflare/account/index.js";
import { accountTables } from "../server/account.js";
import { openD1 } from "../server/d1.js";

export const SITE = "https://writer.fdn.md";
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const START = Date.parse("2027-01-04T10:00:00Z");
export const OPERATOR = "ab".repeat(32);

/** The code on a line of its own in an email's text. */
export const codeIn = (text) =>
  text
    ?.match(/^(\d{4}) (\d{4})$/m)
    ?.slice(1)
    .join("");

/** A site with accounts, its clock (`now`) and the emails it sent. */
export function site(more = {}) {
  const db = openD1([
    ...accountTables(),
    "INSERT INTO site (name) VALUES ('live')",
  ]);
  const w = { db, now: START, mails: [], jobs: [], answers: [] };
  w.env = {
    ACCOUNTS: db,
    SITE: "live",
    ACCOUNT_SECRET: "s".repeat(32),
    OPERATOR_KEY: OPERATOR,
    MAIL: async (mail) => w.mails.push(mail),
    ...more,
  };
  w.ask = async (method, path, body, { token, headers, at } = {}) => {
    const response = await handle(
      new Request(`${SITE}/api/account${path}`, {
        method,
        headers: {
          "CF-Connecting-IP": "192.0.2.1",
          ...(body && { "Content-Type": "application/json" }),
          ...(token && { Authorization: `Bearer ${token}` }),
          ...headers,
        },
        ...(body && {
          body: typeof body === "string" ? body : JSON.stringify(body),
        }),
      }),
      w.env,
      { waitUntil: (job) => w.jobs.push(job) },
      at ?? w.now,
    );
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
    const text = await response.text();
    w.answers.push(text);
    return [response.status, text ? JSON.parse(text) : null];
  };
  /** All emails that were to go out have. */
  w.sent = async () => {
    await Promise.all(w.jobs);
    return w.mails;
  };
  w.invite = async (email) =>
    (await w.ask("POST", "/invitations", { email }, { token: OPERATOR }))[1];
  w.askCode = async (email, invitation, from) => {
    const answer = await w.ask(
      "POST",
      "/code",
      { email, invitation },
      { headers: from && { "CF-Connecting-IP": from } },
    );
    await w.sent();
    const code = codeIn(w.mails.at(-1)?.text);
    return { answer, attempt: answer[1].attempt, code };
  };
  w.enter = ({ attempt, code }, email, name = "Mac, Safari") =>
    w.ask("POST", "/sign-in", { attempt, email, code, name });
  /** Signs in with an address that has an account or not yet. */
  w.join = async (email) => {
    const { code } = await w.invite();
    const [status, body] = await w.enter(await w.askCode(email, code), email);
    assert.equal(status, 201);
    return body;
  };
  w.rows = async (table) =>
    (await db.prepare(`SELECT * FROM ${table}`).all()).results;
  return w;
}
export const error = (word) => ({ error: word });
export const ADA = "ada@example.com";
export const wrong = (code) =>
  String((Number(code) + 1) % 1e8).padStart(8, "0");
