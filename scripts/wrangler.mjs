// Runs Wrangler so that only this script decides what is published where.
//
// Wrangler reads more than its arguments. In the pinned version (4.160.1)
// these can change the Worker's name, the environment, the account, the API
// it talks to, the config, or what it writes to disk:
//   CLOUDFLARE_ENV                     the environment, when --env isn't given
//   WRANGLER_CI_OVERRIDE_NAME          the Worker's name, after the config is read
//   WRANGLER_CI_MATCH_TAG, WRANGLER_CI_GENERATE_PREVIEW_ALIAS, WORKERS_CI_BRANCH
//                                      Workers Builds: tag checks, preview aliases
//   OPEN_NEXT_DEPLOY                   another deploy path
//   CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, CLOUDFLARE_API_KEY,
//   CLOUDFLARE_EMAIL, CLOUDFLARE_AUTH_PROFILE, CLOUDFLARE_AUTH_USE_KEYRING,
//   CLOUDFLARE_CLIENT_ID, WRANGLER_CLIENT_ID, WRANGLER_CF_AUTHORIZATION_TOKEN,
//   CLOUDFLARE_ACCESS_CLIENT_ID, CLOUDFLARE_ACCESS_CLIENT_SECRET
//                                      who it is and which account
//   CLOUDFLARE_API_BASE_URL, WRANGLER_API_ENVIRONMENT, CLOUDFLARE_API_HEADERS,
//   CLOUDFLARE_COMPLIANCE_REGION, WRANGLER_AUTH_DOMAIN, WRANGLER_AUTH_URL,
//   WRANGLER_TOKEN_URL, WRANGLER_REVOKE_URL
//                                      which API, and how it is reached
//   CLOUDFLARE_INCLUDE_PROCESS_ENV, CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV
//                                      which variables reach the Worker
//   WRANGLER_BUILD_CONDITIONS, WRANGLER_BUILD_PLATFORM, WRANGLER_REGISTRY_PATH,
//   WRANGLER_CACHE_DIR                 how the Worker is built
//   WRANGLER_OUTPUT_FILE_PATH, WRANGLER_OUTPUT_FILE_DIRECTORY, WRANGLER_LOG_PATH,
//   WRANGLER_WRITE_LOGS                files it writes
//   HOME, XDG_CONFIG_HOME              its stored login and settings (never
//                                      refused: Wrangler always gets its own
//                                      empty folder for both, so the caller's
//                                      values can't reach it; GitHub's hosted
//                                      runners set XDG_CONFIG_HOME)
//   NODE_OPTIONS                       code loaded into it
// It also loads .env files from its working folder before it reads the
// config (.env, .env.<environment> and their .local forms), and with no
// --config it looks for a config, or a redirect in .wrangler/deploy/.
//
// So: Wrangler gets an environment made here from an allow-list (the deploy
// token, the account, PATH) plus settings this script chooses, with HOME in
// a new empty folder; a run refuses to start while any variable named above
// (or any other WRANGLER_, CLOUDFLARE_, CF_ or WORKERS_ variable not known
// to be harmless) is set; every call names the config, the environment
// (--env for staging, none for the live site, and CLOUDFLARE_ENV never
// reaches it) and an empty --env-file (Wrangler's own option, which replaces
// the .env files it would load); and before an upload a dry run with the
// same arguments reports, in Wrangler's own output file, the Worker name and
// environment it will use, which must be the ones the preflight approved.
// Wrangler's log file is turned off (WRANGLER_WRITE_LOGS=false), and its
// output is printed only after the secrets are taken out.
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { redact, secretValues } from "./secrets.mjs";

const here = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
export const CONFIG = here("wrangler.jsonc");
export const WRANGLER = here("node_modules/wrangler/bin/wrangler.js");

/** Variables passed on to Wrangler as they are. */
const PASSED = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "PATH"];
/** Variables of these families that may be set: they change nothing. */
const HARMLESS = new Set([
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  // The preflight's second token; Wrangler never gets it.
  "CLOUDFLARE_SETUP_TOKEN",
  "WRANGLER_SEND_METRICS",
  "WRANGLER_SEND_ERROR_REPORTS",
  "WRANGLER_HIDE_BANNER",
  "WRANGLER_LOG",
  "WRANGLER_LOG_SANITIZE",
]);
const FAMILY = /^(WRANGLER_|CLOUDFLARE_|CF_|WORKERS_)/;
// HOME and the XDG_ folders aren't here: wranglerEnv() replaces them.
const NAMED = [
  "OPEN_NEXT_DEPLOY",
  "NODE_OPTIONS",
  // A proxy would sit between the preflight (or the checks) and Cloudflare.
  "NODE_USE_ENV_PROXY",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "ALL_PROXY",
  "https_proxy",
  "http_proxy",
  "all_proxy",
];

/**
 * The variables that would change what Wrangler does, or what the preflight
 * reads (CLOUDFLARE_API_BASE_URL: the preflight must read the Cloudflare
 * Wrangler publishes to), if set in `env`.
 */
export function overrides(env = process.env) {
  return Object.keys(env)
    .filter((name) => env[name] !== undefined && env[name] !== "")
    .filter(
      (name) =>
        (FAMILY.test(name) && !HARMLESS.has(name)) || NAMED.includes(name),
    )
    .sort();
}

/** Throws, naming them, while any variable would change what Wrangler does. */
export function refuseOverrides(env = process.env) {
  const found = overrides(env);
  if (found.length)
    throw new Error(
      `Not deployed. These would change what Wrangler publishes, or where: ${found.join(", ")}. Unset them, then try again.`,
    );
}

/** The environment Wrangler gets: the allow-list, and these settings. */
export function wranglerEnv(env, home) {
  const out = {};
  for (const name of PASSED) if (env[name] !== undefined) out[name] = env[name];
  return {
    ...out,
    HOME: home,
    XDG_CONFIG_HOME: home,
    CI: "true",
    WRANGLER_WRITE_LOGS: "false",
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_SEND_ERROR_REPORTS: "false",
  };
}

/** The site settings Wrangler is checked against, from a read config. */
const siteOf = (settings, site) => {
  const routes = settings.routes ?? [];
  if (
    routes.length !== 1 ||
    routes[0].custom_domain !== true ||
    typeof routes[0].pattern !== "string" ||
    typeof settings.name !== "string" ||
    typeof settings.assets?.directory !== "string"
  )
    throw new Error(
      `wrangler.jsonc: ${site === "live" ? "the top level" : `env.${site}`} needs a name, one custom-domain route and an assets directory.`,
    );
  const host = routes[0].pattern;
  return {
    site,
    worker: settings.name,
    host,
    zone: host.split(".").slice(-2).join("."),
    assets: settings.assets.directory,
  };
};

/** Keys that send Wrangler to another account or API. */
const REFUSED = ["account_id", "compliance_region"];
/** The refused keys `value` names anywhere. */
const refusedKeys = (value) =>
  value !== null && typeof value === "object"
    ? Object.entries(value).flatMap(([key, inner]) => [
        ...(REFUSED.includes(key) ? [key] : []),
        ...refusedKeys(inner),
      ])
    : [];

/**
 * Reads wrangler.jsonc once: { config, sites }. `config` is its content
 * with the paths made absolute, which writeConfig() gives Wrangler, so the
 * dry run and the upload read exactly what the preflight checked. `sites`:
 * each site's Worker, address, zone and build folder. Only the shape this
 * script knows is accepted (the top level and env.staging). A config naming
 * an account or a compliance region is refused: the account is
 * CLOUDFLARE_ACCOUNT_ID, the one the preflight reads, and the API
 * Cloudflare's own.
 */
export function loadConfig(file = CONFIG) {
  const config = JSON.parse(
    readFileSync(file, "utf8")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,(\s*[}\]])/g, "$1"),
  );
  const refused = [...new Set(refusedKeys(config))];
  if (refused.length)
    throw new Error(
      `wrangler.jsonc names ${refused.join(" and ")}. The account comes from CLOUDFLARE_ACCOUNT_ID only, and the API is Cloudflare's own.`,
    );
  // Exactly the shape this script knows: the live site at the top level,
  // staging in env.staging, and no other environment. (An env.live, say,
  // would stand for the live site here while Wrangler, given no --env,
  // reads the top level.)
  const envs = Object.keys(config.env ?? {});
  if (envs.length !== 1 || envs[0] !== "staging")
    throw new Error(
      `wrangler.jsonc must have exactly one environment, "staging", and has: ${envs.join(", ") || "none"}.`,
    );
  const dir = path.dirname(file);
  delete config.$schema;
  config.main = path.resolve(dir, config.main);
  for (const settings of [config, ...envs.map((name) => config.env[name])])
    if (settings.assets?.directory)
      settings.assets.directory = path.resolve(dir, settings.assets.directory);
  const sites = {
    live: siteOf(config, "live"),
    staging: siteOf(config.env.staging, "staging"),
  };
  // Each site must be exactly the one named here, whatever the config says:
  // the checks compare Wrangler's target with these, never only with the
  // config that gave it.
  for (const [site, { worker, host }] of Object.entries(TARGETS))
    if (sites[site].worker !== worker || sites[site].host !== host)
      throw new Error(
        `wrangler.jsonc gives ${site === "live" ? "the live site" : "staging"} the Worker "${sites[site].worker}" at ${sites[site].host}; it must be "${worker}" at ${host}.`,
      );
  if (path.resolve(sites.live.assets) === path.resolve(sites.staging.assets))
    throw new Error("wrangler.jsonc gives both sites the same build folder.");
  return { config, sites };
}

/**
 * The two sites, fixed here and not read from wrangler.jsonc: the live
 * site's Worker and address, and staging's. They differ in both.
 */
export const TARGETS = Object.freeze({
  live: Object.freeze({ worker: "writer", host: "writer.fdn.md" }),
  staging: Object.freeze({
    worker: "writer-staging",
    host: "staging.writer.fdn.md",
  }),
});

/** The waitlist's database for each site (cloudflare/waitlist.js). */
export const WAITLIST_DATABASES = Object.freeze({
  live: "faden-waitlist",
  staging: "faden-waitlist-staging",
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Binds the waitlist's database to `site` in a read `config`, when
 * WAITLIST_DATABASE_ID is set: each GitHub environment holds its own
 * site's id, so the repository names none, and a deploy before the database
 * exists still goes ahead, with /api/waitlist answering 503. With the id,
 * Wrangler binds the database as it is and asks Cloudflare nothing about it
 * (given only a name, it would look for the database, and create one if it
 * found none). Returns whether it bound one. The id is never printed.
 */
export function waitlistBinding(config, site, env = process.env) {
  const id = env.WAITLIST_DATABASE_ID;
  if (!id) return false;
  if (!UUID.test(id))
    throw new Error(
      "WAITLIST_DATABASE_ID isn't a database id (a UUID, as `wrangler d1 info` gives it). Not deployed.",
    );
  const settings = site === "live" ? config : config.env[site];
  settings.d1_databases = [
    ...(settings.d1_databases ?? []),
    {
      binding: "WAITLIST",
      database_name: WAITLIST_DATABASES[site],
      database_id: id,
    },
  ];
  return true;
}

/** The accounts' database for each site (cloudflare/account/). */
export const ACCOUNTS_DATABASES = Object.freeze({
  live: "faden-accounts",
  staging: "faden-accounts-staging",
});

/**
 * Binds the accounts' database to `site` in a read `config`, when
 * ACCOUNTS_DATABASE_ID is set, as waitlistBinding does with the waitlist's.
 * Without it /api/account answers 503. Returns whether it bound one. The id
 * is never printed.
 */
export function accountsBinding(config, site, env = process.env) {
  const id = env.ACCOUNTS_DATABASE_ID;
  if (!id) return false;
  if (!UUID.test(id))
    throw new Error(
      "ACCOUNTS_DATABASE_ID isn't a database id (a UUID, as `wrangler d1 info` gives it). Not deployed.",
    );
  if (id.toLowerCase() === env.WAITLIST_DATABASE_ID?.toLowerCase())
    throw new Error(
      "ACCOUNTS_DATABASE_ID is the waitlist's database. Accounts have one of their own. Not deployed.",
    );
  const settings = site === "live" ? config : config.env[site];
  settings.d1_databases = [
    ...(settings.d1_databases ?? []),
    {
      binding: "ACCOUNTS",
      database_name: ACCOUNTS_DATABASES[site],
      database_id: id,
    },
  ];
  return true;
}

/**
 * Binds the bucket with dictation's files (cloudflare/speech.js) to `site` in
 * a read `config`, when SPEECH_BUCKET names it: a deploy before the bucket
 * exists still goes ahead, with /speech/* answering 503. Both sites may use
 * the same bucket: the Worker only reads it. The deploy token needs no
 * permission for R2. Returns whether it bound one.
 */
export function speechBinding(config, site, env = process.env) {
  const bucket = env.SPEECH_BUCKET;
  if (!bucket) return false;
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket))
    throw new Error("SPEECH_BUCKET isn't a bucket's name. Not deployed.");
  const settings = site === "live" ? config : config.env[site];
  settings.r2_buckets = [
    ...(settings.r2_buckets ?? []),
    { binding: "SPEECH", bucket_name: bucket },
  ];
  return true;
}

/** The bucket with the locked files of each site (cloudflare/sync/). */
export const SYNC_BUCKETS = Object.freeze({
  live: "faden-sync",
  staging: "faden-sync-staging",
});

/**
 * Binds the bucket with the locked files to `site` in a read `config`, when
 * SYNC_BUCKET names it. Without it /api/sync answers 503. The name has to be
 * this site's own: the variable only says that the bucket is there. It is in
 * the EU's jurisdiction, and Cloudflare finds it only if the binding says so.
 * Returns whether it bound one.
 */
export function syncBinding(config, site, env = process.env) {
  const bucket = env.SYNC_BUCKET;
  if (!bucket) return false;
  if (bucket !== SYNC_BUCKETS[site])
    throw new Error(
      `SYNC_BUCKET has to be "${SYNC_BUCKETS[site]}" for this site. Not deployed.`,
    );
  const settings = site === "live" ? config : config.env[site];
  settings.r2_buckets = [
    ...(settings.r2_buckets ?? []),
    { binding: "FILES", bucket_name: bucket, jurisdiction: "eu" },
  ];
  return true;
}

/** Writes `config` to a new folder outside the checkout: { file, remove }. */
export function writeConfig(config) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-wrangler-config-"));
  const file = path.join(dir, "wrangler.json");
  writeFileSync(file, JSON.stringify(config, null, 2));
  return { file, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Wrangler's arguments for `site`: the command, the environment, the config. */
export const wranglerArgs = (site, args, config = CONFIG) => [
  ...args,
  ...(site === "live" ? [] : ["--env", site]),
  "--config",
  config,
  "--env-file",
  os.devNull,
];

/**
 * Runs Wrangler for `site`. Resolves to { code, events }: its exit code and
 * what it wrote to its output file (one object per line). Its output is
 * printed, with the secrets taken out, once it has ended.
 */
export function runWrangler(
  site,
  args,
  {
    env = process.env,
    out = (text) => process.stdout.write(text),
    config = CONFIG,
    cwd = path.dirname(config),
    bin = WRANGLER,
  } = {},
) {
  const secrets = secretValues(env);
  const home = mkdtempSync(path.join(os.tmpdir(), "faden-wrangler-"));
  const outputFile = path.join(home, "output.jsonl");
  return new Promise((resolve) => {
    let text = "";
    const done = (code) => {
      if (text) out(redact(text, secrets));
      let events = [];
      try {
        if (existsSync(outputFile))
          events = readFileSync(outputFile, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line));
      } catch {}
      rmSync(home, { recursive: true, force: true });
      resolve({ code, events });
    };
    const child = spawn(
      process.execPath,
      [bin, ...wranglerArgs(site, args, config)],
      {
        cwd,
        env: {
          ...wranglerEnv(env, home),
          WRANGLER_OUTPUT_FILE_PATH: outputFile,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => (text += chunk));
    }
    child.on("error", (e) => {
      text += `${e.message}\n`;
      done(1);
    });
    child.on("close", (code) => done(code ?? 1));
  });
}

/** The deploy event Wrangler wrote, or null. */
export const deployEvent = (events) =>
  events.findLast((event) => event.type === "deploy") ?? null;

/**
 * Whether a deploy event names `worker` in `site`'s environment, with no
 * name override. (The event's environment is only the one given with
 * --env; the name, and the build checkTarget reads, are what show an
 * environment chosen any other way.)
 */
export function eventMatches(event, site, worker) {
  return (
    !!event &&
    event.worker_name === worker &&
    (event.wrangler_environment ?? null) === (site === "live" ? null : site) &&
    event.worker_name_overridden === false
  );
}

/** The Worker an event names, for a message (only a name, never more). */
const named = (event) =>
  /^[a-z0-9-]{1,63}$/.test(event?.worker_name ?? "")
    ? `"${event.worker_name}"`
    : "(not said)";

/** After a dry run: throws unless it would publish to `worker`. */
export function checkEvent(event, site, worker) {
  if (!eventMatches(event, site, worker))
    throw new Error(
      `Wrangler's dry run names the Worker ${named(event)}, not "${worker}", which the preflight checked. Nothing was uploaded.`,
    );
}

/** After an upload: throws unless Wrangler confirms it went to `worker`. */
export function confirmUpload(event, site, worker) {
  if (!eventMatches(event, site, worker))
    throw new Error(
      `Wrangler's report of the upload names the Worker ${named(event)}, not "${worker}". The result couldn't be confirmed: a publish may have happened. Look at both Workers' deployments in the Cloudflare dashboard before anything else.`,
    );
}

/**
 * Before an upload: a dry run with the same arguments, environment and
 * config must name `worker`, and read its files from `assets`.
 */
export async function checkTarget(site, worker, assets, options = {}) {
  const lines = [];
  const { code, events } = await runWrangler(site, ["deploy", "--dry-run"], {
    ...options,
    out: (text) => lines.push(text),
  });
  if (code)
    throw new Error(
      `Wrangler's dry run stopped (exit code ${code}):\n${lines.join("")}`,
    );
  checkEvent(deployEvent(events), site, worker);
  const read = /assets directory (.+)$/m.exec(lines.join(""))?.[1]?.trim();
  if (!read || path.resolve(read) !== path.resolve(assets))
    throw new Error(
      `Wrangler's dry run reads its files from another folder than ${assets}. Nothing was uploaded.`,
    );
}
