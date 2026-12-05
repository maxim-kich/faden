// Checks a deployed web app from outside, the way a browser sees it:
//   npm run deploy:verify                      (https://writer.fdn.md)
//   npm run deploy:verify -- http://127.0.0.1:8787   (npm run preview:cloudflare)
// It needs no account. Each line says what was checked.
//
// When everything checked of the real site is as expected, and it runs this
// checkout's commit, on main, that version gets its git tag, web-<version>,
// pushed to origin. Nothing else is changed, and a check of another address
// tags nothing.
import http from "node:http";
import https from "node:https";
import { hideCredentials, pageInfo, tagLive } from "./web-version.mjs";

const SITE = "https://writer.fdn.md";
const base = new URL(process.argv[2] || SITE);
let failed = 0;
function check(ok, what, detail) {
  if (!ok) failed++;
  console.log(
    `${ok ? "ok  " : "FAIL"} ${what}${!ok && detail !== undefined ? ` (${detail})` : ""}`,
  );
}
/** One request, no redirects. Not fetch(), which sets Sec-Fetch-Mode itself.
 *  A request that fails is an answer with status 0, so its checks fail. */
function get(path, headers = {}, from = base) {
  const url = new URL(path, from);
  return new Promise((resolve) => {
    const none = (e) =>
      resolve({ status: 0, headers: {}, body: "", error: e.message });
    const request = (url.protocol === "https:" ? https : http).get(
      url,
      { headers, timeout: 15000 },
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

if (base.protocol === "https:") {
  const plain = new URL(base);
  plain.protocol = "http:";
  for (const path of ["/", "/index.html", "/some/where?safe"]) {
    const { status, headers, error } = await get(path, visit, plain);
    check(
      [301, 308].includes(status) &&
        headers.location === new URL(path, base).href,
      `http:// sends ${path} to https://`,
      error ?? `${status} ${headers.location ?? ""}`,
    );
  }
}

const page = await get("/", visit);
for (const path of ["/", "/index.html", "/some/where"]) {
  const answer = path === "/" ? page : await get(path, visit);
  const h = answer.headers;
  check(
    answer.status === 200 && answer.body === page.body && page.body !== "",
    `the app opens at ${path}`,
    answer.error ?? answer.status,
  );
  check(
    cache(answer) === "no-cache, no-transform",
    "  checked on each load, and Cloudflare may not change it (no-transform)",
    cache(answer),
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
].map((m) => m[0]);
check(!added.length, "nothing is added to the page", added.join(", "));

const sw = await get("/sw.js");
check(
  sw.status === 200 && /javascript/.test(type(sw)),
  "sw.js is served as JavaScript",
  sw.error ?? `${sw.status} ${type(sw)}`,
);
check(cache(sw) === "no-cache", "sw.js is never cached for long", cache(sw));
const version = sw.body.match(/const VERSION = "([^"]+)"/)?.[1];
check(
  !!version && page.body.includes(`name="build" content="${version}"`),
  "the page and sw.js are from the same build (just after a deploy, wait a minute and try again)",
);

const manifest = await get("/manifest.webmanifest");
check(
  /application\/manifest\+json/.test(type(manifest)),
  "the manifest has its own type",
  manifest.error ?? type(manifest),
);
check(
  cache(manifest) === "no-cache",
  "the manifest is checked on each load",
  cache(manifest),
);
let identity = null;
try {
  identity = JSON.parse(manifest.body);
} catch {}
check(
  identity?.id === "/" &&
    identity?.start_url === "/" &&
    identity?.scope === "/",
  'the installed app\'s id, start_url and scope are "/"',
  identity ? undefined : "not JSON",
);

const chunk = page.body.match(/\/assets\/[^"]+\.js/)?.[0];
const asset = chunk && (await get(chunk));
check(
  asset?.status === 200 &&
    /javascript/.test(type(asset)) &&
    cache(asset) === "public, max-age=31536000, immutable",
  "built files are cached for a year",
  chunk ?? "no script in the page",
);
const missing = await get("/assets/missing-00000000.js");
check(
  missing.status === 404,
  "a missing file is a 404, not the page",
  missing.error ?? missing.status,
);
for (const path of ["/api", "/api/status"]) {
  const api = await get(path, visit);
  check(
    api.status === 404 && /json/.test(type(api)) && cache(api) === "no-store",
    `${path} answers "not available", uncached, not the app`,
    api.error ?? `${api.status} ${type(api)} ${cache(api)}`,
  );
}

const live = pageInfo(page.body).version;
console.log(`\nThe site runs version ${live ?? "(not named)"}.`);
console.log(
  failed
    ? `\n${failed} check(s) failed.`
    : "\nEverything checked is as expected.",
);
process.exitCode = failed ? 1 : 0;

/** Tags the version that is live, when this checkout is its commit. */
function tag() {
  if (base.origin !== SITE)
    return "Not tagged: only a check of the real site tags its version.";
  if (failed) return "Not tagged: a check failed.";
  try {
    return tagLive(page.body);
  } catch (e) {
    process.exitCode = 1;
    return `FAIL could not tag: ${hideCredentials(e.message)}`;
  }
}
console.log(tag());
