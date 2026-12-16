// POST /api/waitlist on Cloudflare (cloudflare/waitlist.js), through the
// Worker, with a stand-in D1 database and rate limiter. And the deploy's
// binding of the database (scripts/wrangler.mjs).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import worker from "../cloudflare/worker.js";
import { loadConfig, waitlistBinding } from "../scripts/wrangler.mjs";

const SITE = "https://writer.fdn.md";
const DESKTOP = "faden://app";
const ID = "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b";

/** A stand-in D1 database holding rows by email, as the migration's table. */
function standInDatabase(site = ["live"]) {
  const rows = new Map();
  const statements = [];
  return {
    rows,
    statements,
    prepare(sql) {
      statements.push(sql);
      return {
        async all() {
          assert.equal(sql, "SELECT name FROM site");
          return { results: site.map((name) => ({ name })) };
        },
        bind: (...values) => ({
          async run() {
            assert.match(
              sql,
              /^INSERT INTO waitlist .* ON CONFLICT \(email\) DO NOTHING$/,
            );
            const [email, first_name, last_name, added_at, source] = values;
            if (rows.has(email)) return { meta: { changes: 0 } };
            rows.set(email, { first_name, last_name, added_at, source });
            return { meta: { changes: 1 } };
          },
        }),
      };
    },
  };
}

/** A stand-in rate limiter that allows `limit` requests a key. */
function standInLimit(limit = 5) {
  const counts = new Map();
  return {
    counts,
    async limit({ key }) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return { success: counts.get(key) <= limit };
    },
  };
}

const environment = (more = {}) => ({
  WAITLIST: standInDatabase(),
  WAITLIST_LIMIT: standInLimit(),
  SITE: "live",
  ASSETS: { fetch: () => assert.fail("no file is served for /api/*") },
  ...more,
});

const entry = {
  firstName: "Ada",
  lastName: "Lovelace",
  email: "ada@example.com",
  website: "",
};

function send(env, body, { origin = SITE, method = "POST", headers } = {}) {
  return worker.fetch(
    new Request(`${SITE}/api/waitlist`, {
      method,
      headers: {
        ...(origin && { Origin: origin }),
        "Content-Type": "application/json",
        "CF-Connecting-IP": "192.0.2.1",
        ...headers,
      },
      ...(body !== undefined && {
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    }),
    env,
  );
}

test("a new writer is added, with names trimmed and the app they came from", async () => {
  const env = environment();
  const response = await send(env, {
    ...entry,
    firstName: "  Ada ",
    lastName: " Lovelace\t",
  });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { status: "added" });
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
  const row = env.WAITLIST.rows.get("ada@example.com");
  assert.equal(row.first_name, "Ada");
  assert.equal(row.last_name, "Lovelace");
  assert.equal(row.source, "web");
  assert.ok(!Number.isNaN(Date.parse(row.added_at)));
  // Nothing else is kept: no address, no browser identification.
  assert.deepEqual(Object.keys(row).sort(), [
    "added_at",
    "first_name",
    "last_name",
    "source",
  ]);
});

test("an email already on the list answers 'already' and changes nothing, in any case and with spaces", async () => {
  const env = environment();
  assert.equal((await send(env, entry)).status, 201);
  const before = { ...env.WAITLIST.rows.get("ada@example.com") };
  const again = await send(env, {
    ...entry,
    firstName: "Augusta",
    email: "  ADA@Example.COM ",
  });
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { status: "already" });
  assert.equal(env.WAITLIST.rows.size, 1);
  assert.deepEqual(env.WAITLIST.rows.get("ada@example.com"), before);
});

test("an upper-case, spaced email is stored trimmed and in lower case", async () => {
  const env = environment();
  const response = await send(env, { ...entry, email: " Ada@EXAMPLE.com  " });
  assert.equal(response.status, 201);
  assert.deepEqual([...env.WAITLIST.rows.keys()], ["ada@example.com"]);
});

test("the hidden field filled in answers as if added and stores nothing", async () => {
  const env = environment();
  const response = await send(env, { ...entry, website: "https://spam.test" });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { status: "added" });
  assert.equal(env.WAITLIST.rows.size, 0);
  assert.deepEqual(env.WAITLIST.statements, []);
});

test("missing or invalid input answers 400 and stores nothing", async () => {
  const env = environment({ WAITLIST_LIMIT: standInLimit(100) });
  const cases = [
    "not json",
    "[]",
    "null",
    { ...entry, firstName: undefined },
    { ...entry, firstName: "   " },
    { ...entry, lastName: "" },
    { ...entry, lastName: 42 },
    { ...entry, firstName: "a".repeat(101) },
    { ...entry, email: undefined },
    { ...entry, email: "ada" },
    { ...entry, email: "ada@example" },
    { ...entry, email: "ada lovelace@example.com" },
    { ...entry, email: "ada@@example.com" },
    { ...entry, email: `${"a".repeat(243)}@example.com` },
    { ...entry, website: "x".repeat(5000) },
  ];
  for (const body of cases) {
    const response = await send(env, body);
    assert.equal(response.status, 400, JSON.stringify(body)?.slice(0, 80));
    assert.equal(typeof (await response.json()).error, "string");
  }
  assert.equal(env.WAITLIST.rows.size, 0);
  // The longest allowed: 100-character names, a 254-character email.
  const longest = await send(env, {
    ...entry,
    firstName: "a".repeat(100),
    email: `${"a".repeat(242)}@example.com`,
  });
  assert.equal(longest.status, 201);
});

test("a database that names another site, or none, is never written to", async () => {
  for (const [site, names] of [
    ["staging", ["live"]],
    ["live", ["staging"]],
    ["live", []],
    ["live", ["live", "staging"]],
    [undefined, ["live"]],
  ]) {
    const env = environment({ SITE: site, WAITLIST: standInDatabase(names) });
    const response = await send(env, entry);
    assert.equal(response.status, 503, `${site} with ${names}`);
    assert.equal(env.WAITLIST.rows.size, 0);
  }
  const staging = environment({
    SITE: "staging",
    WAITLIST: standInDatabase(["staging"]),
  });
  assert.equal((await send(staging, entry)).status, 201);
});

test("the 4 KB limit counts bytes, and a stated length over it is refused", async () => {
  const env = environment();
  // 2,000 three-byte characters: under 4,096 characters, over 4,096 bytes.
  const wide = await send(env, { ...entry, note: "界".repeat(2000) });
  assert.equal(wide.status, 400);
  // A stated length over the limit is refused before the body is read.
  const stated = await send(env, entry, {
    headers: { "Content-Length": "5000" },
  });
  assert.equal(stated.status, 400);
  assert.equal(env.WAITLIST.rows.size, 0);
  // Just under the limit in bytes is read.
  const fits = await send(env, { ...entry, note: "界".repeat(1300) });
  assert.equal(fits.status, 201);
});

test("too many requests from one address answer 429, before anything is read", async () => {
  const env = environment({ WAITLIST_LIMIT: standInLimit(2) });
  assert.equal((await send(env, entry)).status, 201);
  assert.equal(
    (await send(env, { ...entry, email: "b@example.com" })).status,
    201,
  );
  const third = await send(env, { ...entry, email: "c@example.com" });
  assert.equal(third.status, 429);
  assert.equal(typeof (await third.json()).error, "string");
  assert.equal(env.WAITLIST.rows.size, 2);
  // Another address has its own count.
  const other = await send(
    env,
    { ...entry, email: "d@example.com" },
    { headers: { "CF-Connecting-IP": "192.0.2.2" } },
  );
  assert.equal(other.status, 201);
});

test("with no database bound, or one that fails, the waitlist answers 503 and the app is still served", async () => {
  const none = environment({ WAITLIST: undefined });
  const response = await send(none, entry);
  assert.equal(response.status, 503);
  assert.equal(typeof (await response.json()).error, "string");
  // A database with no table yet.
  const broken = environment({
    WAITLIST: {
      prepare: () => ({
        all: async () => {
          throw new Error("D1_ERROR: no such table: site");
        },
        bind: () => ({
          run: async () => {
            throw new Error("D1_ERROR: no such table: waitlist");
          },
        }),
      }),
    },
  });
  const failed = await send(broken, entry);
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /no such table|ada/);
  // The rest of the Worker is as before.
  const page = await worker.fetch(new Request(`${SITE}/`), {
    ASSETS: {
      fetch: async () =>
        new Response("<!doctype html>", {
          headers: { "Content-Type": "text/html" },
        }),
    },
  });
  assert.equal(page.status, 200);
  assert.equal(await page.text(), "<!doctype html>");
  const local = environment({ WAITLIST: undefined, WAITLIST_LIMIT: undefined });
  assert.equal((await send(local, entry)).status, 503);
});

test("every other /api/* address keeps its 404", async () => {
  const env = environment();
  for (const address of [
    "/api",
    "/api/status",
    "/api/waitlist/x",
    "/api/Waitlist",
  ]) {
    const response = await worker.fetch(
      new Request(`${SITE}${address}`, { method: "POST", body: "{}" }),
      env,
    );
    assert.equal(response.status, 404, address);
  }
  assert.deepEqual(env.WAITLIST.statements, []);
});

test("the desktop app's page gets CORS: its preflight, its answers, and the app it came from", async () => {
  const env = environment();
  const preflight = await send(env, undefined, {
    origin: DESKTOP,
    method: "OPTIONS",
    headers: {
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), DESKTOP);
  assert.equal(preflight.headers.get("Access-Control-Allow-Methods"), "POST");
  assert.match(
    preflight.headers.get("Access-Control-Allow-Headers"),
    /content-type/i,
  );
  const added = await send(env, entry, { origin: DESKTOP });
  assert.equal(added.status, 201);
  assert.equal(added.headers.get("Access-Control-Allow-Origin"), DESKTOP);
  assert.equal(env.WAITLIST.rows.get("ada@example.com").source, "desktop");
  const already = await send(env, entry, { origin: DESKTOP });
  assert.equal(already.status, 200);
  assert.equal(already.headers.get("Access-Control-Allow-Origin"), DESKTOP);
  const invalid = await send(
    env,
    { ...entry, email: "x" },
    { origin: DESKTOP },
  );
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get("Access-Control-Allow-Origin"), DESKTOP);
});

test("pages on other sites are refused: no CORS, and nothing stored", async () => {
  const env = environment();
  for (const origin of [
    "https://evil.example",
    "http://writer.fdn.md",
    "https://staging.writer.fdn.md",
    "null",
    "faden://other",
  ]) {
    const preflight = await send(env, undefined, { origin, method: "OPTIONS" });
    assert.equal(preflight.status, 403, origin);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), null);
    const post = await send(env, entry, { origin });
    assert.equal(post.status, 403, origin);
    assert.equal(post.headers.get("Access-Control-Allow-Origin"), null);
  }
  assert.equal(env.WAITLIST.rows.size, 0);
  // The site's own page needs no CORS; a request with no Origin, not from a
  // page, goes through the same checks.
  assert.equal((await send(env, entry, { origin: null })).status, 201);
  // Only POST adds.
  const get = await send(env, undefined, { method: "GET" });
  assert.equal(get.status, 405);
});

test("the deploy binds each site's database only when WAITLIST_DATABASE_ID is set, and never prints it", () => {
  const unset = loadConfig().config;
  assert.equal(waitlistBinding(unset, "live", {}), false);
  assert.equal(unset.d1_databases, undefined);
  assert.equal(unset.env.staging.d1_databases, undefined);

  const live = loadConfig().config;
  assert.equal(
    waitlistBinding(live, "live", { WAITLIST_DATABASE_ID: ID }),
    true,
  );
  assert.deepEqual(live.d1_databases, [
    { binding: "WAITLIST", database_name: "faden-waitlist", database_id: ID },
  ]);
  assert.equal(live.env.staging.d1_databases, undefined);

  const staging = loadConfig().config;
  waitlistBinding(staging, "staging", { WAITLIST_DATABASE_ID: ID });
  assert.equal(staging.d1_databases, undefined);
  assert.deepEqual(staging.env.staging.d1_databases, [
    {
      binding: "WAITLIST",
      database_name: "faden-waitlist-staging",
      database_id: ID,
    },
  ]);

  const odd = "not-an-id-0000";
  assert.throws(
    () =>
      waitlistBinding(loadConfig().config, "live", {
        WAITLIST_DATABASE_ID: odd,
      }),
    (error) =>
      /isn't a database id/.test(error.message) && !error.message.includes(odd),
  );
});

test("the committed config names no database id, and each site has its own rate limiter", () => {
  const text = readFileSync(
    new URL("../wrangler.jsonc", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(text, /database_id|d1_databases"/);
  const { config } = loadConfig();
  const live = config.ratelimits.find((r) => r.name === "WAITLIST_LIMIT");
  const staging = config.env.staging.ratelimits.find(
    (r) => r.name === "WAITLIST_LIMIT",
  );
  assert.ok(live && staging);
  assert.notEqual(live.namespace_id, staging.namespace_id);
});
