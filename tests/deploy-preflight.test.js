// The preflight and the deploy's refusal, against a stand-in for Cloudflare's
// API on this machine. Nothing here reaches Cloudflare.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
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
    [[], {}, /The first argument names the site/],
    [["--worker-is-ours"], {}, /The first argument names the site/],
    [["live", "--name", "x"], {}, /Unknown option "--name"/],
    [["live", "--staging-only"], {}, /Unknown option "--staging-only"/],
    // Another API for the preflight than the one Wrangler publishes to.
    [
      ["live"],
      { CLOUDFLARE_API_BASE_URL: untouched.api },
      /would change what Wrangler publishes, or where: CLOUDFLARE_API_BASE_URL\./,
    ],
    [
      ["staging"],
      { WRANGLER_CI_OVERRIDE_NAME: "writer", CLOUDFLARE_ENV: "staging" },
      /or where: CLOUDFLARE_ENV, WRANGLER_CI_OVERRIDE_NAME\./,
    ],
    [["live"], { npm_config_staging_only: "" }, /npm took --staging-only/],
    [["live"], { CLOUDFLARE_ACCOUNT_ID: "" }, /Set CLOUDFLARE_ACCOUNT_ID/],
    [["live"], { CLOUDFLARE_API_TOKEN: "" }, /Set CLOUDFLARE_API_TOKEN/],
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

const PAGE = `<head><meta name="build" content="0123456789abcdef" /><meta name="version" content="0.1.9" />`;

/** deploy() with stand-ins for git, the build and the check. */
async function runDeploy(args, { api, wrangler, ...more }) {
  const lines = [];
  const checked = [];
  const prepared = [];
  const built = [];
  const code = await deploy(args, {
    env: {
      PATH: process.env.PATH,
      HOME: "/home/someone",
      CLOUDFLARE_API_TOKEN: DEPLOY,
      CLOUDFLARE_SETUP_TOKEN: SETUP,
      CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
      GITHUB_TOKEN: "ghs_madeUp",
    },
    api,
    build: () => built.push("built"),
    checkout: {
      headCommit: () => "a".repeat(40),
      releaseCheck: () => {},
      checkBuild: () => "0.1.9",
      page: () => PAGE,
    },
    prepare: (from, to) => prepared.push([from, to]),
    wrangler: { bin: wrangler.bin },
    check: async (address, options) => {
      checked.push([address, options]);
      return { ok: true };
    },
    log: (line) => lines.push(line),
    ...more,
  });
  return { code, lines, checked, prepared, built, output: lines.join("\n") };
}

test("the deploy publishes to the Worker the preflight checked, from one config, with only the allowed environment", async (t) => {
  const cloudflare = await standIn(t, deployed());
  const COMMIT = "a".repeat(40);
  const root = fileURLToPath(new URL("..", import.meta.url));
  const { config, sites } = loadConfig();

  const live = stubWrangler(t);
  const published = await runDeploy(["live"], {
    api: cloudflare.api,
    wrangler: live,
  });
  assert.equal(published.code, 0, published.output);
  assert.deepEqual(published.built, ["built"]);
  const [dry, real] = live.calls();
  assert.equal(live.calls().length, 2);
  // One file, outside the checkout, with the config as it was read, for
  // both; and gone afterwards.
  const file = dry.args[dry.args.indexOf("--config") + 1];
  assert.equal(real.args[real.args.indexOf("--config") + 1], file);
  assert.ok(!file.startsWith(root));
  assert.ok(!existsSync(file));
  for (const call of [dry, real]) {
    assert.deepEqual(JSON.parse(call.config), config);
    assert.deepEqual(call.args.slice(-4), [
      "--config",
      file,
      "--env-file",
      os.devNull,
    ]);
    assert.ok(!call.args.includes("--env"));
    // Only the allow-list, and the settings chosen here.
    assert.deepEqual(Object.keys(call.env).sort(), [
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
    assert.notEqual(call.env.HOME, "/home/someone");
  }
  assert.deepEqual(dry.args.slice(0, 2), ["deploy", "--dry-run"]);
  assert.deepEqual(real.args.slice(0, 5), [
    "deploy",
    "--tag",
    "web-0.1.9",
    "--message",
    `web-0.1.9 ${COMMIT}`,
  ]);
  assert.deepEqual(published.checked, []);
  assert.deepEqual(published.prepared, []);
  assert.match(published.output, /Uploaded with \[hidden\] to \[hidden\]/);
  // Reviewer's case: a token inside Wrangler's JSON, split by "\n".
  assert.match(published.output, /"error":"bad token \[hidden\]"/);
  assert.ok(!published.output.includes(DEPLOY.slice(5)));
  for (const secret of [DEPLOY, SETUP, ACCOUNT])
    assert.ok(!published.output.includes(secret));

  const staging = stubWrangler(t);
  const staged = await runDeploy(["staging"], {
    api: cloudflare.api,
    wrangler: staging,
  });
  assert.equal(staged.code, 0, staged.output);
  assert.ok(
    staging
      .calls()
      .every((call) => call.args.join(" ").includes("--env staging")),
  );
  assert.deepEqual(staged.prepared, [
    [sites.live.assets, sites.staging.assets],
  ]);
  assert.deepEqual(staged.checked, [
    [
      "https://staging.writer.fdn.md",
      {
        commit: COMMIT,
        version: "0.1.9",
        build: "0123456789abcdef",
        staging: true,
      },
    ],
  ]);
  const failing = await runDeploy(["staging"], {
    api: cloudflare.api,
    wrangler: stubWrangler(t),
    check: async () => ({ ok: false }),
  });
  assert.equal(failing.code, 1);
  assert.match(failing.output, /Staging failed its check/);
});

test("the deploy stops before Wrangler when the preflight doesn't find the way clear", async (t) => {
  for (const [answers, args, says] of [
    [
      { ...clear(), [`${Z}/dns_records`]: [record] },
      ["live"],
      /Not deployed.*dns/,
    ],
    [
      {
        ...clear(),
        [`${Z}/dns_records`]: [{ ...record, name: target("staging").host }],
      },
      ["staging"],
      /Staging, staging\.writer\.fdn\.md:[\s\S]*Not deployed.*dns/,
    ],
  ]) {
    const cloudflare = await standIn(t, answers);
    const wrangler = stubWrangler(t);
    const result = await runDeploy(args, { api: cloudflare.api, wrangler });
    assert.equal(result.code, 1);
    assert.match(result.output, says);
    assert.deepEqual(result.built, []);
    assert.deepEqual(wrangler.calls(), []);
  }
  // Unreadable: refused as well.
  const refused = await standIn(t, clear(), { allow: () => false });
  const wrangler = stubWrangler(t);
  assert.equal(
    (await runDeploy(["live"], { api: refused.api, wrangler })).code,
    1,
  );
  assert.deepEqual(wrangler.calls(), []);
});

test("a dry run naming another Worker uploads nothing; an upload Wrangler doesn't confirm says it may have happened", async (t) => {
  const cloudflare = await standIn(t, deployed());
  const elsewhere = stubWrangler(t, { name: "elsewhere" });
  const stopped = await runDeploy(["live"], {
    api: cloudflare.api,
    wrangler: elsewhere,
  });
  assert.equal(stopped.code, 1);
  assert.match(
    stopped.output,
    /names the Worker "elsewhere".*Nothing was uploaded/,
  );
  assert.equal(elsewhere.calls().length, 1);
  assert.ok(elsewhere.calls()[0].args.includes("--dry-run"));
  // A config read once: changing the file after the preflight changes
  // nothing that is published (the dry run and upload read the copy).
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "wrangler.jsonc");
  writeFileSync(file, readFileSync(CONFIG, "utf8"));
  const wrangler = stubWrangler(t);
  const changed = await runDeploy(["live"], {
    api: cloudflare.api,
    wrangler,
    configFile: file,
    build: () =>
      writeFileSync(
        file,
        readFileSync(CONFIG, "utf8").replace(
          '"name": "writer"',
          '"name": "elsewhere"',
        ),
      ),
  });
  assert.equal(changed.code, 0, changed.output);
  assert.ok(
    wrangler.calls().every((call) => JSON.parse(call.config).name === "writer"),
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
  const before = cloudflare.requests.length;
  const live = stubWrangler(t);
  const refused = await runDeploy(["live"], {
    api: cloudflare.api,
    wrangler: live,
    configFile: shadowed,
  });
  assert.equal(refused.code, 1);
  assert.match(refused.output, /exactly one environment, "staging"/);
  assert.deepEqual(live.calls(), []);
  assert.equal(cloudflare.requests.length, before);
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
