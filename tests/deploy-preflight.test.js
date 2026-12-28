// The preflight and the deploy's refusal, against a stand-in for Cloudflare's
// API on this machine. Nothing here reaches Cloudflare.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deploy } from "../scripts/deploy-run.mjs";
import { CONFIG, loadConfig } from "../scripts/wrangler.mjs";
import {
  blocking,
  matchesHost,
  preflight,
  print,
  reader,
  redirectRule,
  siteOptions,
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

test("the guide's rules for the two sites may come first in either order", async (t) => {
  const off = { [`${Z}/settings/always_use_https`]: { value: "off" } };
  const staging = target("staging");
  const ruleFor = (host) => {
    const r = structuredClone(rule());
    const { expression, target } = redirectRule(host);
    r.expression = expression;
    r.action_parameters.from_value.target_url.expression = target;
    return r;
  };
  const other = { ...rule(), expression: "true" };
  const https = async (rules, site = app) => {
    const { run } = await standIn(t, {
      ...clear(),
      ...off,
      [REDIRECTS]: { rules },
    });
    const report = await run({ ...siteOptions(site.site) });
    return report.results.find((r) => r.id === "https").state;
  };
  const live = ruleFor(app.host);
  const stage = ruleFor(staging.host);
  assert.equal(await https([stage, live]), "ok");
  assert.equal(await https([live, stage]), "ok");
  assert.equal(await https([live, stage], staging), "ok");
  assert.equal(await https([stage, other, live]), "stop");
  assert.equal(await https([live, other, stage], staging), "stop");
  // Each site needs its own rule.
  assert.equal(await https([live], staging), "stop");
  // A rule for an address that isn't a site doesn't count as the guide's.
  assert.equal(await https([ruleFor("other.fdn.md"), live]), "stop");
  assert.deepEqual(siteOptions("staging").redirectHosts, [
    app.host,
    staging.host,
  ]);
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

test("the tokens the guide describes leave nothing unchecked on a first deploy", async (t) => {
  // The deploy token: Account · Workers Scripts. The setup token: the zone's
  // reads, and Account · Cloudflare Pages and Account Settings (Web
  // Analytics), as docs/maintainers/deploying-web.md lists them.
  const { requests, run } = await standIn(t, clear(), {
    allow: (token, path) =>
      token === DEPLOY
        ? path.startsWith(`${A}/workers/`)
        : !path.startsWith(`${A}/workers/`),
  });
  const both = await run({ tokens: [DEPLOY, SETUP] });
  assert.deepEqual(states(both, "ok"), CHECKS);
  assert.deepEqual(states(both, "unchecked"), []);
  assert.deepEqual(blocking(both), []);
  assert.ok(requests.some((r) => r.token === SETUP));
  // The deploy token alone can't tell whether the way is clear.
  assert.deepEqual(blocking(await run()), ["zone", "dns", "routes", "https"]);
});

test("a setup token that reads only DNS, routes and settings lets a first deploy through, and shows the rest as ?", async (t) => {
  const { run } = await standIn(t, clear(), {
    allow: (token, path) =>
      token === DEPLOY
        ? path.startsWith(`${A}/workers/`)
        : /^\/zones$|\/dns_records$|\/workers\/routes$|\/settings\//.test(
            path,
          ) && !path.startsWith(A),
  });
  const both = await run({ tokens: [DEPLOY, SETUP] });
  assert.deepEqual(states(both, "stop"), []);
  assert.deepEqual(states(both, "unchecked"), [
    "pages",
    "bots",
    "analytics",
    "cache",
    "pagerules",
  ]);
  assert.deepEqual(blocking(both), []);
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

test("reviewer's case: the preflight's report is printed without a secret, however it is split", () => {
  const printed = [];
  const log = console.log;
  console.log = (line) => printed.push(line);
  const env = process.env.CLOUDFLARE_API_TOKEN;
  process.env.CLOUDFLARE_API_TOKEN = DEPLOY;
  try {
    print({
      results: [
        {
          state: "stop",
          text: `a ${DEPLOY.slice(0, 7)}\n${DEPLOY.slice(7)} b`,
        },
        { state: "ok", text: `c ${DEPLOY.slice(0, 7)}\\n${DEPLOY.slice(7)} d` },
      ],
    });
  } finally {
    console.log = log;
    if (env === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
    else process.env.CLOUDFLARE_API_TOKEN = env;
  }
  assert.deepEqual(printed, ["STOP a [hidden] b", "ok   c [hidden] d"]);
});

test("the reader asks Cloudflare itself unless told otherwise, and only with the tokens that are set", async (t) => {
  // The live step reads with just the deploy token and no address given:
  // that must not fail before asking.
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    asked.push({ url, token: options.headers.Authorization });
    return new Response(JSON.stringify({ success: false }), { status: 403 });
  });
  const { get } = reader({ tokens: [DEPLOY, undefined] });
  await assert.rejects(get("/zones", "Zone · Read"), /needs Zone · Read/);
  assert.deepEqual(asked, [
    {
      url: "https://api.cloudflare.com/client/v4/zones",
      token: `Bearer ${DEPLOY}`,
    },
  ]);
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
/** Runs a script with made-up tokens; `api`, when given, for the preflight
 *  command only (the deploy refuses it). */
const command = (name, api, args = [], env = {}) =>
  new Promise((done) =>
    execFile(
      process.execPath,
      [script(name), ...args],
      {
        env: {
          PATH: process.env.PATH,
          ...(api && { CLOUDFLARE_API_BASE_URL: api }),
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
const noSecrets = (output) => {
  for (const secret of [DEPLOY, SETUP, ACCOUNT, ZONE])
    assert.ok(!output.includes(secret), output);
};

test("the preflight command reads both sites, writes nothing and prints no token or ID", async (t) => {
  const taken = { ...clear(), [`${Z}/dns_records`]: [record] };
  const conflict = await standIn(t, taken);
  const refused = await standIn(t, clear(), { allow: () => false });
  const fine = await standIn(t, clear());
  const untouched = await standIn(t, clear());
  for (const [{ code, output }, expected, says] of [
    [await command("deploy-preflight", fine.api), 0, /as expected/],
    [
      await command("deploy-preflight", conflict.api),
      1,
      /Live site, writer\.fdn\.md:[\s\S]*STOP there is a DNS record[\s\S]*Staging, staging\.writer\.fdn\.md:\nok/,
    ],
    [
      await command("deploy-preflight", refused.api),
      2,
      /could not check: needs/,
    ],
    [
      await command("deploy-preflight", untouched.api, [
        "--worker-is-ours-typo=live",
      ]),
      1,
      /Unknown option "--worker-is-ours-typo=live"/,
    ],
    [
      await command("deploy-preflight", "http://api.example.com"),
      1,
      /must use https/,
    ],
  ]) {
    assert.equal(code, expected, output);
    assert.match(output, says);
    noSecrets(output);
  }
  for (const { requests } of [conflict, refused, fine])
    assert.ok(requests.every((r) => r.method === "GET"));
  assert.deepEqual(untouched.requests, []);
});

test("the deploy command refuses before reading or sending anything", async (t) => {
  const untouched = await standIn(t, clear());
  for (const [args, env, says] of [
    [[], {}, /The first argument names the step/],
    [["--worker-is-ours"], {}, /The first argument names the step/],
    [["staging", "--name", "x"], {}, /Unknown option "--name"/],
    [["live", "--staging-only"], {}, /Unknown option "--staging-only"/],
    // Live is published only by the workflow.
    [
      ["live", "--build=0123456789abcdef"],
      {},
      /only by the Deploy web app workflow/,
    ],
    // Another API for the preflight than the one Wrangler publishes to.
    [
      ["staging"],
      { CLOUDFLARE_API_BASE_URL: untouched.api },
      /would change what Wrangler publishes, or where: CLOUDFLARE_API_BASE_URL\./,
    ],
    [
      ["staging"],
      { WRANGLER_CI_OVERRIDE_NAME: "writer", CLOUDFLARE_ENV: "staging" },
      /or where: CLOUDFLARE_ENV, WRANGLER_CI_OVERRIDE_NAME\./,
    ],
    [
      ["staging"],
      { HTTPS_PROXY: "http://127.0.0.1:9" },
      /or where: HTTPS_PROXY\./,
    ],
    [["live"], { npm_config_staging_only: "" }, /npm took --staging-only/],
    [["staging"], { CLOUDFLARE_ACCOUNT_ID: "" }, /Set CLOUDFLARE_ACCOUNT_ID/],
    [["staging"], { CLOUDFLARE_API_TOKEN: "" }, /Set CLOUDFLARE_API_TOKEN/],
  ]) {
    const { code, output } = await command("deploy", null, args, env);
    assert.equal(code, 1, output);
    assert.match(output, says, args.join(" "));
    noSecrets(output);
  }
  assert.deepEqual(untouched.requests, []);
});

test("npm taking the deploy's option for itself stops it, before the build", async () => {
  // As a maintainer might type them, without "--".
  for (const [name, flag] of [
    ["deploy:staging", "--worker-is-ours"],
    ["deploy", "--staging-only"],
    ["deploy", "--worker-is-ours=staging"],
  ]) {
    const { code, output } = await new Promise((done) =>
      execFile(
        "npm",
        ["run", name, flag],
        {
          cwd: fileURLToPath(new URL("..", import.meta.url)),
          env: { PATH: process.env.PATH, HOME: process.env.HOME },
        },
        (error, stdout, stderr) =>
          done({ code: error?.code ?? 0, output: stdout + stderr }),
      ),
    );
    assert.equal(code, 1, output);
    assert.match(output, /as its own setting, so the script never saw it/);
    assert.match(output, /Put "--" before the script's options/);
    assert.ok(!/vite|tsc -b/.test(output), "nothing was built");
  }
});

test("the deploy guide's redirect rules are the ones the preflight looks for", () => {
  const readme = readFileSync(
    new URL("../docs/maintainers/deploying-web.md", import.meta.url),
    "utf8",
  );
  const written = [...readme.matchAll(/```json\n([\s\S]*?)```/g)].map((m) =>
    JSON.parse(m[1]),
  );
  assert.equal(written.length, 2);
  for (const [index, site] of ["live", "staging"].entries()) {
    const { expression, target: url } = redirectRule(target(site).host);
    assert.equal(written[index].action, "redirect");
    assert.equal(written[index].expression, expression);
    assert.deepEqual(written[index].action_parameters, {
      from_value: {
        target_url: { expression: url },
        status_code: 301,
        preserve_query_string: true,
      },
    });
  }
});

/** A stand-in for Wrangler: notes each call, and answers as Wrangler does
 *  for the config it is given, or names `name` instead. */
function stubWrangler(t, { name } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-stub-wrangler-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "wrangler.mjs");
  const calls = path.join(dir, "calls.jsonl");
  writeFileSync(
    bin,
    `import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const at = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const file = at("--config");
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, env: process.env, config: readFileSync(file, "utf8") }) + "\\n");
const config = JSON.parse(readFileSync(file, "utf8").replace(/^\\s*\\/\\/.*$/gm, "").replace(/,(\\s*[}\\]])/g, "$1"));
const env = at("--env");
const settings = env ? config.env[env] : config;
if (args.includes("--dry-run"))
  console.log("Read 2 files from the assets directory " + path.resolve(path.dirname(file), settings.assets.directory));
else {
  console.log("Uploaded with " + process.env.CLOUDFLARE_API_TOKEN + " to " + process.env.CLOUDFLARE_ACCOUNT_ID);
  // Wrangler printing a JSON error, the token split by an escaped line break.
  const t = process.env.CLOUDFLARE_API_TOKEN;
  console.log(JSON.stringify({ error: "bad token " + t.slice(0, 5) + "\\n" + t.slice(5) }));
}
writeFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH, JSON.stringify({ type: "deploy", worker_name: ${JSON.stringify(name ?? null)} ?? settings.name, wrangler_environment: env, worker_name_overridden: false }) + "\\n");
`,
  );
  const read = () =>
    existsSync(calls)
      ? readFileSync(calls, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
  return { bin, calls: read };
}

/** Cloudflare with both sites already deployed. */
const deployed = () => {
  const staging = target("staging");
  return {
    ...clear(),
    [`${A}/workers/scripts`]: [{ id: app.worker }, { id: staging.worker }],
    [`${A}/workers/domains`]: [
      ours,
      { hostname: staging.host, service: staging.worker },
    ],
  };
};

const COMMIT = "d".repeat(40);
const BEFORE = "e".repeat(40);
const STAMP = "0123456789abcdef";
const TARGET = "11111111-2222-3333-4444-555555555555";
const PAGE = `<head><meta name="build" content="${STAMP}" /><meta name="version" content="0.1.9" /><script type="module" src="/assets/index-abc.js"></script>`;
const DIGEST = "c".repeat(64);
const OLD_STAMP = "1111111111111111";
/** The build's files, as dist/ has them and staging serves them. */
const FILES = {
  "/index.html": PAGE,
  "/sw.js": `const VERSION = "${STAMP}";`,
  "/manifest.webmanifest": "{}",
  "/assets/index-abc.js": "console.log(1)",
};

/** GitHub's API, answering that CI passed on COMMIT. */
const githubPassed = {
  api: "https://api.example",
  fetch: async (url) => ({
    status: 200,
    headers: new Headers(),
    json: async () =>
      new URL(url).pathname.endsWith("/actions/runs")
        ? {
            workflow_runs: [
              {
                name: "CI",
                path: ".github/workflows/ci.yml",
                head_sha: COMMIT,
                check_suite_id: 7,
              },
            ],
          }
        : {
            check_runs: [
              {
                name: "CI passed",
                status: "completed",
                conclusion: "success",
                check_suite: { id: 7 },
              },
            ],
          },
  }),
};

/** Cloudflare with both sites deployed, and one live version. */
const withVersion = (annotations = verifiedAnnotations()) => ({
  ...deployed(),
  [`${A}/workers/scripts/${app.worker}/deployments`]: {
    deployments: [
      {
        created_on: "2026-12-05T00:00:00Z",
        versions: [{ version_id: TARGET, percentage: 100 }],
      },
    ],
  },
  // The live version's own tag and message, as its publish set them.
  [`${A}/workers/scripts/${app.worker}/versions/${TARGET}`]: { annotations },
});
/** What the verified live version (web-0.1.8) carries. */
function verifiedAnnotations() {
  return {
    "workers/tag": "web-0.1.8",
    "workers/message": `web-0.1.8 ${BEFORE} ${OLD_STAMP}`,
  };
}

/** deploy() with stand-ins for git, the build, GitHub, tags and the checks. */
async function runDeploy(args, { api, wrangler, env = {}, ...more }) {
  const lines = [];
  const calls = {
    checked: [],
    once: [],
    prepared: [],
    built: [],
    tags: [],
    confirmed: [],
  };
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-actions-"));
  const outputs = path.join(dir, "outputs");
  const summaryFile = path.join(dir, "summary");
  try {
    const code = await deploy(args, {
      env: {
        PATH: process.env.PATH,
        HOME: "/nonexistent/home",
        CLOUDFLARE_API_TOKEN: DEPLOY,
        CLOUDFLARE_SETUP_TOKEN: SETUP,
        CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
        GITHUB_TOKEN: "ghs_madeUp",
        GITHUB_REPOSITORY: "owner/project",
        GITHUB_OUTPUT: outputs,
        GITHUB_STEP_SUMMARY: summaryFile,
        ...env,
      },
      api,
      github: githubPassed,
      build: () => calls.built.push("built"),
      checkout: {
        headCommit: () => COMMIT,
        releaseCheck: () => {},
        checkBuild: () => "0.1.9",
        version: () => "0.1.9",
        page: () => PAGE,
        file: (dist, file) => Buffer.from(FILES[file]),
        mainHead: () => COMMIT,
      },
      digest: () => DIGEST,
      fetchFile: async (url) =>
        FILES[new URL(url).pathname] === undefined
          ? null
          : Buffer.from(FILES[new URL(url).pathname]),
      lastVerified: async () => BEFORE,
      prepare: (from, to) => calls.prepared.push([from, to]),
      wrangler: { bin: wrangler.bin },
      check: async (address, options) => {
        calls.checked.push([address, options]);
        return { ok: true };
      },
      checkOnce: async (address, options) => {
        calls.once.push([address, options]);
        return { ok: true };
      },
      page: async () => ({
        version: "0.1.8",
        commit: BEFORE,
        stamp: OLD_STAMP,
      }),
      formats: () => ({ workspace: 1 }),
      tags: {
        state: (version, cwd, { commit }) => {
          calls.tags.push(["state", version, commit]);
          // What is live has its tag; the new version has none yet.
          return commit === BEFORE ? "already" : "free";
        },
        release: (version, cwd, { commit }) => {
          calls.tags.push(["release", version, commit]);
          return "tagged";
        },
      },
      confirm: async (address, { commit, stamp }) => {
        calls.confirmed.push([address, commit, stamp]);
        return { ok: true };
      },
      log: (line) => lines.push(line),
      ...more,
    });
    const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");
    return {
      code,
      ...calls,
      output: lines.join("\n"),
      outputs: read(outputs),
      summary: read(summaryFile),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the staging step publishes to staging from one config, with only the allowed environment, and reports the build", async (t) => {
  const cloudflare = await standIn(t, deployed());
  const root = fileURLToPath(new URL("..", import.meta.url));
  const { config, sites } = loadConfig();
  const staging = stubWrangler(t);
  const run = await runDeploy(["staging"], {
    api: cloudflare.api,
    wrangler: staging,
  });
  assert.equal(run.code, 0, run.output);
  assert.deepEqual(run.built, ["built"]);
  assert.deepEqual(run.prepared, [[sites.live.assets, sites.staging.assets]]);
  assert.deepEqual(run.tags, [["state", "0.1.9", COMMIT]]);
  const [dry, real] = staging.calls();
  assert.equal(staging.calls().length, 2);
  // One file, outside the checkout, with the config as it was read.
  const file = dry.args[dry.args.indexOf("--config") + 1];
  assert.equal(real.args[real.args.indexOf("--config") + 1], file);
  assert.ok(!file.startsWith(root));
  assert.ok(!existsSync(file));
  for (const call of [dry, real]) {
    assert.deepEqual(JSON.parse(call.config), config);
    assert.ok(call.args.join(" ").includes("--env staging"));
    assert.deepEqual(call.args.slice(-4), [
      "--config",
      file,
      "--env-file",
      os.devNull,
    ]);
    // macOS adds this one to every program it starts.
    const names = Object.keys(call.env).filter(
      (name) => name !== "__CF_USER_TEXT_ENCODING",
    );
    assert.deepEqual(names.sort(), [
      "CI",
      "CLOUDFLARE_ACCOUNT_ID",
      "CLOUDFLARE_API_TOKEN",
      "HOME",
      "PATH",
      "WRANGLER_OUTPUT_FILE_PATH",
      "WRANGLER_SEND_ERROR_REPORTS",
      "WRANGLER_SEND_METRICS",
      "WRANGLER_WRITE_LOGS",
      "XDG_CONFIG_HOME",
    ]);
  }
  assert.deepEqual(real.args.slice(0, 5), [
    "deploy",
    "--tag",
    "web-0.1.9",
    "--message",
    `web-0.1.9 ${COMMIT} ${STAMP}`,
  ]);
  assert.deepEqual(run.checked, [
    [
      "https://staging.writer.fdn.md",
      {
        commit: COMMIT,
        version: "0.1.9",
        build: STAMP,
        staging: true,
        newAddress: false,
      },
    ],
  ]);
  // For the Live job: the outcome, the version, the commit and the build.
  assert.equal(
    run.outputs,
    `outcome=STAGING CHECKED\nversion=0.1.9\ncommit=${COMMIT}\nbuild=${STAMP}\ndigest=${DIGEST}\n`,
  );
  assert.match(
    run.summary,
    /Staging is at https:\/\/staging\.writer\.fdn\.md and runs web-0\.1\.9 .*Try it, then approve the Live job\./,
  );
  // Secrets: also inside Wrangler's JSON, split by "\n".
  assert.match(run.output, /Uploaded with \[hidden\] to \[hidden\]/);
  assert.match(run.output, /"error":"bad token \[hidden\]"/);
  for (const secret of [DEPLOY, SETUP, ACCOUNT, DEPLOY.slice(5)])
    assert.ok(
      !run.output.includes(secret),
      run.output
        .split("\n")
        .filter((l) => l.includes(secret))
        .join("\n"),
    );
  // A staging check that fails fails the step, which says so.
  const failing = await runDeploy(["staging"], {
    api: cloudflare.api,
    wrangler: stubWrangler(t),
    check: async () => ({ ok: false }),
    env: { GITHUB_ACTIONS: "true" },
  });
  assert.equal(failing.code, 1);
  assert.match(failing.outputs, /^outcome=STOPPED BEFORE LIVE$/m);
  assert.match(failing.output, /::error title=Staging: STOPPED BEFORE LIVE::/);
});

test("the waitlist's database is bound to the site being published when WAITLIST_DATABASE_ID is set, and the run says so either way", async (t) => {
  const cloudflare = await standIn(t, deployed());
  const id = "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b";
  const bound = stubWrangler(t);
  const run = await runDeploy(["staging"], {
    api: cloudflare.api,
    wrangler: bound,
    env: { WAITLIST_DATABASE_ID: id, SPEECH_BUCKET: "some-bucket" },
  });
  assert.equal(run.code, 0, run.output);
  assert.equal(bound.calls().length, 2);
  for (const call of bound.calls()) {
    const config = JSON.parse(call.config);
    assert.deepEqual(config.env.staging.d1_databases, [
      {
        binding: "WAITLIST",
        database_name: "faden-waitlist-staging",
        database_id: id,
      },
    ]);
    assert.equal(config.d1_databases, undefined);
    // Dictation's files, in the same way.
    assert.deepEqual(config.env.staging.r2_buckets, [
      { binding: "SPEECH", bucket_name: "some-bucket" },
    ]);
    assert.equal(config.r2_buckets, undefined);
    // Wrangler never gets the variable itself.
    assert.equal(call.env.WAITLIST_DATABASE_ID, undefined);
  }
  assert.match(run.output, /The waitlist's database is bound/);
  assert.ok(!run.output.includes(id));
  const unbound = stubWrangler(t);
  const without = await runDeploy(["staging"], {
    api: cloudflare.api,
    wrangler: unbound,
  });
  assert.equal(without.code, 0, without.output);
  for (const call of unbound.calls())
    assert.equal(JSON.parse(call.config).env.staging.d1_databases, undefined);
  assert.match(
    without.output,
    /no waitlist database is bound, and \/api\/waitlist will answer 503/,
  );
  assert.match(without.output, /\/speech\/\* will answer 503/);
  // An id of the wrong shape stops the run before Wrangler.
  const odd = stubWrangler(t);
  const refused = await runDeploy(["staging"], {
    api: cloudflare.api,
    wrangler: odd,
    env: { WAITLIST_DATABASE_ID: "db-name-not-id" },
  });
  assert.equal(refused.code, 1);
  assert.match(refused.output, /isn't a database id/);
  assert.deepEqual(odd.calls(), []);
});

test("the first publish to an address waits while the new address doesn't answer yet", async (t) => {
  // Staging not attached before: the preflight finds no Worker using it.
  const cloudflare = await standIn(t, {
    ...deployed(),
    [`${A}/workers/scripts`]: [{ id: app.worker }],
    [`${A}/workers/domains`]: [ours],
  });
  const run = await runDeploy(["staging"], {
    api: cloudflare.api,
    wrangler: stubWrangler(t),
  });
  assert.equal(run.code, 0, run.output);
  assert.equal(run.checked[0][1].newAddress, true);
});

test("the staging step stops before the build and Wrangler when CI hasn't passed or the way isn't clear", async (t) => {
  const taken = await standIn(t, {
    ...clear(),
    [`${Z}/dns_records`]: [{ ...record, name: target("staging").host }],
  });
  const wrangler = stubWrangler(t);
  const blocked = await runDeploy(["staging"], { api: taken.api, wrangler });
  assert.equal(blocked.code, 1);
  assert.match(blocked.output, /\(staging\): dns/);
  assert.deepEqual(blocked.built, []);
  assert.deepEqual(wrangler.calls(), []);
  const cloudflare = await standIn(t, deployed());
  const notPassed = await runDeploy(["staging"], {
    api: cloudflare.api,
    wrangler,
    github: {
      api: "https://api.example",
      fetch: async () => ({
        status: 200,
        headers: new Headers(),
        json: async () => ({ workflow_runs: [], check_runs: [] }),
      }),
    },
  });
  assert.equal(notPassed.code, 1);
  assert.match(notPassed.output, /CI hasn't run on commit/);
  assert.deepEqual(notPassed.built, []);
  assert.deepEqual(wrangler.calls(), []);
});

test("the staging step says, without stopping, what the live step will decide", async (t) => {
  const cloudflare = await standIn(t, deployed());
  const run = await runDeploy(["staging"], {
    api: cloudflare.api,
    wrangler: stubWrangler(t),
    page: async () => ({ version: "0.1.10", commit: BEFORE }),
    formats: (commit) => ({ workspace: commit === COMMIT ? 2 : 1 }),
  });
  assert.equal(run.code, 0, run.output);
  assert.match(
    run.summary,
    /older than the live 0\.1\.10: the live step will refuse it/,
  );
  assert.match(
    run.summary,
    /stored format changes \(workspace 1 → 2\).*"format change" ticked/,
  );
});

const actions = { GITHUB_ACTIONS: "true" };

test("the live step, in the workflow: staging again, the version to go back to, the tag, then the live site", async (t) => {
  const cloudflare = await standIn(t, withVersion());
  const wrangler = stubWrangler(t);
  const run = await runDeploy(
    ["live", `--build=${STAMP}`, `--digest=${DIGEST}`],
    {
      api: cloudflare.api,
      wrangler,
      env: actions,
    },
  );
  assert.equal(run.code, 0, run.output);
  // Never built: it publishes the build staging served.
  assert.deepEqual(run.built, []);
  assert.deepEqual(run.once, [
    [
      "https://staging.writer.fdn.md",
      { commit: COMMIT, version: "0.1.9", build: STAMP, staging: true },
    ],
  ]);
  // What is live has its tag (it was verified); then this version's.
  assert.deepEqual(run.tags, [
    ["state", "0.1.8", BEFORE],
    ["release", "0.1.9", COMMIT],
  ]);
  const [dry, real] = wrangler.calls();
  assert.ok(dry.args.includes("--dry-run"));
  assert.ok(!real.args.includes("--env"));
  assert.deepEqual(run.checked, [
    [
      "https://writer.fdn.md",
      {
        commit: COMMIT,
        version: "0.1.9",
        build: STAMP,
        staging: false,
        newAddress: false,
      },
    ],
  ]);
  assert.match(run.outputs, /^outcome=VERIFIED$/m);
  assert.match(run.summary, /^## Live site: VERIFIED/m);
  // Written down before the first write to the live site.
  assert.match(
    run.outputs,
    new RegExp(
      `^publish=started\nversion=0\.1\.9\ntarget=${TARGET}\ntarget_version=0\.1\.8\ntarget_commit=${BEFORE}\n`,
      "m",
    ),
  );
  assert.ok(
    run.summary.indexOf("Publishing web-0.1.9 to the live site now") <
      run.summary.indexOf("## Live site"),
  );
  assert.match(
    run.summary,
    new RegExp(`go back by hand: npx wrangler rollback ${TARGET}`),
  );
  assert.match(run.summary, new RegExp(`Cloudflare version \`${TARGET}\``));
  assert.ok(cloudflare.requests.every((r) => r.method === "GET"));
});

test("the live step goes back to the version noted when the live check fails", async (t) => {
  const cloudflare = await standIn(t, withVersion());
  const wrangler = stubWrangler(t);
  const run = await runDeploy(
    ["live", `--build=${STAMP}`, `--digest=${DIGEST}`],
    {
      api: cloudflare.api,
      wrangler,
      env: actions,
      check: async () => ({ ok: false }),
    },
  );
  assert.equal(run.code, 1);
  const rollback = wrangler.calls().find((call) => call.args[0] === "rollback");
  assert.deepEqual(rollback.args.slice(0, 5), [
    "rollback",
    TARGET,
    "--message",
    "Rolled back: web-0.1.9 failed its live check",
    "--yes",
  ]);
  assert.ok(!rollback.args.includes("--env"));
  assert.deepEqual(run.confirmed, [
    ["https://writer.fdn.md", BEFORE, OLD_STAMP],
  ]);
  assert.match(run.outputs, /^outcome=ROLLED BACK$/m);
  assert.match(run.output, /::error title=Live site: ROLLED BACK::/);
});

test("the live step stops before the tag when the build or staging isn't the one approved", async (t) => {
  const cloudflare = await standIn(t, withVersion());
  for (const [args, more, says] of [
    [
      ["live", "--build=fedcba9876543210", `--digest=${DIGEST}`],
      {},
      /dist\/ is 0123456789abcdef, not fedcba9876543210/,
    ],
    [["live"], {}, /needs --build=<stamp> and --digest=<digest>/],
    [
      ["live", `--build=${STAMP}`, `--digest=${DIGEST}`],
      { checkOnce: async () => ({ ok: false }) },
      /Staging doesn't serve this commit and build/,
    ],
    [
      ["live", `--build=${STAMP}`, `--digest=${DIGEST}`],
      { formats: (c) => ({ workspace: c === COMMIT ? 2 : 1 }) },
      /stored format changes/,
    ],
  ]) {
    const wrangler = stubWrangler(t);
    const run = await runDeploy(args, {
      api: cloudflare.api,
      wrangler,
      env: actions,
      ...more,
    });
    assert.equal(run.code, 1, args.join(" "));
    assert.match(run.output, says);
    assert.deepEqual(run.tags, []);
    assert.deepEqual(wrangler.calls(), []);
    assert.match(run.outputs, /^outcome=STOPPED BEFORE LIVE$/m);
  }
  // With "format change" ticked, the same version goes live.
  const ticked = await runDeploy(
    ["live", `--build=${STAMP}`, `--digest=${DIGEST}`, "--format-change"],
    {
      api: cloudflare.api,
      wrangler: stubWrangler(t),
      env: actions,
      formats: (c) => ({ workspace: c === COMMIT ? 2 : 1 }),
    },
  );
  assert.equal(ticked.code, 0, ticked.output);
});

test("the live step publishes the approved commit when main has moved on, and says so", async (t) => {
  const cloudflare = await standIn(t, withVersion());
  const run = await runDeploy(
    ["live", `--build=${STAMP}`, `--digest=${DIGEST}`],
    {
      api: cloudflare.api,
      wrangler: stubWrangler(t),
      env: actions,
      checkout: {
        headCommit: () => COMMIT,
        releaseCheck: () => {},
        checkBuild: () => "0.1.9",
        version: () => "0.1.9",
        page: () => PAGE,
        file: (dist, file) => Buffer.from(FILES[file]),
        mainHead: () => "c".repeat(40),
      },
    },
  );
  assert.equal(run.code, 0, run.output);
  assert.match(
    run.summary,
    new RegExp(
      `main has moved on to c{40} since; this run publishes its own commit, ${COMMIT}`,
    ),
  );
});

test("a dry run naming another Worker uploads nothing, and a config changed after it was read changes nothing", async (t) => {
  const cloudflare = await standIn(t, deployed());
  const elsewhere = stubWrangler(t, { name: "elsewhere" });
  const stopped = await runDeploy(["staging"], {
    api: cloudflare.api,
    wrangler: elsewhere,
  });
  assert.equal(stopped.code, 1);
  assert.match(
    stopped.output,
    /names the Worker "elsewhere".*Nothing was uploaded/,
  );
  assert.equal(elsewhere.calls().length, 1);
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "wrangler.jsonc");
  writeFileSync(file, readFileSync(CONFIG, "utf8"));
  const wrangler = stubWrangler(t);
  const changed = await runDeploy(["staging"], {
    api: cloudflare.api,
    wrangler,
    configFile: file,
    build: () =>
      writeFileSync(
        file,
        readFileSync(CONFIG, "utf8").replace(
          '"name": "writer-staging"',
          '"name": "elsewhere"',
        ),
      ),
  });
  assert.equal(changed.code, 0, changed.output);
  assert.ok(
    wrangler
      .calls()
      .every(
        (call) => JSON.parse(call.config).env.staging.name === "writer-staging",
      ),
  );
});

test("reviewer's case: an env.live block in the config is refused before the preflight and Wrangler", async (t) => {
  const cloudflare = await standIn(t, deployed());
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shadowed = path.join(dir, "shadowed.jsonc");
  const withLive = loadConfig().config;
  withLive.env.live = {
    ...withLive.env.staging,
    name: "writer-other",
    routes: [{ pattern: "other.fdn.md", custom_domain: true }],
  };
  writeFileSync(shadowed, JSON.stringify(withLive));
  const wrangler = stubWrangler(t);
  const refused = await runDeploy(["staging"], {
    api: cloudflare.api,
    wrangler,
    configFile: shadowed,
  });
  assert.equal(refused.code, 1);
  assert.match(refused.output, /exactly one environment, "staging"/);
  assert.deepEqual(wrangler.calls(), []);
  assert.equal(cloudflare.requests.length, 0);
});

test("reviewer's case: the dry run can't be turned into a deploy by a forwarded option", async () => {
  const { code, output } = await new Promise((done) =>
    execFile(
      "npm",
      ["run", "deploy:dry-run", "--", "--no-dry-run"],
      {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
      },
      (error, stdout, stderr) =>
        done({ code: error?.code ?? 0, output: stdout + stderr }),
    ),
  );
  assert.equal(code, 1, output);
  assert.match(output, /takes no options, and was given 1/);
  assert.ok(!/vite|tsc -b/.test(output), "nothing was built");
});

test("reviewer's case: an asset changed after staging, with the page kept, stops the live step before the tag", async (t) => {
  const cloudflare = await standIn(t, withVersion());
  // The files in dist/ aren't the ones the Staging job uploaded.
  const changed = stubWrangler(t);
  const byDigest = await runDeploy(
    ["live", `--build=${STAMP}`, `--digest=${"d".repeat(64)}`],
    { api: cloudflare.api, wrangler: changed, env: actions },
  );
  assert.equal(byDigest.code, 1);
  assert.match(byDigest.output, /aren't the ones the Staging job uploaded/);
  assert.deepEqual(byDigest.tags, []);
  assert.deepEqual(changed.calls(), []);
  // Staging serves another entry script than the one in dist/.
  const other = stubWrangler(t);
  const byBytes = await runDeploy(
    ["live", `--build=${STAMP}`, `--digest=${DIGEST}`],
    {
      api: cloudflare.api,
      wrangler: other,
      env: actions,
      fetchFile: async (url) => {
        const file = new URL(url).pathname;
        return Buffer.from(
          file === "/assets/index-abc.js" ? "console.log(2)" : FILES[file],
        );
      },
    },
  );
  assert.equal(byBytes.code, 1);
  assert.match(
    byBytes.output,
    /FAIL staging serves \/assets\/index-abc\.js as it is in the build/,
  );
  assert.deepEqual(byBytes.tags, []);
  assert.deepEqual(other.calls(), []);
});

test("reviewer's case: a live version not shown to be verified isn't adopted as the one to go back to", async (t) => {
  const cloudflare = await standIn(t, withVersion());
  const live = { version: "0.1.8", commit: BEFORE, stamp: OLD_STAMP };
  for (const [more, says] of [
    // GitHub's last verified deploy is another commit.
    [
      { lastVerified: async () => "f".repeat(40) },
      /last successful production deployment is commit f{40}/,
    ],
    // None at all.
    [{ lastVerified: async () => null }, /deployment is none/],
    // Verified, but no tag on that commit.
    [
      {
        tags: {
          state: () => "free",
          release: () => {
            throw new Error("must not tag");
          },
        },
      },
      /web-0\.1\.8 isn't tagged on e{40}/,
    ],
  ]) {
    const wrangler = stubWrangler(t);
    const run = await runDeploy(
      ["live", `--build=${STAMP}`, `--digest=${DIGEST}`],
      {
        api: cloudflare.api,
        wrangler,
        env: actions,
        page: async () => live,
        ...more,
      },
    );
    assert.equal(run.code, 1);
    assert.match(run.output, says);
    assert.match(run.output, /"accept live version" ticked/);
    assert.deepEqual(wrangler.calls(), []);
  }
  // Accepted on purpose: it goes on, and says so.
  const accepted = await runDeploy(
    ["live", `--build=${STAMP}`, `--digest=${DIGEST}`, "--accept-live-version"],
    {
      api: cloudflare.api,
      wrangler: stubWrangler(t),
      env: actions,
      lastVerified: async () => null,
    },
  );
  assert.equal(accepted.code, 0, accepted.output);
  assert.match(
    accepted.summary,
    /Accepted on purpose as the version to go back to/,
  );
});

test("reviewer's case: the staging step can't publish to the live Worker, whatever the config says", async (t) => {
  const cloudflare = await standIn(t, deployed());
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "wrangler.jsonc");
  const config = loadConfig().config;
  config.env.staging.name = "writer";
  config.env.staging.routes = [
    { pattern: "writer.fdn.md", custom_domain: true },
  ];
  writeFileSync(file, JSON.stringify(config));
  const wrangler = stubWrangler(t);
  const run = await runDeploy(["staging"], {
    api: cloudflare.api,
    wrangler,
    configFile: file,
  });
  assert.equal(run.code, 1);
  assert.match(
    run.output,
    /it must be "writer-staging" at staging\.writer\.fdn\.md/,
  );
  assert.deepEqual(wrangler.calls(), []);
  assert.equal(cloudflare.requests.length, 0);
});

test("reviewer's case: going back counts only when Cloudflare runs the version noted, alone", async (t) => {
  const answers = withVersion();
  const path_ = `${A}/workers/scripts/${app.worker}/deployments`;
  const wrangler = stubWrangler(t);
  // Cloudflare keeps showing the new version: the rollback didn't take.
  Object.defineProperty(answers, path_, {
    enumerable: true,
    get: () => ({
      deployments: [
        {
          created_on: "2026-12-05T00:00:00Z",
          versions: [
            {
              version_id: wrangler.calls().some((c) => c.args[0] === "rollback")
                ? "99999999-2222-3333-4444-555555555555"
                : TARGET,
              percentage: 100,
            },
          ],
        },
      ],
    }),
  });
  const cloudflare = await standIn(t, answers);
  const run = await runDeploy(
    ["live", `--build=${STAMP}`, `--digest=${DIGEST}`],
    {
      api: cloudflare.api,
      wrangler,
      env: actions,
      check: async () => ({ ok: false }),
    },
  );
  assert.equal(run.code, 1);
  assert.match(
    run.output,
    new RegExp(`FAIL Cloudflare runs version ${TARGET} alone`),
  );
  assert.equal(
    wrangler.calls().filter((c) => c.args[0] === "rollback").length,
    2,
  );
  assert.deepEqual(run.confirmed, []);
  assert.match(run.outputs, /^outcome=ROLLBACK FAILED$/m);
});

test("reviewer's case: the version to go back to is the exact Cloudflare version that was verified", async (t) => {
  for (const [annotations, page, says] of [
    // A failed candidate with the same commit and another build.
    [
      {
        "workers/tag": "web-0.1.8",
        "workers/message": `web-0.1.8 ${BEFORE} 2222222222222222`,
      },
      { version: "0.1.8", commit: BEFORE, stamp: OLD_STAMP },
      /build 2222222222222222\), but the live site serves web-0\.1\.8 \(commit e{40}, build 1111111111111111\)/,
    ],
    // Cloudflare's active version is a candidate; the page still serves
    // the old build.
    [
      {
        "workers/tag": "web-0.1.9",
        "workers/message": `web-0.1.9 ${COMMIT} ${STAMP}`,
      },
      { version: "0.1.8", commit: BEFORE, stamp: OLD_STAMP },
      /is web-0\.1\.9 .* but the live site serves web-0\.1\.8/,
    ],
    // A version published without its commit and build (the old workflow).
    [
      { "workers/tag": "web-0.1.8" },
      { version: "0.1.8", commit: BEFORE, stamp: OLD_STAMP },
      new RegExp(
        `Cloudflare version ${TARGET} doesn't name its version, commit and build`,
      ),
    ],
  ]) {
    const cloudflare = await standIn(t, withVersion(annotations));
    const wrangler = stubWrangler(t);
    const run = await runDeploy(
      ["live", `--build=${STAMP}`, `--digest=${DIGEST}`],
      { api: cloudflare.api, wrangler, env: actions, page: async () => page },
    );
    assert.equal(run.code, 1);
    assert.match(run.output, says);
    assert.match(run.output, /won't be the version to go back to/);
    assert.deepEqual(
      run.tags.filter(([kind]) => kind === "release"),
      [],
    );
    assert.deepEqual(wrangler.calls(), []);
  }
  // Accepting on purpose names exactly what is accepted.
  const cloudflare = await standIn(
    t,
    withVersion({ "workers/tag": "web-0.1.8" }),
  );
  const accepted = await runDeploy(
    ["live", `--build=${STAMP}`, `--digest=${DIGEST}`, "--accept-live-version"],
    { api: cloudflare.api, wrangler: stubWrangler(t), env: actions },
  );
  assert.equal(accepted.code, 0, accepted.output);
  assert.match(
    accepted.summary,
    new RegExp(
      `Cloudflare version ${TARGET}, web-0\\.1\\.8, commit ${BEFORE}, build ${OLD_STAMP}`,
    ),
  );
});

test("reviewer's case: a Live job killed after it published has already logged how to go back by hand", async (t) => {
  const cloudflare = await standIn(t, withVersion());
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-killed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = fileURLToPath(new URL("..", import.meta.url));
  // Wrangler that answers the dry run, then kills the deploy (its parent)
  // as soon as the real upload starts: a runner lost mid-publish.
  const bin = path.join(dir, "wrangler.mjs");
  writeFileSync(
    bin,
    `import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const file = args[args.indexOf("--config") + 1];
const config = JSON.parse(readFileSync(file, "utf8"));
if (!args.includes("--dry-run")) process.kill(process.ppid, "SIGKILL");
console.log("Read 4 files from the assets directory " + path.resolve(path.dirname(file), config.assets.directory));
writeFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH, JSON.stringify({ type: "deploy", worker_name: config.name, worker_name_overridden: false }) + "\\n");
`,
  );
  // The Live job's deploy, with stand-ins, in its own process.
  const driver = path.join(dir, "driver.mjs");
  writeFileSync(
    driver,
    `import { deploy } from ${JSON.stringify(new URL("../scripts/deploy-run.mjs", import.meta.url).href)};
const FILES = ${JSON.stringify(FILES)};
await deploy(["live", "--build=${STAMP}", "--digest=${DIGEST}"], {
  env: {
    PATH: process.env.PATH,
    CLOUDFLARE_API_TOKEN: ${JSON.stringify(DEPLOY)},
    CLOUDFLARE_ACCOUNT_ID: ${JSON.stringify(ACCOUNT)},
    GITHUB_ACTIONS: "true",
    GITHUB_REPOSITORY: "owner/project",
    GITHUB_OUTPUT: ${JSON.stringify(path.join(dir, "outputs"))},
    GITHUB_STEP_SUMMARY: ${JSON.stringify(path.join(dir, "summary"))},
  },
  api: ${JSON.stringify(cloudflare.api)},
  checkout: {
    headCommit: () => "${COMMIT}",
    releaseCheck: () => {},
    checkBuild: () => "0.1.9",
    page: () => FILES["/index.html"],
    file: (dist, f) => Buffer.from(FILES[f]),
    mainHead: () => "${COMMIT}",
  },
  digest: () => "${DIGEST}",
  fetchFile: async (url) => Buffer.from(FILES[new URL(url).pathname]),
  checkOnce: async () => ({ ok: true }),
  check: async () => ({ ok: true }),
  page: async () => ({ version: "0.1.8", commit: "${BEFORE}", stamp: "${OLD_STAMP}" }),
  formats: () => ({ workspace: 1 }),
  lastVerified: async () => "${BEFORE}",
  tags: {
    state: (v, c, { commit }) => (commit === "${BEFORE}" ? "already" : "free"),
    release: () => "tagged",
  },
  wrangler: { bin: ${JSON.stringify(bin)} },
  log: (line) => console.log(line),
});
`,
  );
  // Asynchronously: the stand-in for Cloudflare answers from this process.
  const killed = await new Promise((done) =>
    execFile(process.execPath, [driver], (error, stdout, stderr) =>
      done({ signal: error?.signal ?? null, stdout, stderr }),
    ),
  );
  assert.equal(killed.signal, "SIGKILL", killed.stderr);
  // In the log before the tag was pushed, so it survives the job: the
  // Outcome job points to it when the job's outputs never arrive.
  const go = killed.stdout.indexOf(
    `To go back by hand: npx wrangler rollback ${TARGET}`,
  );
  assert.ok(go >= 0, killed.stdout);
  assert.ok(go < killed.stdout.indexOf("Tagged web-0.1.9"), killed.stdout);
  assert.ok(
    killed.stdout.includes("Publishing version 0.1.9 to the live site"),
  );
});
