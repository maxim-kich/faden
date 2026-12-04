// Looks at Cloudflare before a deploy and changes nothing:
//   npm run deploy:preflight
// Each line is one item of the checklist in docs/maintainers/deploying-web.md:
//   ok    as it should be
//   STOP  something is in the way or set wrong; don't deploy, look first
//   ?     could not check, and which permission that needs
// It ends with 0 when all is ok, 1 after a STOP, and 2 when nothing stops
// but something could not be checked.
//
// CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID come from the environment.
// CLOUDFLARE_SETUP_TOKEN is optional: a second token, tried when the first
// may not read something. Tokens, IDs and Cloudflare's own error texts (which
// can hold IDs) are never printed.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The Worker's name and the app's address, from wrangler.jsonc. */
export function target() {
  const file = new URL("../wrangler.jsonc", import.meta.url);
  const config = JSON.parse(
    readFileSync(file, "utf8")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,(\s*[}\]])/g, "$1"),
  );
  const host = config.routes[0].pattern;
  return { worker: config.name, host, zone: host.replace(/^[^.]+\./, "") };
}

/** The redirect rule the deploy guide (docs/maintainers/deploying-web.md) documents. */
export const redirectRule = (host) => ({
  expression: `(http.request.full_uri wildcard r"http://${host}/*")`,
  target: `wildcard_replace(http.request.full_uri, r"http://${host}/*", r"https://${host}/\${1}")`,
});

/** Whether a route or Page Rule pattern can match some page of the host. */
export function matchesHost(pattern, host) {
  if (typeof pattern !== "string") return true;
  const name = pattern.replace(/^[a-z*]+:\/\//i, "").split("/")[0];
  const literal = name
    .replace(/:(\d+|\*)$/, "")
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${literal.join(".*")}$`, "i").test(host);
}

/** A check that couldn't be made; `why` is safe to print. */
class Unreadable extends Error {}

/** Reads from Cloudflare's API. There is no way to send anything but GET. */
function reader({ tokens, api }) {
  const base = new URL(api);
  if (
    base.protocol !== "https:" &&
    !["127.0.0.1", "localhost"].includes(base.hostname)
  )
    throw new Error("The API address must use https.");
  async function once(token, where) {
    let response;
    try {
      response = await fetch(api.replace(/\/$/, "") + where, {
        method: "GET",
        redirect: "error",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      return { status: 0 };
    }
    const body = await response.json().catch(() => null);
    return { status: response.status, body };
  }
  /** One answer. `missing` says a 404 means "there is none". */
  async function get(where, needs, { missing = false, usable } = {}) {
    let refused = false;
    let invalid = false;
    let problem = "";
    for (const token of tokens) {
      const { status, body } = await once(token, where);
      if (status === 200 && body?.success === true) {
        if (!usable || usable(body)) return body;
        refused = true;
      } else if (status === 404 && missing) return null;
      else if (status === 403) refused = true;
      else if (status === 400 || status === 401) invalid = true;
      else problem = status ? `HTTP ${status}` : "no answer";
    }
    if (problem) throw new Unreadable(`Cloudflare: ${problem}`);
    if (refused) throw new Unreadable(`needs ${needs}`);
    throw new Unreadable(
      invalid
        ? `a token is not valid, or it needs ${needs}`
        : "there is no token to read with",
    );
  }
  /** Every item of a list, however many pages it has. */
  async function list(where, needs, options) {
    const items = [];
    for (let page = 1; page <= 200; page++) {
      const at =
        page === 1
          ? where
          : `${where}${where.includes("?") ? "&" : "?"}page=${page}`;
      const body = await get(at, needs, options);
      if (!Array.isArray(body.result))
        throw new Unreadable("Cloudflare: unexpected answer");
      items.push(...body.result);
      const pages = body.result_info?.total_pages ?? 1;
      if (page >= pages) return items;
    }
    throw new Unreadable("Cloudflare: too many pages");
  }
  return { get, list };
}

const NEEDS = {
  zone: "Zone · Zone · Read",
  dns: "Zone · DNS · Read",
  routes: "Zone · Workers Routes · Read",
  settings: "Zone · Zone Settings · Read",
  redirects:
    "Zone · Single Redirect · Read (API name: Dynamic URL Redirects Read)",
  cache: "Zone · Cache Rules · Read (API name: Cache Settings Read)",
  pageRules: "Zone · Page Rules · Read",
  bots: "Zone · Bot Management · Read",
  workers: "Account · Workers Scripts · Read",
  pages: "Account · Cloudflare Pages · Read (API name: Pages Read)",
  analytics: "Account · Account Settings · Read",
};

/**
 * Runs every check. Results have an `id`, a `state` ("ok", "stop" or
 * "unchecked") and a `text`. `deployed` is true when the address already
 * belongs to this Worker, so a deploy is an update; null when unknown.
 * `workerIsOurs`: a first deploy uploaded the Worker but couldn't attach
 * the address, so the existing Worker is this app.
 */
export async function preflight({
  tokens,
  account,
  worker,
  host,
  zone,
  api = "https://api.cloudflare.com/client/v4",
  workerIsOurs = false,
}) {
  const { get, list } = reader({ tokens: tokens.filter(Boolean), api });
  const results = [];
  const add = (id, state, text) => results.push({ id, state, text });
  const ok = (id, good, yes, no) =>
    add(id, good ? "ok" : "stop", good ? yes : no);
  /** One check; whatever can't be read is said, never passed. */
  async function check(id, what, run) {
    try {
      return await run();
    } catch (e) {
      const why =
        e instanceof Unreadable ? e.message : "Cloudflare: unexpected answer";
      add(id, "unchecked", `${what}: could not check: ${why}`);
      return undefined;
    }
  }
  const accountPath = `/accounts/${account}`;

  // Whose is the address now? Read first: the other checks depend on it.
  const scripts = await check("worker", `the Worker name "${worker}"`, () =>
    list(`${accountPath}/workers/scripts`, NEEDS.workers),
  );
  const domains = await check("domain", `custom domain ${host}`, () =>
    list(`${accountPath}/workers/domains`, NEEDS.workers),
  );
  const exists = scripts?.some((s) => s.id === worker);
  const attached = domains?.filter((d) => d.hostname?.toLowerCase() === host);
  const deployed =
    scripts && domains
      ? exists &&
        attached.length > 0 &&
        attached.every((d) => d.service === worker)
      : null;
  if (scripts && (deployed !== null || !exists))
    ok(
      "worker",
      !exists || deployed || workerIsOurs,
      exists
        ? `the Worker "${worker}" is this app`
        : `no Worker is named "${worker}"`,
      `a Worker named "${worker}" exists, and a deploy would replace it`,
    );
  else if (scripts)
    add(
      "worker",
      "unchecked",
      `a Worker named "${worker}" exists: could not check whether it is this app: needs ${NEEDS.workers}`,
    );
  if (domains)
    ok(
      "domain",
      attached.every((d) => d.service === worker),
      attached.length
        ? `${host} belongs to the Worker "${worker}"`
        : `no Worker uses ${host}`,
      `another Worker uses ${host}, and a deploy would take it over`,
    );
  await check("pages", "Pages projects", async () => {
    const projects = await list(`${accountPath}/pages/projects`, NEEDS.pages);
    ok(
      "pages",
      !projects.some(
        (p) =>
          p.name === worker ||
          !Array.isArray(p.domains) ||
          p.domains.some((d) => String(d).toLowerCase() === host),
      ),
      `no Pages project is named "${worker}" or uses ${host}`,
      `a Pages project is named "${worker}" or may use ${host}`,
    );
  });

  // Everything about the domain needs its ID. A token that may not see the
  // domain gets an empty list, not an error.
  const found = await check("zone", zone, async () => {
    const { result } = await get(
      `/zones?name=${encodeURIComponent(zone)}`,
      NEEDS.zone,
      { usable: (body) => body.result?.some((z) => z.name === zone) },
    );
    return result.filter((z) => z.name === zone);
  });
  const here = found?.find((z) => z.account?.id === account);
  if (found)
    ok(
      "zone",
      here?.status === "active" && !here.paused,
      `${zone} is active in this account`,
      `${zone} isn't active in this account`,
    );
  /** A check of the domain, when its ID is known. */
  const zoneCheck = (id, what, run) =>
    check(id, what, () => {
      if (!here) throw new Unreadable(`${zone} was not found, see above`);
      return run(`/zones/${here.id}`);
    });

  await zoneCheck("dns", "DNS records", async (at) => {
    const records = (
      await list(
        `${at}/dns_records?name.exact=${encodeURIComponent(host)}`,
        NEEDS.dns,
      )
    ).filter((r) => r.name?.toLowerCase() === host);
    if (records.length && deployed === null)
      throw new Unreadable(
        `${host} has one, and whether it is the app's own needs ${NEEDS.workers}`,
      );
    ok(
      "dns",
      !records.length || deployed,
      records.length
        ? `the DNS record for ${host} is the app's own`
        : `no DNS record for ${host}`,
      `there is a DNS record for ${host}, and a deploy would replace it`,
    );
  });
  await zoneCheck("routes", "Workers routes", async (at) => {
    const routes = await list(`${at}/workers/routes`, NEEDS.routes);
    ok(
      "routes",
      !routes.some((r) => matchesHost(r.pattern, host)),
      `no Workers route matches ${host}`,
      `a Workers route matches ${host} and can run before the app`,
    );
  });

  /** A zone setting's value. */
  const setting = async (at, name) => {
    const { result } = await get(`${at}/settings/${name}`, NEEDS.settings);
    if (result?.value === undefined)
      throw new Unreadable("Cloudflare: unexpected answer");
    return result.value;
  };
  /** The enabled rules of one kind; none when the domain has no such list. */
  const rules = async (at, phase, needs) => {
    const body = await get(`${at}/rulesets/phases/${phase}/entrypoint`, needs, {
      missing: true,
    });
    return (body?.result?.rules ?? []).filter((r) => r.enabled !== false);
  };
  // Either is enough: Always Use HTTPS for the whole domain, or the rule.
  await zoneCheck("https", "http sent to https", async (at) => {
    const unread = [];
    const attempt = (run) =>
      run().catch((e) => {
        if (!(e instanceof Unreadable)) throw e;
        unread.push(e.message);
      });
    if ((await attempt(() => setting(at, "always_use_https"))) === "on")
      return add("https", "ok", "Always Use HTTPS is on");
    const redirects = await attempt(() =>
      rules(at, "http_request_dynamic_redirect", NEEDS.redirects),
    );
    const wanted = redirectRule(host);
    const squeeze = (text) => String(text).replace(/\s+/g, " ").trim();
    // First, as the first redirect rule that matches wins.
    const rule = redirects?.[0];
    const value = rule?.action_parameters?.from_value;
    if (
      rule?.action === "redirect" &&
      squeeze(rule.expression) === wanted.expression &&
      squeeze(value?.target_url?.expression) === wanted.target &&
      value.status_code === 301 &&
      value.preserve_query_string === true
    )
      return add(
        "https",
        "ok",
        `the first redirect rule sends ${host} to https`,
      );
    if (unread.length) throw new Unreadable(unread.join("; "));
    add(
      "https",
      "stop",
      `nothing sends http://${host} to https: Always Use HTTPS is off, and the deploy guide's rule isn't the first redirect rule`,
    );
  });

  await zoneCheck("bots", "Bot Fight Mode", async (at) => {
    const { result } = await get(`${at}/bot_management`, NEEDS.bots);
    if (typeof result?.fight_mode !== "boolean")
      throw new Unreadable("Cloudflare: unexpected answer");
    ok(
      "bots",
      !result.fight_mode && result.enable_js !== true,
      "Bot Fight Mode and its JavaScript checks are off",
      "Bot Fight Mode or its JavaScript checks are on (cookies, scripts)",
    );
  });
  for (const [id, name, what, good, wrong] of [
    ["rocket", "rocket_loader", "Rocket Loader", "off", "on (scripts)"],
    [
      "email",
      "email_obfuscation",
      "Email Address Obfuscation",
      "off",
      "on (scripts)",
    ],
    [
      "ttl",
      "browser_cache_ttl",
      "Browser Cache TTL",
      0,
      'not "Respect Existing Headers" (updates arrive late)',
    ],
  ])
    await zoneCheck(id, what, async (at) =>
      ok(
        id,
        (await setting(at, name)) === good,
        `${what} is ${good === 0 ? '"Respect Existing Headers"' : good}`,
        `${what} is ${wrong}`,
      ),
    );
  await zoneCheck("analytics", "Web Analytics", async () => {
    const sites = await list(
      `${accountPath}/rum/site_info/list`,
      NEEDS.analytics,
    );
    ok(
      "analytics",
      !sites.some(
        (s) =>
          s.auto_install !== false &&
          s.ruleset?.enabled !== false &&
          (!s.ruleset ||
            s.ruleset.zone_tag === here.id ||
            s.ruleset.zone_name === zone),
      ),
      `Web Analytics adds nothing to ${zone}`,
      `Web Analytics may add its script to ${zone}`,
    );
  });
  await zoneCheck("cache", "cache rules", async (at) =>
    ok(
      "cache",
      !(await rules(at, "http_request_cache_settings", NEEDS.cache)).length,
      "no cache rules",
      `there are cache rules: check that none matches ${host}`,
    ),
  );
  await zoneCheck("pagerules", "Page Rules", async (at) => {
    const pageRules = await list(
      `${at}/pagerules?status=active`,
      NEEDS.pageRules,
    );
    ok(
      "pagerules",
      !pageRules.some((rule) =>
        (rule.targets?.length ? rule.targets : [{}]).some((t) =>
          matchesHost(t.constraint?.value, host),
        ),
      ),
      `no Page Rule matches ${host}`,
      `a Page Rule may match ${host}`,
    );
  });
  return { results, deployed };
}

/**
 * What must be ok before a deploy; returns the checks that aren't. Wrangler
 * replaces a Worker, a domain or a DNS record without asking, so a check
 * that couldn't be made counts as not ok. Once the address belongs to this
 * Worker, a deploy only updates it and nothing else can be replaced.
 */
export function blocking({ results, deployed }) {
  const must = deployed
    ? ["worker", "domain"]
    : ["worker", "domain", "zone", "dns", "routes", "https"];
  return must.filter(
    (id) =>
      !results.some((r) => r.id === id) ||
      results.some((r) => r.id === id && r.state !== "ok"),
  );
}

/** The tokens and the account from the environment, or what is missing. */
export function credentials(env = process.env) {
  const account = env.CLOUDFLARE_ACCOUNT_ID ?? "";
  if (!env.CLOUDFLARE_API_TOKEN)
    throw new Error("Set CLOUDFLARE_API_TOKEN for this command.");
  if (!/^[0-9a-f]{32}$/i.test(account))
    throw new Error(
      "Set CLOUDFLARE_ACCOUNT_ID (32 letters and digits) for this command.",
    );
  return {
    tokens: [env.CLOUDFLARE_API_TOKEN, env.CLOUDFLARE_SETUP_TOKEN],
    account: account.toLowerCase(),
    ...(env.CLOUDFLARE_API_BASE_URL && { api: env.CLOUDFLARE_API_BASE_URL }),
  };
}

const MARKS = { ok: "ok  ", stop: "STOP", unchecked: "?   " };
export function print({ results }) {
  for (const { state, text } of results) console.log(`${MARKS[state]} ${text}`);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const report = await preflight({
      ...credentials(),
      ...target(),
      workerIsOurs: process.argv.includes("--worker-is-ours"),
    });
    print(report);
    const count = (state) =>
      report.results.filter((r) => r.state === state).length;
    console.log(
      count("stop")
        ? `\n${count("stop")} STOP: don't deploy or change anything before looking.`
        : count("unchecked")
          ? `\nNothing to stop for, but ${count("unchecked")} could not be checked.`
          : "\nEverything checked is as expected.",
    );
    process.exitCode = count("stop") ? 1 : count("unchecked") ? 2 : 0;
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
