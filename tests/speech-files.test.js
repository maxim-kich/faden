// Dictation's files on Cloudflare: how the Worker serves them
// (cloudflare/speech.js), how a deploy binds their bucket, and the script
// that checks and uploads them. Stand-ins for the bucket and for Wrangler.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import worker from "../cloudflare/worker.js";
import {
  BESIDE,
  checkFolder,
  checkSite,
  speechFiles,
  upload,
} from "../scripts/speech-files.mjs";
import { loadConfig, speechBinding } from "../scripts/wrangler.mjs";

/** A bucket that holds these texts. */
const bucket = (held) => {
  const head = async (key) =>
    key in held ? { httpEtag: `"${key}"`, size: held[key].length } : null;
  return {
    head,
    get: async (key) => {
      const file = await head(key);
      return file && { ...file, body: new Response(held[key]).body };
    },
  };
};
const SPEECH = bucket({ "1/en.gz": "packed", "1/LICENSE.txt": "GPL" });
const ask = (address, env = { SPEECH }, init) =>
  worker.fetch(new Request(`https://writer.fdn.md${address}`, init), env);
const header = (answer, name) => answer.headers.get(name);

test("a file is served as it is, for a year, to any page", async () => {
  const answer = await ask("/speech/1/en.gz");
  assert.equal(answer.status, 200);
  assert.equal(await answer.text(), "packed");
  assert.equal(
    header(answer, "Cache-Control"),
    "public, max-age=31536000, immutable, no-transform",
  );
  assert.equal(header(answer, "Access-Control-Allow-Origin"), "*");
  assert.equal(header(answer, "X-Content-Type-Options"), "nosniff");
  assert.equal(header(answer, "Content-Type"), "application/octet-stream");
  assert.equal(header(answer, "Content-Encoding"), null);
  assert.equal(header(answer, "ETag"), '"1/en.gz"');
  // The license opens in the browser, not as the app's page.
  const license = await ask("/speech/1/LICENSE.txt", undefined, {
    headers: { "Sec-Fetch-Mode": "navigate", Accept: "text/html" },
  });
  assert.equal(await license.text(), "GPL");
  assert.match(header(license, "Content-Type"), /^text\/plain/);
  const head = await ask("/speech/1/en.gz", undefined, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
});

test("anything else is refused, and never kept", async () => {
  for (const [address, status, env, init] of [
    ["/speech/1/de.gz", 404],
    ["/speech/", 404],
    ["/speech/1/", 404],
    ["/speech/1/x/en.gz", 404],
    ["/speech/1/%2e%2e%2fen.gz", 404],
    ["/speech/1/en.gz", 405, undefined, { method: "PUT", body: "x" }],
    // No bucket is bound yet.
    ["/speech/1/en.gz", 503, {}],
  ]) {
    const answer = await ask(address, env, init);
    assert.equal(answer.status, status, address);
    assert.equal(header(answer, "Cache-Control"), "no-store");
    // So that the desktop app can tell why.
    assert.equal(header(answer, "Access-Control-Allow-Origin"), "*");
  }
});

test("the deploy binds the bucket only when SPEECH_BUCKET is set, for its site", () => {
  const { config } = loadConfig();
  assert.equal(speechBinding(config, "live", {}), false);
  assert.equal(config.r2_buckets, undefined);
  const bound = [{ binding: "SPEECH", bucket_name: "faden-speech" }];
  const env = { SPEECH_BUCKET: "faden-speech" };
  assert.equal(speechBinding(config, "staging", env), true);
  assert.equal(config.r2_buckets, undefined);
  assert.deepEqual(config.env.staging.r2_buckets, bound);
  speechBinding(config, "live", env);
  assert.deepEqual(config.r2_buckets, bound);
  for (const odd of ["Faden", "a", "x/y", "-a-b"])
    assert.throws(
      () => speechBinding(config, "live", { SPEECH_BUCKET: odd }),
      /isn't a bucket's name/,
    );
  // The variable reaches both jobs of the workflow.
  const workflow = readFileSync(
    new URL("../.github/workflows/deploy-web.yml", import.meta.url),
    "utf8",
  );
  assert.equal(workflow.split("SPEECH_BUCKET: ${{ vars.").length, 3);
});

const file = (at, text) => ({
  at,
  text,
  size: text.length,
  sum: createHash("sha256").update(text).digest("hex"),
});
function folder(t, files) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-speech-files-"));
  t.after(() => rmSync(dir, { recursive: true }));
  mkdirSync(path.join(dir, "1"));
  for (const { at, text } of files) writeFileSync(path.join(dir, at), text);
  return dir;
}

/** Wrangler with a bucket that holds `held`; `fails` picks what it fails at. */
function fakeWrangler(held, fails = () => false) {
  const put = [];
  const run = (args) => {
    const [, , what, object, , local] = args;
    assert.ok(args.includes("--remote"));
    const at = object.replace(/^faden-speech\//, "");
    if (fails(what, at)) return { status: 1, text: "No connection" };
    if (what === "put") {
      put.push(at);
      held[at] = readFileSync(local, "utf8");
    } else {
      // As Wrangler does, also when there is nothing to write.
      writeFileSync(local, held[at] ?? "");
      if (!(at in held))
        return { status: 1, text: "ERROR The specified key does not exist." };
    }
    return { status: 0, text: "" };
  };
  return { put, run };
}

test("the upload adds what is missing, and never replaces a file", async (t) => {
  const files = [file("1/a.gz", "one"), file("1/b.gz", "two")];
  const dir = folder(t, files);
  const log = () => {};
  const held = { "1/a.gz": "one" };
  const some = fakeWrangler(held);
  await upload("faden-speech", dir, { files, log, run: some.run });
  assert.deepEqual(some.put, ["1/b.gz"]);
  assert.deepEqual(held, { "1/a.gz": "one", "1/b.gz": "two" });
  // Again: all there.
  await upload("faden-speech", dir, { files, log, run: some.run });
  assert.deepEqual(some.put, ["1/b.gz"]);

  // The last one differs: the first isn't uploaded either.
  const other = fakeWrangler({ "1/b.gz": "old" });
  await assert.rejects(
    upload("faden-speech", dir, { files, log, run: other.run }),
    /Nothing was uploaded: the bucket has another 1\/b\.gz/,
  );
  assert.deepEqual(other.put, []);
  // Whether it is there can't be told.
  const away = fakeWrangler(
    {},
    (what, at) => what === "get" && at === "1/b.gz",
  );
  await assert.rejects(
    upload("faden-speech", dir, { files, log, run: away.run }),
    /Nothing was uploaded: 1\/b\.gz couldn't be looked up/,
  );
  assert.deepEqual(away.put, []);
  const full = fakeWrangler({}, (what) => what === "put");
  await assert.rejects(
    upload("faden-speech", dir, { files, log, run: full.run }),
    /Stopped at 1\/a\.gz/,
  );
});

test("a wrong file in the folder stops the upload before the bucket is asked", async (t) => {
  const files = [file("1/a.gz", "one"), file("1/b.gz", "two")];
  const dir = folder(t, files);
  const lines = [];
  const log = (line) => lines.push(line);
  const run = () => assert.fail("Wrangler was run");
  writeFileSync(path.join(dir, "1/b.gz"), "twx");
  await assert.rejects(
    upload("faden-speech", dir, { files, log, run }),
    /Nothing was uploaded/,
  );
  await assert.rejects(upload(undefined, dir, { files, log, run }), /Name/);
  assert.ok(lines.includes("FAIL 1/b.gz (its contents are different)"));
  // Missing and cut short.
  const more = [...files, file("1/c.gz", "three")];
  writeFileSync(path.join(dir, "1/b.gz"), "tw");
  assert.equal(await checkFolder(dir, { files: more, log }), 2);
});

test("a site is checked for what it sends", async (t) => {
  const files = [file("1/a.gz", "one"), file("1/b.gz", "two")];
  const site = bucket({ "1/a.gz": "one", "1/b.gz": "old" });
  const server = http.createServer(async (request, response) => {
    const answer = await ask(request.url, { SPEECH: site });
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    response.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const lines = [];
  const address = `http://127.0.0.1:${server.address().port}`;
  const log = (line) => lines.push(line);
  files.push(file("1/c.gz", "three"));
  assert.equal(await checkSite(address, { files, log }), 2);
  assert.deepEqual(lines, [
    "ok   1/a.gz",
    "FAIL 1/b.gz (its contents are different)",
    "FAIL 1/c.gz (answers 404)",
  ]);
});

test("the license beside the files is the one in the repository", () => {
  const text = readFileSync(new URL("../speech/LICENSE", import.meta.url));
  const [license] = BESIDE;
  assert.equal(license.name, "LICENSE.txt");
  assert.equal(license.sum, createHash("sha256").update(text).digest("hex"));
  assert.ok(speechFiles().some(({ at }) => at === "1/tinyasr-source.tar.gz"));
});
