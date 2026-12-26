// Checks a deployed web app from outside, the way a browser sees it:
//   npm run deploy:verify                                  (https://writer.fdn.md)
//   npm run deploy:verify -- https://staging.writer.fdn.md
//   npm run deploy:verify -- http://127.0.0.1:8787         (npm run preview:cloudflare)
// Options (after "--"):
//   --commit <sha>      the site must run that commit
//   --version <x.y.z>   and that version
//   --build <stamp>     and that build (the stamp a deploy's summary names)
//   --wait              while a deploy is still spreading, try again, for
//                       at most WAIT.limit (scripts/release.mjs)
// It needs no account. Each line says what was checked; a failed line names
// the check and, where it helps, the header, never more of what the server
// sent. Every address gets the same checks: among them, every header
// public/_headers gives the page, sw.js, the manifest and a built file must
// arrive as written there. Staging must also send its two own headers
// (scripts/staging.mjs), and every other address neither.
//
// It changes nothing and tags nothing: the deploy makes the tag, before it
// publishes to the live site (scripts/deploy-order.mjs).
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { committedHeaders, headersFor, parseRules } from "./headers.mjs";
import { refuseNpmFlags, waitForCheck } from "./release.mjs";
import { redact } from "./secrets.mjs";
import { STAGING_HEADERS, stagingHeaders } from "./staging.mjs";
import { compareVersions, pageInfo } from "./web-version.mjs";
import { loadConfig } from "./wrangler.mjs";

/** A site's address, from wrangler.jsonc, read when it is asked for. */
export const siteAddress = (site, sites = loadConfig().sites) =>
  `https://${sites[site].host}`;

/** One request, no redirects. Not fetch(), which sets Sec-Fetch-Mode itself.
 *  A request that fails is an answer with status 0, so its checks fail. */
function get(path, headers, from, signal) {
  const url = new URL(path, from);
  return new Promise((resolve) => {
    const none = () => resolve({ status: 0, headers: {}, body: "" });
    if (signal?.aborted) return none();
    const request = (url.protocol === "https:" ? https : http).get(
      url,
      { headers, timeout: 15000, signal },
      (response) => {
        const parts = [];
        response.on("data", (part) => parts.push(part));
        response.on("error", none);
        response.on("end", () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(parts).toString("utf8"),
          }),
        );
      },
    );
    request.on("timeout", () => request.destroy(new Error("timed out")));
    request.on("error", none);
  });
}
const visit = { "Sec-Fetch-Mode": "navigate", Accept: "text/html" };
const type = (answer) => answer.headers["content-type"] || "";
const cache = (answer) => answer.headers["cache-control"];
/** A status for a message: the number, or that no answer came. */
const status = (answer) => (answer?.status ? `${answer.status}` : "no answer");

/** The license beside dictation's files: the smallest of them. */
export const SPEECH_LICENSE = "/speech/1/LICENSE.txt";

/** The build stamp, exactly as the build writes it (pwa/vite-plugin.ts). */
export const STAMP = /^[0-9a-f]{16}$/;
const pageStamp = (body) =>
  /<meta name="build" content="([^"]*)"/.exec(body)?.[1] ?? null;
const swStamp = (body) => /const VERSION = "([^"]*)"/.exec(body)?.[1] ?? null;

/**
 * Checks the app at `address`.
 * - `commit`, `version`, `build`: what it must run (the build's stamp).
 * - `signal`: aborts the requests still running (scripts/release.mjs's
 *   limit).
 * - `newAddress`: the deploy has just attached this address for the first
 *   time, so no answer at all is waited for too.
 * - `staging`: whether it is staging (by default, when the address is
 *   staging's).
 * - `headers`: the _headers text the site was built with (by default the
 *   committed one); null when it isn't known, and its checks are left out.
 * Returns:
 * - `failed`: how many checks failed;
 * - `waiting`: every check ran, and the only failures are ones a deploy
 *   still spreading explains: the site serves a whole, older build (status
 *   200, a stamp as the build writes it, a version no newer than
 *   expected), or a mix of such a build and the expected one, across the
 *   page's addresses, sw.js and the page's script (a 404 when the build
 *   that answers for it is the other one). A later check may pass;
 * - `sameBuild`: the page and sw.js are from one build;
 * - `version` and `commit`: what the page names; `page`: its text.
 */
export async function verify(
  address,
  {
    commit: expected,
    version: expectedVersion,
    build: expectedBuild,
    staging = new URL(address).origin === siteAddress("staging"),
    headers = committedHeaders(),
    log = (line) => console.log(redact(line)),
    signal,
    newAddress = false,
  } = {},
) {
  const base = new URL(address);
  const fetchFrom = (path, asked = {}, from = base) =>
    get(path, asked, from, signal);
  const rules =
    headers === null
      ? null
      : parseRules(staging ? stagingHeaders(headers) : headers);
  let failed = 0;
  let spreading = 0;
  function check(ok, what, detail, { spread = false } = {}) {
    if (!ok) {
      failed++;
      if (spread) spreading++;
    }
    log(
      `${ok ? "ok  " : "FAIL"} ${what}${!ok && detail !== undefined ? ` (${detail})` : ""}`,
    );
  }
  /** Every header _headers gives `file` is in `answer`, as written. */
  function asWritten(answer, file, indent = "  ") {
    if (!rules) return;
    const wrong = Object.entries(headersFor(rules, file))
      .filter(([name, value]) => answer.headers[name] !== value)
      .map(([name]) => name);
    check(
      !wrong.length,
      `${indent}every header public/_headers gives ${file} is sent as written`,
      `missing or different: ${wrong.join(", ")}`,
    );
  }
  /** The result. `waiting` only when every failure is a spreading one,
   *  decided after every check has run. */
  const result = (page, named, sameBuild) => {
    log(
      `\nThe site runs version ${/^\d+\.\d+\.\d+$/.test(named.version ?? "") ? named.version : "(not named)"}.`,
    );
    log(
      failed
        ? `\n${failed} check(s) failed.`
        : "\nEverything checked is as expected.",
    );
    return {
      failed,
      waiting: failed > 0 && failed === spreading,
      sameBuild,
      ...named,
      page: page.body,
    };
  };

  /**
   * A file's own checks: it answers 200 (nothing else about it counts
   * otherwise), sends every header _headers gives it as written, and, on
   * any site but staging, neither of staging's headers. `spread`: a deploy
   * still spreading explains it not answering 200. Returns whether it did.
   */
  function served(answer, file, label, { headersFrom = file, spread } = {}) {
    const ok = answer?.status === 200;
    check(ok, `${label} answers 200`, status(answer), { spread });
    if (!ok) return false;
    asWritten(answer, headersFrom);
    if (!staging) {
      const leaked = Object.keys(STAGING_HEADERS).filter(
        (name) => answer.headers[name.toLowerCase()] !== undefined,
      );
      check(
        !leaked.length,
        `  no staging header on ${file}`,
        leaked.join(", "),
      );
    }
    return true;
  }

  /**
   * The build a page's answer names. `whole`: as the build writes one.
   * With an expected commit, a whole build can be `current`, the expected
   * one, or `older`: what a deploy still spreading serves. Whether to wait
   * for it is decided at the end, when every check has run.
   */
  function buildOf({ status, body }) {
    const named = pageInfo(body);
    const stamp = pageStamp(body);
    const whole =
      status === 200 &&
      STAMP.test(stamp ?? "") &&
      /^\d+\.\d+\.\d+$/.test(named.version ?? "") &&
      /^[0-9a-f]{40}$/.test(named.commit ?? "");
    const current =
      whole &&
      named.commit === expected &&
      (!expectedBuild || stamp === expectedBuild) &&
      (!expectedVersion || named.version === expectedVersion);
    const older =
      !!expected &&
      whole &&
      named.commit !== expected &&
      (!expectedBuild || stamp !== expectedBuild) &&
      (!expectedVersion ||
        compareVersions(named.version, expectedVersion) <= 0);
    return { named, stamp, whole, current, older };
  }

  const page = await fetchFrom("/", visit);
  // An address this deploy has just attached may not answer yet: its DNS
  // record and certificate are new. Only then is no answer worth waiting
  // for; nothing else is judged until it answers.
  if (newAddress && page.status === 0) {
    check(
      false,
      "the site answers",
      "no answer yet: a new address can take a few minutes to reach",
      { spread: true },
    );
    return result(page, pageInfo(""), false);
  }
  const first = buildOf(page);
  const { named, stamp, whole, older } = first;
  const goodStamp = STAMP.test(stamp ?? "");
  check(
    goodStamp,
    "the page names its build as the build writes it (16 hexadecimal digits)",
  );
  if (expected)
    check(
      named.commit === expected,
      `the site runs commit ${expected}`,
      older
        ? `it serves the older commit ${named.commit}`
        : `it names ${/^[0-9a-f]{40}$/.test(named.commit ?? "") ? named.commit : "no commit"}`,
      { spread: older },
    );
  if (expectedVersion)
    check(
      named.version === expectedVersion,
      `the site runs version ${expectedVersion}`,
      undefined,
      { spread: older },
    );
  if (expectedBuild)
    check(
      stamp === expectedBuild,
      `the page is build ${expectedBuild}`,
      undefined,
      {
        spread: older,
      },
    );

  if (base.protocol === "https:") {
    const plain = new URL(base);
    plain.protocol = "http:";
    for (const path of ["/", "/index.html", "/some/where?safe"]) {
      const answer = await fetchFrom(path, visit, plain);
      check(
        [301, 308].includes(answer.status) &&
          answer.headers.location === new URL(path, base).href,
        `http:// sends ${path} to https://${base.host}${path}`,
        status(answer),
      );
    }
  }

  // Whether two answers came from the expected build and an older one.
  let mixed = false;
  for (const path of ["/", "/index.html", "/some/where"]) {
    const answer = path === "/" ? page : await fetchFrom(path, visit);
    // Every page address serves /index.html (cloudflare/worker.js), with
    // the headers _headers gives that file.
    if (
      !served(answer, path, `the app at ${path}`, {
        headersFrom: "/index.html",
      })
    )
      continue;
    const h = answer.headers;
    const build = buildOf(answer);
    const otherBuild =
      (first.current && build.older) || (first.older && build.current);
    mixed ||= otherBuild;
    check(
      answer.body === page.body && page.body !== "",
      "  it is the app's page",
      otherBuild ? "two builds" : undefined,
      { spread: otherBuild },
    );
    check(
      cache(answer) === "no-cache, no-transform",
      "  checked on each load, and Cloudflare may not change it (no-transform)",
    );
    check(
      /default-src 'self'/.test(h["content-security-policy"] || ""),
      "  Content-Security-Policy is set",
    );
    check(
      /max-age=[1-9]/.test(h["strict-transport-security"] || ""),
      "  Strict-Transport-Security is set",
    );
    check(
      h["x-content-type-options"] === "nosniff",
      "  X-Content-Type-Options: nosniff",
    );
    check(
      h["referrer-policy"] === "no-referrer",
      "  Referrer-Policy: no-referrer",
    );
    check(!h["set-cookie"], "  no cookie is set");
  }
  // Anything Cloudflare might add to the page (analytics, challenges) would
  // name another address or its own /cdn-cgi/ path.
  const added = [
    ...page.body.matchAll(
      /(?:src|href)=["']?(?:(?:https?:)?\/\/|\/cdn-cgi\/)[^"'\s>]+/g,
    ),
  ].length;
  check(
    !added,
    "nothing is added to the page",
    `${added} reference(s) to other addresses or /cdn-cgi/`,
  );

  const sw = await fetchFrom("/sw.js");
  const swStampServed = swStamp(sw.body);
  let sameBuild = false;
  if (served(sw, "/sw.js", "sw.js")) {
    check(/javascript/.test(type(sw)), "  sw.js is served as JavaScript");
    check(cache(sw) === "no-cache", "  sw.js is never cached for long");
    const swGood = STAMP.test(swStampServed ?? "");
    check(
      swGood,
      "  sw.js names its build as the build writes it (16 hexadecimal digits)",
    );
    sameBuild = goodStamp && swStampServed === stamp;
    // Two whole builds, one of them (if known) the expected one.
    const twoBuilds =
      whole &&
      swGood &&
      swStampServed !== stamp &&
      (!expectedBuild || [stamp, swStampServed].includes(expectedBuild));
    check(
      sameBuild,
      "  the page and sw.js are from the same build",
      twoBuilds ? "two builds" : undefined,
      { spread: twoBuilds },
    );
    mixed ||= twoBuilds;
  }

  const manifest = await fetchFrom("/manifest.webmanifest");
  if (served(manifest, "/manifest.webmanifest", "the manifest")) {
    check(
      /application\/manifest\+json/.test(type(manifest)),
      "  the manifest has its own type",
    );
    check(
      cache(manifest) === "no-cache",
      "  the manifest is checked on each load",
    );
    let identity = null;
    try {
      identity = JSON.parse(manifest.body);
    } catch {}
    check(
      identity?.id === "/" &&
        identity?.start_url === "/" &&
        identity?.scope === "/",
      '  the installed app\'s id, start_url and scope are "/"',
    );
  }

  const chunk = page.body.match(/\/assets\/[\w.-]+\.js/)?.[0];
  check(!!chunk, "the page loads a built script");
  if (chunk) {
    const asset = await fetchFrom(chunk);
    // Each build has only its own scripts, so while two are served the
    // page's script can be missing.
    const spread = asset.status === 404 && (older || mixed);
    if (served(asset, chunk, "a built script", { spread }))
      check(
        /javascript/.test(type(asset)) &&
          cache(asset) === "public, max-age=31536000, immutable",
        "  built files are cached for a year",
      );
  }
  const missing = await fetchFrom("/assets/missing-00000000.js");
  check(
    missing.status === 404,
    "a missing file is a 404, not the page",
    status(missing),
  );
  for (const path of ["/api", "/api/status"]) {
    const api = await fetchFrom(path, visit);
    check(
      api.status === 404 && /json/.test(type(api)) && cache(api) === "no-store",
      `${path} answers "not available", uncached, not the app`,
      status(api),
    );
  }
  // Dictation's files (cloudflare/speech.js), by a small one of them. A site
  // may have none, and an older build doesn't know the address.
  if (rules) {
    const license = await fetchFrom(SPEECH_LICENSE);
    const h = license.headers;
    const none = license.status === 503;
    check(
      none || license.status === 200,
      none
        ? "dictation's files aren't set up here (503)"
        : "dictation's files answer 200",
      status(license),
      { spread: license.status === 404 && (older || mixed) },
    );
    if (none || license.status === 200)
      check(
        h["access-control-allow-origin"] === "*" &&
          cache(license) ===
            (none
              ? "no-store"
              : "public, max-age=31536000, immutable, no-transform"),
        none
          ? "  the desktop app may read that, uncached"
          : "  the desktop app may read them, and they are kept for a year",
      );
  }
  return result(page, named, sameBuild);
}

/** The options of the command; npm must not have taken any of them. */
export const VERIFY_OPTIONS = ["--commit", "--version", "--build", "--wait"];

/** The address and options from the command line; anything else is refused. */
export function verifyArgs(args) {
  let address = siteAddress("live");
  let commit;
  let version;
  let build;
  let wait = false;
  let named = false;
  const value = (i, pattern, what) => {
    if (!pattern.test(args[i] ?? ""))
      throw new Error(`${args[i - 1]} takes ${what}.`);
    return args[i];
  };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--commit" && commit === undefined)
      commit = value(++i, /^[0-9a-f]{40}$/, "a full commit SHA");
    else if (args[i] === "--version" && version === undefined)
      version = value(++i, /^\d+\.\d+\.\d+$/, "a version, such as 0.1.9");
    else if (args[i] === "--build" && build === undefined)
      build = value(++i, /^[0-9a-f]{16}$/, "the 16-character build stamp");
    else if (args[i] === "--wait" && !wait) wait = true;
    else if (!args[i].startsWith("-") && !named) {
      address = new URL(args[i]).href;
      named = true;
    } else
      throw new Error(
        `Unknown or repeated option ${JSON.stringify(redact(args[i]))}.`,
      );
  }
  return { address, commit, version, build, wait };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    refuseNpmFlags(process.env, VERIFY_OPTIONS);
    const { address, commit, version, build, wait } = verifyArgs(
      process.argv.slice(2),
    );
    const run = (signal) => verify(address, { commit, version, build, signal });
    const result = wait ? await waitForCheck(run) : await run();
    process.exitCode = result.failed ? 1 : 0;
  } catch (e) {
    console.error(redact(e.message));
    process.exitCode = 1;
  }
}
