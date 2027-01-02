// What the tests of the locked files share: a site with accounts
// (account-site.js) and a bucket, and devices that ask as the app will.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { sha256 } from "../cloudflare/account/hashes.js";
import { sync } from "../cloudflare/sync/index.js";
import { openR2 } from "../server/r2.js";
import { ADA, site as accounts, SITE } from "./account-site.js";
import { loadTs } from "./load-ts.js";

export const keys = await loadTs("keys/index.ts");
export const hex = (bytes) => Buffer.from(bytes).toString("hex");
export const sumOf = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");
export const id = (n) => n.toString(16).padStart(32, "0");
export const KEY = "ab".repeat(61);
export const LOCKED = "0a".repeat(150);
/** Bytes nobody could open: most tests need no more. */
export const some = (length = 100) => new Uint8Array(length).fill(7);

export async function site(more = {}) {
  const w = accounts(more);
  const files = openR2({ site: '{"site":"live","restored":0}' }, () => w.now);
  w.files = files.files;
  /** Runs once, while a file is on its way to the bucket. */
  w.meanwhile = null;
  w.env.FILES = {
    ...files,
    async put(...given) {
      const run = w.meanwhile;
      w.meanwhile = null;
      await run?.();
      return files.put(...given);
    },
  };
  /** A request as it is: { headers, body }. Gives the answer itself. */
  w.fetch = async (method, path, { headers, body } = {}) => {
    const response = await sync(
      new Request(`${SITE}/api/sync${path}`, {
        method,
        headers: { "CF-Connecting-IP": "192.0.2.1", ...headers },
        body,
      }),
      w.env,
      { waitUntil: (job) => w.jobs.push(job) },
      () => w.now,
    );
    assert.match(response.headers.get("Cache-Control"), /^no-store/);
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
    return response;
  };
  w.sql = async (text, ...values) =>
    (
      await w.db
        .prepare(text)
        .bind(...values)
        .all()
    ).results;

  /** A signed-in device that has the account's keys. */
  w.deviceOf = async (joined, key) => {
    const headers = {
      Authorization: `Bearer ${joined.token}`,
      "Faden-Set": hex(key.set),
      "Faden-Proof": hex(key.proofForServer()),
      "Faden-Restored": "0",
    };
    const d = { ...joined, key, headers };
    d.read = async (path, more) => {
      const response = await w.fetch("GET", path, {
        headers: { ...headers, ...more },
      });
      return [response.status, await response.json()];
    };
    d.changes = (after = 0) => d.read(`/changes?after=${after}`);
    /** `change`: { base, version, key, body }; `more`: other headers. */
    d.saveHeaders = ({ base, version = base + 1, key = KEY, body }) => ({
      ...headers,
      "Content-Type": "application/octet-stream",
      "Content-Length": String(body.length),
      "Faden-Base": String(base),
      "Faden-Version": String(version),
      "Faden-Key": key,
      "Faden-Sum": sumOf(body),
    });
    d.save = async (item, base, body = some(), change, more) => {
      const response = await w.fetch("PUT", `/items/${item}`, {
        headers: { ...d.saveHeaders({ base, body, ...change }), ...more },
        body,
      });
      return [response.status, await response.json(), response];
    };
    /** A request with a JSON body. */
    d.post = async (path, body) => {
      const response = await w.fetch("POST", path, {
        headers: { ...headers, "Content-Type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
      return [response.status, await response.json()];
    };
    d.delete = (item, base, versions = [], more) =>
      d.post(`/items/${item}/delete`, {
        base,
        version: base + 1,
        key: KEY,
        locked: LOCKED,
        versions,
        ...more,
      });
    d.name = (item, versions) =>
      d.post(`/items/${item}/versions`, { versions });
    /** The item as it comes: { status, version, state, key, body }. */
    d.get = async (item) => {
      const response = await w.fetch("GET", `/items/${item}`, { headers });
      const say = (name) => response.headers.get(`Faden-${name}`);
      return {
        status: response.status,
        version: Number(say("Version")),
        state: say("State"),
        key: say("Key"),
        body: new Uint8Array(await response.arrayBuffer()),
      };
    };
    return d;
  };
  /** Somebody new, with a device and keys on the server. */
  w.start = async (email = ADA) => {
    const joined = await w.join(email);
    const key = await keys.makeAccountKey();
    const { locked } = await keys.makeRecovery(key, null);
    const body = {
      set: hex(key.set),
      recovery: hex(locked),
      proof: hex(key.proofForServer()),
    };
    assert.equal(
      (await w.ask("PUT", "/keys", body, { token: joined.token }))[0],
      201,
    );
    return w.deviceOf(joined, key);
  };
  /** Another device of the same writer. */
  w.add = async (device, email = ADA) => {
    const [, joined] = await w.enter(
      await w.askCode(email),
      email,
      "iPhone, Safari",
    );
    return w.deviceOf(joined, device.key);
  };
  /** Everything that is kept, to see that nothing has changed. */
  w.kept = async () => ({
    ...Object.fromEntries(
      await Promise.all(
        ["site", "account", "item", "old_copy", "gone"].map(async (table) => [
          table,
          await w.rows(table),
        ]),
      ),
    ),
    files: [...w.files.keys()].sort(),
  });
  /** What always holds: the space is the sum over the rows, no two have the
   *  same place in the list, and each file that a row names is there. */
  w.holds = async () => {
    for (const account of await w.rows("account")) {
      const rows = await w.sql(
        "SELECT * FROM item WHERE account_id = ?1",
        account.id,
      );
      const used = rows.reduce((sum, row) => sum + Math.max(1000, row.size), 0);
      assert.equal(account.used, used);
      const places = rows.map((row) => row.seq);
      assert.equal(new Set(places).size, rows.length);
      assert.ok(places.every((place) => place <= account.seq));
      for (const row of rows.filter((r) => r.state === "there")) {
        const file = w.files.get(`files/${account.id}/${row.id}/${row.save}`);
        assert.equal(file?.bytes.length, row.size);
      }
    }
  };
  return w;
}
export { sha256 };

const TABLES = [
  "pairing",
  "session",
  "attempt",
  "invite",
  "item",
  "old_copy",
  "gone",
  "account",
  "site",
];
/** All rows of the database, and the database as it was with them. */
export const savedRows = async (w) =>
  Promise.all(TABLES.map(async (table) => [table, await w.rows(table)]));
export async function putBack(w, tables) {
  for (const table of TABLES) await w.sql(`DELETE FROM ${table}`);
  for (const [table, rows] of tables.toReversed())
    for (const row of rows) {
      const names = Object.keys(row);
      await w.sql(
        `INSERT INTO ${table} (${names}) VALUES (${names.map((_, n) => `?${n + 1}`)})`,
        ...Object.values(row),
      );
    }
}
