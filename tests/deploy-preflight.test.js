// The preflight and the deploy's refusal, against a stand-in for Cloudflare's
// API on this machine. Nothing here reaches Cloudflare.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";
import {
  blocking,
  matchesHost,
  preflight,
  redirectRule,
  target,
} from "../scripts/deploy-preflight.mjs";

const app = target();
const ACCOUNT = "a".repeat(32);
const ZONE = "b".repeat(32);
const DEPLOY = "made-up-deploy-token";
const SETUP = "made-up-setup-token";
const A = `/accounts/${ACCOUNT}`;
const Z = `/zones/${ZONE}`;
const REDIRECTS = `${Z}/rulesets/phases/http_request_dynamic_redirect/entrypoint`;
const CACHE = `${Z}/rulesets/phases/http_request_cache_settings/entrypoint`;
const CHECKS =
  "worker domain pages zone dns routes https bots rocket email ttl analytics cache pagerules".split(
    " ",
  );
const ours = { hostname: app.host, service: app.worker };
const record = { name: app.host, type: "AAAA" };
const rule = () => {
  const { expression, target } = redirectRule(app.host);
  return {
    action: "redirect",
    enabled: true,
    expression,
    action_parameters: {
      from_value: {
        target_url: { expression: target },
        status_code: 301,
        preserve_query_string: true,
      },
    },
  };
};

/** An empty, rightly set up domain. A number is an HTTP error. */
const clear = () => ({
  "/zones": [
    {
      id: ZONE,
      name: app.zone,
      status: "active",
      paused: false,
      account: { id: ACCOUNT },
    },
  ],
  [`${A}/workers/scripts`]: [{ id: "something-else" }],
  [`${A}/workers/domains`]: [],
  [`${A}/pages/projects`]: [{ name: "landing", domains: [app.zone] }],
  [`${A}/rum/site_info/list`]: [],
  [`${Z}/dns_records`]: [],
  [`${Z}/workers/routes`]: [],
  [`${Z}/settings/always_use_https`]: { value: "on" },
  [`${Z}/settings/rocket_loader`]: { value: "off" },
  [`${Z}/settings/email_obfuscation`]: { value: "off" },
  [`${Z}/settings/browser_cache_ttl`]: { value: 0 },
  [`${Z}/bot_management`]: { fight_mode: false, enable_js: false },
  [`${Z}/pagerules`]: [],
  [REDIRECTS]: 404,
  [CACHE]: 404,
});

/** Serves `answers`; `allow(token, path)` is each token's permission. */
async function standIn(t, answers, { allow = () => true, perPage = 50 } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const token = req.headers.authorization?.replace("Bearer ", "");
    requests.push({ method: req.method, path: url.pathname, token, url });
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    // Cloudflare's error texts can hold IDs; none may be printed.
    const error = (status) =>
      send(status, {
        success: false,
        errors: [{ code: 10000, message: `${ACCOUNT} ${ZONE} ${token}` }],
      });
    const value = answers[url.pathname];
    if (!allow(token, url.pathname))
      // A token that may not see a domain gets an empty list.
      return url.pathname === "/zones"
        ? send(200, { success: true, result: [] })
        : error(403);
    if (value === undefined) return error(500);
    if (typeof value === "number") return error(value);
    if (!Array.isArray(value))
      return send(200, { success: true, result: value });
    const page = Number(url.searchParams.get("page") ?? 1);
    send(200, {
      success: true,
      result: value.slice((page - 1) * perPage, page * perPage),
      result_info: {
        total_pages: Math.max(1, Math.ceil(value.length / perPage)),
      },
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const api = `http://127.0.0.1:${server.address().port}`;
  const run = (options) =>
    preflight({ tokens: [DEPLOY], account: ACCOUNT, ...app, api, ...options });
  return { api, requests, run };
}
const states = ({ results }, state) =>
  results.filter((r) => r.state === state).map((r) => r.id);
const text = ({ results }, id) => results.find((r) => r.id === id).text;

test("an empty, rightly set up domain is ok, with one line per check and only GET requests", async (t) => {
  const { requests, run } = await standIn(t, clear());
  const report = await run();
  assert.deepEqual(
    report.results.map((r) => r.id),
    CHECKS,
  );
  assert.deepEqual(states(report, "ok"), CHECKS);
  assert.equal(report.deployed, false);
  assert.deepEqual(blocking(report), []);
  assert.ok(requests.length >= CHECKS.length);
  assert.ok(requests.every((r) => r.method === "GET"));
  assert.equal(
    requests
      .find((r) => r.path.endsWith("/dns_records"))
      .url.searchParams.get("name.exact"),
    app.host,
  );
});

// One conflict for each STOP: the check it stops, what is found instead.
const conflicts = [
  [
    "worker",
    "a Worker with the name",
    { [`${A}/workers/scripts`]: [{ id: app.worker }] },
  ],
  [
    "domain",
    "another Worker's domain",
    { [`${A}/workers/domains`]: [{ ...ours, service: "other" }] },
  ],
  [
    "pages",
    "a Pages project with the name",
    { [`${A}/pages/projects`]: [{ name: app.worker, domains: [] }] },
  ],
  [
    "pages",
    "a Pages project with the domain",
    { [`${A}/pages/projects`]: [{ name: "x", domains: [app.host] }] },
  ],
  [
    "zone",
    "a domain that isn't active",
    { "/zones": [{ ...clear()["/zones"][0], status: "pending" }] },
  ],
  ["dns", "a DNS record", { [`${Z}/dns_records`]: [record] }],
  [
    "routes",
    "a route for the host",
    { [`${Z}/workers/routes`]: [{ pattern: `${app.host}/*`, script: "x" }] },
  ],
  [
    "routes",
    "a wildcard route",
    { [`${Z}/workers/routes`]: [{ pattern: `*.${app.zone}/*`, script: "x" }] },
  ],
  [
    "https",
    "no redirect at all",
    { [`${Z}/settings/always_use_https`]: { value: "off" } },
  ],
  ["bots", "Bot Fight Mode", { [`${Z}/bot_management`]: { fight_mode: true } }],
  [
    "bots",
    "JavaScript checks",
    { [`${Z}/bot_management`]: { fight_mode: false, enable_js: true } },
  ],
  [
    "rocket",
    "Rocket Loader",
    { [`${Z}/settings/rocket_loader`]: { value: "on" } },
  ],
  [
    "email",
    "Email Address Obfuscation",
    { [`${Z}/settings/email_obfuscation`]: { value: "on" } },
  ],
  [
    "ttl",
    "a Browser Cache TTL",
    { [`${Z}/settings/browser_cache_ttl`]: { value: 14400 } },
  ],
  [
    "analytics",
    "Web Analytics",
    {
      [`${A}/rum/site_info/list`]: [
        { auto_install: true, ruleset: { zone_tag: ZONE, enabled: true } },
      ],
    },
  ],
  ["cache", "a cache rule", { [CACHE]: { rules: [{ expression: "true" }] } }],
  [
    "pagerules",
    "a Page Rule",
    {
      [`${Z}/pagerules`]: [
        { targets: [{ constraint: { value: `*${app.zone}/*` } }] },
      ],
    },
  ],
];
for (const [id, what, found] of conflicts)
  test(`STOP: ${what}`, async (t) => {
    const { run } = await standIn(t, { ...clear(), ...found });
    const report = await run();
    assert.deepEqual(states(report, "stop"), [id]);
    assert.deepEqual(states(report, "unchecked"), []);
    const stopsDeploy = "worker domain zone dns routes https".includes(id);
    assert.deepEqual(blocking(report), stopsDeploy ? [id] : []);
  });
test("there is a conflict case for every check", () => {
  assert.deepEqual([...new Set(conflicts.map(([id]) => id))], CHECKS);
});

test("https is ok with either Always Use HTTPS or the deploy guide's rule, if that comes first", async (t) => {
  const off = { [`${Z}/settings/always_use_https`]: { value: "off" } };
  const https = async (found, options) => {
    const { run } = await standIn(t, { ...clear(), ...found }, options);
    return (await run()).results.find((r) => r.id === "https");
  };
  const other = { ...rule(), expression: "true" };
  const disabled = { ...other, enabled: false };
  const temporary = structuredClone(rule());
  temporary.action_parameters.from_value.status_code = 302;
  const first = { [REDIRECTS]: { rules: [disabled, rule(), other] } };
  assert.equal((await https({ ...off, ...first })).state, "ok");
  for (const rules of [
    [other, rule()],
    [temporary],
    [{ ...rule(), enabled: false }],
  ])
    assert.equal(
      (await https({ ...off, [REDIRECTS]: { rules } })).state,
      "stop",
    );
  // With one of the two unreadable, the other can still settle it.
  const noRules = { allow: (_, path) => path !== REDIRECTS };
  assert.equal((await https({}, noRules)).state, "ok");
  const unsettled = await https(off, noRules);
  assert.equal(unsettled.state, "unchecked");
  assert.match(unsettled.text, /Single Redirect · Read/);
  const noSettings = { allow: (_, path) => !path.includes("/settings/") };
  assert.equal((await https(first, noSettings)).state, "ok");
  assert.equal((await https({}, noSettings)).state, "unchecked");
});

test("a missing permission is named, never passed and never a STOP", async (t) => {
  const none = await standIn(t, clear(), { allow: () => false });
  const report = await none.run();
  assert.deepEqual(
    report.results.map((r) => [r.id, r.state]),
    CHECKS.map((id) => [id, "unchecked"]),
  );
  assert.match(
    text(report, "zone"),
    /could not check: needs Zone · Zone · Read/,
  );
  assert.deepEqual(
    blocking(report),
    "worker domain zone dns routes https".split(" "),
  );
  for (const [id, path, needs] of [
    ["worker", `${A}/workers/scripts`, "Account · Workers Scripts · Read"],
    ["domain", `${A}/workers/domains`, "Account · Workers Scripts · Read"],
    ["pages", `${A}/pages/projects`, "Account · Cloudflare Pages · Read"],
    ["dns", `${Z}/dns_records`, "Zone · DNS · Read"],
    ["routes", `${Z}/workers/routes`, "Zone · Workers Routes · Read"],
    ["bots", `${Z}/bot_management`, "Zone · Bot Management · Read"],
    ["rocket", `${Z}/settings/rocket_loader`, "Zone · Zone Settings · Read"],
    ["email", `${Z}/settings/email_obfuscation`, "Zone · Zone Settings · Read"],
    ["ttl", `${Z}/settings/browser_cache_ttl`, "Zone · Zone Settings · Read"],
    [
      "analytics",
      `${A}/rum/site_info/list`,
      "Account · Account Settings · Read",
    ],
    ["cache", CACHE, "Zone · Cache Rules · Read"],
    ["pagerules", `${Z}/pagerules`, "Zone · Page Rules · Read"],
  ]) {
    const { run } = await standIn(t, clear(), { allow: (_, p) => p !== path });
    const one = await run();
    assert.deepEqual(states(one, "unchecked"), [id]);
    assert.deepEqual(states(one, "stop"), []);
    assert.ok(text(one, id).includes(`could not check: needs ${needs}`), id);
  }
});

test("an error or an odd answer is never taken as ok", async (t) => {
  for (const [id, found] of [
    ["dns", { [`${Z}/dns_records`]: 500 }],
    ["dns", { [`${Z}/dns_records`]: { odd: true } }],
    ["routes", { [`${Z}/workers/routes`]: 429 }],
    ["worker", { [`${A}/workers/scripts`]: 401 }],
    ["bots", { [`${Z}/bot_management`]: {} }],
    ["ttl", { [`${Z}/settings/browser_cache_ttl`]: {} }],
  ]) {
    const { run } = await standIn(t, { ...clear(), ...found });
    assert.deepEqual(states(await run(), "unchecked"), [id]);
  }
});

test("a conflict on a later page is found", async (t) => {
  const others = [1, 2, 3, 4].map((n) => ({ id: `w${n}` }));
  const { run } = await standIn(
    t,
    { ...clear(), [`${A}/workers/scripts`]: [...others, { id: app.worker }] },
    { perPage: 2 },
  );
  assert.deepEqual(states(await run(), "stop"), ["worker"]);
});

test("a deploy token and a domain token together are enough for a first deploy", async (t) => {
  const { requests, run } = await standIn(t, clear(), {
    allow: (token, path) =>
      token === DEPLOY
        ? path.includes("/workers/") && path.startsWith(A)
        : /^\/zones$|\/dns_records$|\/workers\/routes$|\/settings\//.test(
            path,
          ) && !path.startsWith(A),
  });
  const both = await run({ tokens: [DEPLOY, SETUP] });
  assert.deepEqual(states(both, "stop"), []);
  assert.deepEqual(blocking(both), []);
  assert.ok(requests.some((r) => r.token === SETUP));
  // The deploy token alone can't tell whether the way is clear.
  assert.deepEqual(blocking(await run()), ["zone", "dns", "routes", "https"]);
});

test("after the first deploy, its own Worker, domain and record are ok, and the deploy token is enough", async (t) => {
  const live = {
    ...clear(),
    [`${A}/workers/scripts`]: [{ id: app.worker }],
    [`${A}/workers/domains`]: [ours],
    [`${Z}/dns_records`]: [record],
  };
  const all = await (await standIn(t, live)).run();
  assert.equal(all.deployed, true);
  assert.deepEqual(states(all, "ok"), CHECKS);
  const { run } = await standIn(t, live, {
    allow: (_, path) => path.startsWith(`${A}/workers/`),
  });
  assert.deepEqual(blocking(await run()), []);
  // The domain token alone sees a record but not whose it is.
  const zoneOnly = await standIn(t, live, {
    allow: (_, path) => !path.startsWith(A),
  });
  const unsure = await zoneOnly.run();
  assert.ok(states(unsure, "unchecked").includes("dns"));
  assert.deepEqual(states(unsure, "stop"), []);
});

test("a Worker left by a failed first deploy needs saying so, and nothing else is let through", async (t) => {
  const half = { ...clear(), [`${A}/workers/scripts`]: [{ id: app.worker }] };
  const { run } = await standIn(t, half);
  assert.deepEqual(blocking(await run()), ["worker"]);
  assert.deepEqual(blocking(await run({ workerIsOurs: true })), []);
  const taken = await standIn(t, { ...half, [`${Z}/dns_records`]: [record] });
  assert.deepEqual(blocking(await taken.run({ workerIsOurs: true })), ["dns"]);
});

test("route patterns match as Cloudflare's do", () => {
  const host = "writer.example.com";
  for (const pattern of [
    "writer.example.com/*",
    "*.example.com/*",
    "*example.com/api/*",
    "https://writer.example.com/",
    "http*://*.EXAMPLE.com/*",
    "*/*",
    undefined,
  ])
    assert.equal(matchesHost(pattern, host), true, pattern);
  for (const pattern of [
    "example.com/*",
    "other.example.com/*",
    "writerXexample.com/*",
    "example.com/writer.example.com/*",
  ])
    assert.equal(matchesHost(pattern, host), false, pattern);
});

const script = (name) =>
  fileURLToPath(new URL(`../scripts/${name}.mjs`, import.meta.url));
/** Runs a script with made-up tokens against the stand-in only. */
const command = (name, api, args = [], env = {}) =>
  new Promise((done) =>
    execFile(
      process.execPath,
      [script(name), ...args],
      {
        env: {
          PATH: process.env.PATH,
          CLOUDFLARE_API_BASE_URL: api,
          CLOUDFLARE_API_TOKEN: DEPLOY,
          CLOUDFLARE_SETUP_TOKEN: SETUP,
          CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
          ...env,
        },
      },
      (error, stdout, stderr) =>
        done({ code: error?.code ?? 0, output: stdout + stderr }),
    ),
  );

test("the commands refuse on a conflict, write nothing and print no token or ID", async (t) => {
  const taken = { ...clear(), [`${Z}/dns_records`]: [record] };
  const conflict = await standIn(t, taken);
  const refused = await standIn(t, clear(), { allow: () => false });
  const fine = await standIn(t, clear());
  const runs = [
    [await command("deploy-preflight", fine.api), 0, /as expected/],
    [
      await command("deploy-preflight", conflict.api),
      1,
      /STOP there is a DNS record/,
    ],
    [
      await command("deploy-preflight", refused.api),
      2,
      /could not check: needs/,
    ],
    [await command("deploy", conflict.api), 1, /Not deployed.*dns/],
    [await command("deploy", refused.api), 1, /Not deployed/],
    [await command("deploy", fine.api, ["--name", "x"]), 1, /only option/],
    [
      await command("deploy", fine.api, [], { CLOUDFLARE_ACCOUNT_ID: "" }),
      1,
      /Set CLOUDFLARE_ACCOUNT_ID/,
    ],
    [
      await command("deploy", fine.api, [], { CLOUDFLARE_API_TOKEN: "" }),
      1,
      /Set CLOUDFLARE_API_TOKEN/,
    ],
    [
      await command("deploy-preflight", "http://api.example.com"),
      1,
      /must use https/,
    ],
  ];
  for (const [{ code, output }, expected, says] of runs) {
    assert.equal(code, expected, output);
    assert.match(output, says);
    for (const secret of [DEPLOY, SETUP, ACCOUNT, ZONE])
      assert.ok(!output.includes(secret), output);
  }
  for (const { requests } of [conflict, refused, fine])
    assert.ok(requests.every((r) => r.method === "GET"));
});

test("the deploy guide's redirect rule is the one the preflight looks for", () => {
  const readme = readFileSync(
    new URL("../docs/maintainers/deploying-web.md", import.meta.url),
    "utf8",
  );
  const written = JSON.parse(readme.match(/```json\n([\s\S]*?)```/)[1]);
  const { action, expression, action_parameters } = rule();
  assert.equal(written.action, action);
  assert.equal(written.expression, expression);
  assert.deepEqual(written.action_parameters, action_parameters);
});
