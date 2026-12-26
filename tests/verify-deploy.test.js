// The check of a deployed site, against a stand-in site on this machine
// that sends the headers public/_headers gives (tests/browser/cloudflare.spec.ts
// runs the same check against Cloudflare's local preview). Nothing here
// reaches Cloudflare.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http from "node:http";
import { fileURLToPath } from "node:url";
import {
  committedHeaders,
  headersFor,
  parseRules,
} from "../scripts/headers.mjs";
import { stagingHeaders } from "../scripts/staging.mjs";
import { WAIT, waitForCheck } from "../scripts/release.mjs";

const SITE = "https://writer.fdn.md";
const STAGING = "https://staging.writer.fdn.md";
import { siteAddress, verify, verifyArgs } from "../scripts/verify-deploy.mjs";

const COMMIT = "c".repeat(40);
const OTHER = "d".repeat(40);
const BUILD = "0123456789abcdef";
const OLD = "fedcba9876543210";

const page = ({ build, version, commit, extra, script = "index-abc123.js" }) =>
  `<!doctype html><html><head><meta name="build" content="${build}" />` +
  `<meta name="version" content="${version}" /><meta name="commit" content="${commit}" />` +
  `<script type="module" src="/assets/${script}"></script>${extra}</head></html>`;

/**
 * A site that answers as the live site should (or as staging, with
 * `staging`). The other options change it: `drop` leaves headers out
 * everywhere, `dropOn` at one address; `headers` adds or replaces some;
 * `pageOn` serves another page at one address.
 */
async function standIn(t, site = {}) {
  const {
    build = BUILD,
    swBody = `const VERSION = "${site.swBuild ?? build}";`,
    sw = true,
    pageStatus = 200,
    version = "0.1.9",
    commit = COMMIT,
    extra = "",
    staging = false,
    headers = {},
    drop = [],
    dropOn = {},
    statusOn = {},
    headersOn = {},
    pageOn = {},
    speech = 503,
    speechHeaders = {},
  } = site;
  const text = committedHeaders();
  const rules = parseRules(staging ? stagingHeaders(text) : text);
  const server = http.createServer((req, res) => {
    const asked = new URL(req.url, "http://localhost").pathname;
    const send = (status, type, body, file = asked) => {
      status = statusOn[asked] ?? status;
      const given = {
        ...headersFor(rules, file),
        ...headers,
        ...headersOn[asked],
      };
      for (const name of [...drop, ...(dropOn[asked] ?? [])])
        delete given[name];
      res.writeHead(status, { ...given, "Content-Type": type });
      res.end(body);
    };
    const plain = { "Cache-Control": "no-store" };
    if (asked === "/api" || asked.startsWith("/api/"))
      return res
        .writeHead(404, { ...plain, "Content-Type": "application/json" })
        .end("{}");
    if (asked.startsWith("/speech/"))
      return res
        .writeHead(speech, {
          "Access-Control-Allow-Origin": "*",
          "Cache-Control":
            speech === 200
              ? "public, max-age=31536000, immutable, no-transform"
              : "no-store",
          ...speechHeaders,
        })
        .end();
    if (asked === "/sw.js")
      return sw
        ? send(200, "text/javascript", swBody)
        : res.writeHead(404, plain).end("Not found");
    if (asked === "/manifest.webmanifest")
      return send(
        200,
        "application/manifest+json",
        JSON.stringify({ id: "/", start_url: "/", scope: "/" }),
      );
    if (asked === "/assets/index-abc123.js")
      return send(200, "text/javascript", "");
    if (asked.startsWith("/assets/"))
      return res
        .writeHead(404, { ...plain, "Content-Type": "text/plain" })
        .end("Not found");
    // Every page address serves /index.html, as cloudflare/worker.js does.
    send(
      pageStatus,
      "text/html",
      page({ build, version, commit, extra, ...pageOn[asked] }),
      "/index.html",
    );
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}/`;
}

/** verify() with its lines kept. */
async function run(address, options = {}) {
  const lines = [];
  const result = await verify(address, {
    log: (line) => lines.push(line),
    ...options,
  });
  return {
    ...result,
    lines,
    fails: lines.filter((l) => l.startsWith("FAIL")),
  };
}
const expect = { commit: COMMIT, version: "0.1.9", build: BUILD };

test("a site as it should be passes, and its version and commit are read", async (t) => {
  const result = await run(await standIn(t), expect);
  assert.deepEqual(result.fails, []);
  assert.equal(result.failed, 0);
  assert.equal(result.waiting, false);
  assert.equal(result.version, "0.1.9");
  assert.equal(result.commit, COMMIT);
  for (const line of [
    `runs commit ${COMMIT}`,
    "runs version 0.1.9",
    `the page is build ${BUILD}`,
  ])
    assert.ok(
      result.lines.some((l) => l.includes(line)),
      line,
    );
  // The headers of three page addresses, sw.js, the manifest and a built
  // file are checked as written.
  assert.equal(
    result.lines.filter((l) => l.includes("is sent as written")).length,
    6,
  );
});

test("a site still serving a whole, older build is waited for, once every check has run", async (t) => {
  const old = { build: OLD, commit: OTHER, version: "0.1.8" };
  const result = await run(await standIn(t, old), expect);
  // The commit, the version and the build: what an older build explains.
  assert.equal(result.failed, 3);
  assert.equal(result.waiting, true);
  assert.match(result.fails[0], /it serves the older commit d{40}/);
  // Every other check ran.
  assert.ok(result.lines.some((l) => l.includes("no cookie")));
  assert.ok(result.lines.some((l) => l.includes("sw.js names its build")));
  // The same version on another commit: still the old build.
  const same = await run(
    await standIn(t, { build: OLD, commit: OTHER }),
    expect,
  );
  assert.equal(same.waiting, true);
  // Anything else wrong as well: a real failure, at once.
  const cookie = await run(
    await standIn(t, { ...old, headers: { "Set-Cookie": "a=b" } }),
    expect,
  );
  assert.equal(cookie.waiting, false);
});

test("reviewer's case: an old-looking page doesn't excuse what is wrong with sw.js", async (t) => {
  const old = { build: OLD, commit: OTHER, version: "0.1.8" };
  for (const more of [
    { dropOn: { "/sw.js": ["content-security-policy"] } },
    { swBody: 'const VERSION = "junk";' },
  ]) {
    const result = await run(await standIn(t, { ...old, ...more }), expect);
    assert.equal(result.waiting, false, JSON.stringify(more));
    assert.ok(result.failed > 3);
  }
});

test("reviewer's case: a stamp that isn't 16 hexadecimal digits fails, on the page and in sw.js, even when it matches", async (t) => {
  // As the workflow runs it: --commit and --version, no build.
  const options = { commit: COMMIT, version: "0.1.9" };
  const junk = await run(await standIn(t, { build: "junk" }), options);
  assert.equal(junk.waiting, false);
  assert.match(
    junk.fails.join("\n"),
    /the page names its build as the build writes it/,
  );
  assert.match(
    junk.fails.join("\n"),
    /sw\.js names its build as the build writes it/,
  );
  const swOnly = await run(
    await standIn(t, { swBody: 'const VERSION = "junk";' }),
    options,
  );
  assert.equal(swOnly.waiting, false);
  assert.match(
    swOnly.fails.join("\n"),
    /sw\.js names its build as the build writes it/,
  );
});

test("reviewer's case: a file that doesn't answer 200 fails, whatever its headers and body", async (t) => {
  for (const file of [
    "/manifest.webmanifest",
    "/sw.js",
    "/assets/index-abc123.js",
  ]) {
    const result = await run(
      await standIn(t, { statusOn: { [file]: 500 } }),
      expect,
    );
    assert.equal(result.waiting, false, file);
    assert.ok(
      result.fails.some((l) => / answers 200 \(500\)/.test(l)),
      file,
    );
  }
});

test("reviewer's case: staging's headers on any file of another site fail", async (t) => {
  for (const file of [
    "/manifest.webmanifest",
    "/sw.js",
    "/assets/index-abc123.js",
  ]) {
    const result = await run(
      await standIn(t, {
        headersOn: { [file]: { "X-Faden-Site": "staging" } },
      }),
    );
    assert.deepEqual(result.fails, [
      `FAIL   no staging header on ${file} (X-Faden-Site)`,
    ]);
  }
});

test("reviewer's case: at the wait's limit the requests still running are aborted", async (t) => {
  const closed = [];
  const server = http.createServer((req) => {
    // Never answers.
    req.on("close", () => closed.push(req.url));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = `http://127.0.0.1:${server.address().port}/`;
  const started = Date.now();
  const result = await waitForCheck(
    (signal) => verify(address, { signal, log: () => {} }),
    { limit: 300, log: () => {} },
  );
  assert.deepEqual([result.ok, result.late], [false, true]);
  assert.ok(Date.now() - started < 2000);
  await new Promise((done) => setTimeout(done, 100));
  assert.deepEqual(closed, ["/"]);
});

test("an address the deploy has just attached is waited for while it doesn't answer at all, and only then", async (t) => {
  // A port nothing listens on: no answer, as before DNS and the
  // certificate are ready.
  const closed = http.createServer();
  await new Promise((done) => closed.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${closed.address().port}/`;
  await new Promise((done) => closed.close(done));
  const fresh = await run(address, { ...expect, newAddress: true });
  assert.equal(fresh.waiting, true);
  assert.equal(fresh.failed, 1);
  assert.match(
    fresh.fails[0],
    /the site answers \(no answer yet: a new address can take a few minutes to reach\)/,
  );
  // Not new: no answer is a failure, at once.
  const known = await run(address, expect);
  assert.equal(known.waiting, false);
  assert.ok(known.failed > 1);
  // New, but answering: the usual rules, so an error page isn't waited for.
  const answering = await run(
    await standIn(t, { build: OLD, commit: OTHER, pageStatus: 500 }),
    { ...expect, newAddress: true },
  );
  assert.equal(answering.waiting, false);
  // And a new address that answers rightly passes.
  const good = await run(await standIn(t), { ...expect, newAddress: true });
  assert.equal(good.failed, 0);
});

test("anything short of a whole, older build that isn't the expected one fails at once", async (t) => {
  for (const [what, site] of [
    [
      "an error page with old-looking details",
      { build: OLD, commit: OTHER, pageStatus: 500 },
    ],
    ["a newer version", { build: OLD, commit: OTHER, version: "0.1.10" }],
    ["no commit", { build: OLD, commit: "" }],
    ["a malformed commit", { build: OLD, commit: "abc" }],
    ["a malformed version", { build: OLD, commit: OTHER, version: "next" }],
    ["no build stamp", { build: "", commit: OTHER }],
    ["a stamp the build doesn't write", { build: "b1", commit: OTHER }],
    ["an upper-case stamp", { build: OLD.toUpperCase(), commit: OTHER }],
    ["the expected build under another commit", { commit: OTHER }],
  ]) {
    const result = await run(await standIn(t, site), expect);
    assert.ok(result.failed >= 1, what);
    assert.equal(result.waiting, false, what);
  }
});

test("the expected version and build are checked, not only the commit", async (t) => {
  const version = await run(await standIn(t, { version: "0.1.8" }), expect);
  assert.equal(version.waiting, false);
  assert.match(version.fails.join("\n"), /runs version 0\.1\.9/);
  const build = await run(await standIn(t, { build: OLD }), expect);
  assert.equal(build.waiting, false);
  assert.match(build.fails.join("\n"), new RegExp(`page is build ${BUILD}`));
});

test("a page and sw.js from two whole builds are waited for, but only when nothing else fails", async (t) => {
  const two = await run(await standIn(t, { swBuild: OLD }), expect);
  assert.equal(two.failed, 1);
  assert.equal(two.waiting, true);
  assert.match(two.fails[0], /two builds/);
  // With a cookie, or a header missing, as well: a real failure, at once.
  for (const more of [
    { headers: { "Set-Cookie": "a=b" } },
    { drop: ["cross-origin-opener-policy"] },
  ]) {
    const result = await run(
      await standIn(t, { swBuild: OLD, ...more }),
      expect,
    );
    assert.equal(result.waiting, false);
    assert.ok(result.failed > 1);
  }
  // Neither build the expected one: not a deploy spreading.
  const neither = await run(
    await standIn(t, { build: OLD, swBuild: "00000000ffffffff" }),
    { build: BUILD },
  );
  assert.equal(neither.waiting, false);
  // sw.js that isn't a whole build: missing, junk, or not as written.
  for (const site of [
    { sw: false },
    { swBody: 'const VERSION = "junk";' },
    { swBody: `const VERSION = "${OLD.toUpperCase()}";` },
    { swBody: "" },
  ]) {
    const result = await run(await standIn(t, site), expect);
    assert.equal(result.waiting, false, JSON.stringify(site));
    assert.ok(result.failed >= 1);
  }
});

// Issue #139: each request may be answered by either build. The older page's
// script is gone from the new build.
const OLDER = {
  build: OLD,
  commit: OTHER,
  version: "0.1.8",
  script: "index-old456.js",
};

test("a mix of the expected build and an older whole one is waited for", async (t) => {
  // As in the deploy that stopped: "/" is the older page, its script is
  // gone, and everything else is the new build.
  const seen = await run(await standIn(t, { pageOn: { "/": OLDER } }), expect);
  assert.deepEqual(
    seen.fails.map((l) => l.replace(/^FAIL +/, "")),
    [
      `the site runs commit ${COMMIT} (it serves the older commit ${OTHER})`,
      "the site runs version 0.1.9",
      `the page is build ${BUILD}`,
      "it is the app's page (two builds)",
      "it is the app's page (two builds)",
      "the page and sw.js are from the same build (two builds)",
      "a built script answers 200 (404)",
    ],
  );
  assert.equal(seen.waiting, true);
  // The other way round: "/" is new, the other addresses and sw.js older.
  const others = { "/index.html": OLDER, "/some/where": OLDER };
  for (const [failed, site] of [
    [2, { pageOn: others }],
    [3, { pageOn: others, swBuild: OLD }],
    // The older build answered for the new page's script.
    [3, { pageOn: others, statusOn: { "/assets/index-abc123.js": 404 } }],
  ]) {
    const result = await run(await standIn(t, site), expect);
    assert.equal(result.failed, failed);
    assert.equal(result.waiting, true);
  }
});

test("a mix is not waited for when it explains only some of the failures", async (t) => {
  const script = "/assets/index-abc123.js";
  const other = (page) => ({ pageOn: { "/index.html": page } });
  for (const [what, site] of [
    ["a cookie as well", { ...other(OLDER), headers: { "Set-Cookie": "a=b" } }],
    [
      "a header missing as well",
      { ...other(OLDER), dropOn: { "/index.html": ["permissions-policy"] } },
    ],
    [
      "the script fails, not missing",
      { ...other(OLDER), statusOn: { [script]: 500 } },
    ],
    ["an address fails", { ...other(OLDER), statusOn: { "/some/where": 404 } }],
    ["a newer build", other({ ...OLDER, version: "0.1.10" })],
    ["a page that isn't a whole build", other({ ...OLDER, build: "junk" })],
    ["the expected build, changed on the way", other({ extra: "<b></b>" })],
    [
      "no mix: the new page's script is missing",
      { statusOn: { [script]: 404 } },
    ],
  ]) {
    const result = await run(await standIn(t, site), expect);
    assert.ok(result.failed >= 1, what);
    assert.equal(result.waiting, false, what);
  }
  // Nothing says which build is expected.
  const unknown = await run(await standIn(t, other(OLDER)));
  assert.equal(unknown.waiting, false);
});

test("a site that stays mixed fails at the wait's limit; one that settles passes", async (t) => {
  const mixed = await standIn(t, { pageOn: { "/": OLDER } });
  const settled = await standIn(t);
  // The real limit, on a made-up clock.
  const wait = async (address) => {
    let clock = 0;
    let checks = 0;
    const result = await waitForCheck(
      (signal) =>
        verify(address(++checks), { ...expect, signal, log: () => {} }),
      {
        now: () => clock,
        sleep: async (ms) => void (clock += ms),
        log: () => {},
      },
    );
    return { ok: result.ok, checks, clock };
  };
  const never = await wait(() => mixed);
  assert.equal(never.ok, false);
  assert.equal(never.checks, WAIT.limit / WAIT.every);
  assert.ok(never.clock < WAIT.limit);
  const later = await wait((n) => (n < 3 ? mixed : settled));
  assert.deepEqual([later.ok, later.checks], [true, 3]);
});

test("anything else that fails is not waited for", async (t) => {
  const added = await run(
    await standIn(t, {
      extra: '<script src="/cdn-cgi/challenge-platform/x.js"></script>',
    }),
  );
  assert.equal(added.waiting, false);
  assert.match(
    added.fails.join("\n"),
    /nothing is added to the page \(1 reference/,
  );
  const cookie = await run(
    await standIn(t, { headers: { "Set-Cookie": "a=b" } }),
  );
  assert.equal(cookie.waiting, false);
  assert.ok(cookie.failed > 0);
});

test("every header public/_headers gives must be sent as written, on pages, sw.js, the manifest and built files", async (t) => {
  for (const name of ["cross-origin-opener-policy", "permissions-policy"]) {
    const result = await run(await standIn(t, { drop: [name] }));
    assert.equal(result.waiting, false);
    assert.equal(result.failed, 6, name);
    assert.match(result.fails[0], new RegExp(`missing or different: ${name}`));
  }
  // Missing on one address only.
  for (const file of ["/sw.js", "/manifest.webmanifest"]) {
    const result = await run(
      await standIn(t, { dropOn: { [file]: ["content-security-policy"] } }),
    );
    assert.deepEqual(result.fails, [
      `FAIL   every header public/_headers gives ${file} is sent as written (missing or different: content-security-policy)`,
    ]);
  }
  // A value that differs.
  const weaker = await run(
    await standIn(t, {
      headers: { "Content-Security-Policy": "default-src 'self'" },
    }),
  );
  assert.ok(
    weaker.fails.some((l) =>
      /missing or different: content-security-policy/.test(l),
    ),
  );
});

test("with headers: null (the check after going back) headers from another _headers don't fail; the rest is still checked", async (t) => {
  // The version gone back to was built with its own _headers.
  const older = await standIn(t, {
    headers: { "Content-Security-Policy": "default-src 'self'; img-src *" },
  });
  assert.ok((await run(older, expect)).failed > 0);
  const back = await run(older, { ...expect, headers: null });
  assert.deepEqual(back.fails, []);
  assert.ok(!back.lines.some((l) => /public\/_headers/.test(l)));
  // What the page itself must be still counts.
  const broken = await run(
    await standIn(t, { headers: { "X-Content-Type-Options": "sniff" } }),
    { ...expect, headers: null },
  );
  assert.ok(broken.fails.some((l) => /nosniff/.test(l)));
});

test("staging must send all of the live site's headers and its own two, and every other site neither", async (t) => {
  const plain = await standIn(t);
  const marked = await standIn(t, { staging: true });
  assert.deepEqual((await run(marked, { staging: true })).fails, []);
  assert.deepEqual((await run(plain)).fails, []);
  // Staging without its headers: each page address, sw.js, the manifest
  // and the built file.
  const unmarked = await run(plain, { staging: true });
  assert.equal(unmarked.failed, 6);
  assert.equal(unmarked.waiting, false);
  assert.match(
    unmarked.fails[0],
    /missing or different: x-robots-tag, x-faden-site/,
  );
  // sw.js on staging without the Content-Security-Policy and both markers.
  const sw = await run(
    await standIn(t, {
      staging: true,
      dropOn: {
        "/sw.js": ["content-security-policy", "x-robots-tag", "x-faden-site"],
      },
    }),
    { staging: true },
  );
  assert.deepEqual(sw.fails, [
    "FAIL   every header public/_headers gives /sw.js is sent as written (missing or different: content-security-policy, x-robots-tag, x-faden-site)",
  ]);
  // Staging without one of the live site's headers fails too.
  const partial = await run(
    await standIn(t, { staging: true, drop: ["strict-transport-security"] }),
    { staging: true },
  );
  assert.ok(partial.failed >= 6);
  // The live site with staging's headers: one line for each file.
  const leaked = await run(marked);
  assert.equal(leaked.failed, 6);
  assert.match(
    leaked.fails[0],
    /no staging header on \/ \(X-Robots-Tag, X-Faden-Site\)/,
  );
});

test("a failed line names the check and the header, never the value the server sent", async (t) => {
  const value = "server-said-SOMETHING-PRIVATE";
  const result = await run(
    await standIn(t, {
      headers: {
        "Cache-Control": value,
        "Content-Type": value,
        "Content-Security-Policy": value,
        "X-Robots-Tag": value,
      },
      extra: `<script src="https://example.com/${value}.js"></script>`,
      commit: value,
    }),
    expect,
  );
  assert.ok(result.failed > 5);
  assert.ok(
    result.lines.every((line) => !line.includes("SOMETHING-PRIVATE")),
    result.lines.join("\n"),
  );
});

test("staging is told by its address, from wrangler.jsonc", () => {
  assert.equal(siteAddress("live"), SITE);
  assert.equal(siteAddress("staging"), STAGING);
});

test("the command line takes an address, a full commit, a version and --wait, each once", () => {
  assert.deepEqual(verifyArgs([]), {
    address: SITE,
    commit: undefined,
    version: undefined,
    build: undefined,
    wait: false,
  });
  assert.equal(verifyArgs(["--build", BUILD]).build, BUILD);
  assert.deepEqual(
    verifyArgs([STAGING, "--commit", COMMIT, "--version", "0.1.9", "--wait"]),
    {
      address: `${STAGING}/`,
      commit: COMMIT,
      version: "0.1.9",
      build: undefined,
      wait: true,
    },
  );
  for (const args of [
    ["--commit", "abc"],
    ["--version", "1.2"],
    ["--build", "junk"],
    ["--version"],
    ["--tag"],
    ["--wait", "--wait"],
    [SITE, STAGING],
    ["--commit", COMMIT, "--commit", COMMIT],
  ])
    assert.throws(() => verifyArgs(args), undefined, args.join(" "));
  assert.throws(() => verifyArgs(["not an address"]));
});

const script = fileURLToPath(
  new URL("../scripts/verify-deploy.mjs", import.meta.url),
);
const root = fileURLToPath(new URL("..", import.meta.url));
const run$ = (file, args, env = {}) =>
  new Promise((done) =>
    execFile(
      file,
      args,
      { cwd: root, env: { PATH: process.env.PATH, ...env } },
      (error, stdout, stderr) =>
        done({ code: error?.code ?? 0, output: stdout + stderr }),
    ),
  );
const command = (args, env) => run$(process.execPath, [script, ...args], env);
const TOKEN = "made-up-deploy-token-123";

test("the command checks an address and tags nothing", async (t) => {
  const good = await command([await standIn(t)]);
  assert.equal(good.code, 0, good.output);
  assert.match(good.output, /Everything checked is as expected/);
  assert.ok(!/Tagged|Not tagged|web-0/.test(good.output), good.output);
  const bad = await command([
    await standIn(t, { headers: { "Set-Cookie": "a=b" } }),
  ]);
  assert.equal(bad.code, 1);
  const refused = await command(["--commit", "abc"]);
  assert.equal(refused.code, 1);
  assert.match(refused.output, /full commit SHA/);
});

test("a secret split across lines in an option is taken out before the message is written", async () => {
  const split = `--x${TOKEN.slice(0, 8)}\n${TOKEN.slice(8)}`;
  const { code, output } = await command([split], {
    CLOUDFLARE_API_TOKEN: TOKEN,
  });
  assert.equal(code, 1);
  assert.match(output, /Unknown or repeated option "--x\[hidden\]"/);
  for (const part of [TOKEN.slice(0, 8), TOKEN.slice(8)])
    assert.ok(!output.includes(part), output);
});

test("npm taking an option for itself stops the command, which says to add --", async () => {
  // As npm runs it: "npm run deploy:verify --wait" sets npm_config_wait.
  const { code, output } = await run$(
    "npm",
    ["run", "deploy:verify", "--wait"],
    {
      HOME: process.env.HOME,
    },
  );
  assert.equal(code, 1, output);
  assert.match(output, /npm took --wait as its own setting/);
  assert.match(output, /Put "--" before the script's options/);
});

test("dictation's files may be missing from a site, but not be served wrongly", async (t) => {
  for (const speech of [503, 200]) {
    const good = await run(await standIn(t, { speech }), expect);
    assert.deepEqual(good.fails, []);
  }
  // A bucket that is empty, or a server that fails, isn't waited for.
  for (const speech of [404, 500]) {
    const bad = await run(await standIn(t, { speech }), expect);
    assert.equal(bad.failed, 1);
    assert.equal(bad.waiting, false);
    assert.match(bad.fails[0], /dictation's files answer 200/);
  }
  const closed = await run(
    await standIn(t, {
      speech: 200,
      speechHeaders: { "Access-Control-Allow-Origin": "https://other" },
    }),
    expect,
  );
  assert.match(closed.fails.join(), /the desktop app may read them/);
  // The older build a deploy is replacing doesn't know the address.
  const older = await run(
    await standIn(t, { speech: 404, build: OLD, commit: OTHER }),
    expect,
  );
  assert.equal(older.waiting, true);
  // Nothing is asked of a build whose headers aren't known (going back).
  const back = await run(await standIn(t, { speech: 404 }), {
    ...expect,
    headers: null,
  });
  assert.deepEqual(back.fails, []);
});
