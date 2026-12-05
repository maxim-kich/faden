// What Wrangler would publish, and where, by Wrangler's own dry run (no
// account, nothing uploaded), on a copy of the config with its own small
// builds. Each danger is shown first without the protection, then with it.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkTarget,
  deployEvent,
  runWrangler,
  WRANGLER,
} from "../scripts/wrangler.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

/** A folder with the committed config, pointed at two tiny builds. */
function project(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-wrangler-target-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = JSON.parse(
    readFileSync(path.join(root, "wrangler.jsonc"), "utf8")
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/,(\s*[}\]])/g, "$1"),
  );
  delete config.$schema;
  config.main = path.join(root, config.main);
  for (const [name, settings] of [
    ["dist", config],
    ["dist-staging", config.env.staging],
  ]) {
    mkdirSync(path.join(dir, name));
    writeFileSync(path.join(dir, name, "index.html"), `<p>${name}</p>`);
    settings.assets.directory = name;
  }
  const file = path.join(dir, "wrangler.json");
  writeFileSync(file, JSON.stringify(config));
  return { dir, config: file };
}

/** A dry run started without this script's protections, for comparison. */
function unprotected(dir, args, env) {
  const home = path.join(dir, "home");
  const outputFile = path.join(home, "out.jsonl");
  mkdirSync(home, { recursive: true });
  rmSync(outputFile, { force: true });
  spawnSync(process.execPath, [WRANGLER, "deploy", "--dry-run", ...args], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      CI: "true",
      WRANGLER_WRITE_LOGS: "false",
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_OUTPUT_FILE_PATH: outputFile,
      ...env,
    },
    encoding: "utf8",
  });
  return deployEvent(
    readFileSync(outputFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
  );
}

test("the dry run names each site's Worker and build", async (t) => {
  const { dir, config } = project(t);
  const quiet = { config, cwd: dir, env: { PATH: process.env.PATH } };
  await checkTarget("live", "writer", path.join(dir, "dist"), quiet);
  await checkTarget(
    "staging",
    "writer-staging",
    path.join(dir, "dist-staging"),
    quiet,
  );
  // The wrong Worker or build is caught before anything is uploaded.
  await assert.rejects(
    checkTarget("live", "writer-staging", path.join(dir, "dist"), quiet),
    /dry run names the Worker "writer", not "writer-staging".*Nothing was uploaded/,
  );
  await assert.rejects(
    checkTarget("staging", "writer-staging", path.join(dir, "dist"), quiet),
    /reads its files from another folder than .*dist\. Nothing was uploaded/,
  );
});

test("a .env file can't move a live deploy to staging", async (t) => {
  const { dir, config } = project(t);
  writeFileSync(
    path.join(dir, ".env"),
    "CLOUDFLARE_ENV=staging\nWRANGLER_CI_OVERRIDE_NAME=elsewhere\n",
  );
  // Without the empty --env-file, Wrangler reads .env and goes elsewhere.
  const moved = unprotected(dir, ["--config", config]);
  assert.equal(moved.worker_name, "elsewhere");
  assert.equal(moved.worker_name_overridden, true);
  // As this script runs it, .env is never read.
  await checkTarget("live", "writer", path.join(dir, "dist"), {
    config,
    cwd: dir,
    env: { PATH: process.env.PATH },
  });
});

test("variables in the environment can't move a deploy", async (t) => {
  const { dir, config } = project(t);
  const hostile = {
    PATH: process.env.PATH,
    CLOUDFLARE_ENV: "staging",
    WRANGLER_CI_OVERRIDE_NAME: "elsewhere",
  };
  // Passed on as they are, each moves it.
  const env = unprotected(dir, ["--config", config], {
    CLOUDFLARE_ENV: "staging",
  });
  assert.equal(env.worker_name, "writer-staging");
  // (Wrangler's event names only an environment given with --env.)
  assert.equal(env.wrangler_environment, undefined);
  const name = unprotected(dir, ["--config", config], hostile);
  assert.equal(name.worker_name, "elsewhere");
  // Through runWrangler, Wrangler never sees them (the deploy also refuses
  // to start while they are set: tests/deploy-staging.test.js).
  const { code, events } = await runWrangler("live", ["deploy", "--dry-run"], {
    config,
    cwd: dir,
    env: hostile,
    out: () => {},
  });
  assert.equal(code, 0);
  const event = deployEvent(events);
  assert.equal(event.worker_name, "writer");
  assert.equal(event.wrangler_environment ?? null, null);
  assert.equal(event.worker_name_overridden, false);
});

test("Wrangler writes no log file and nothing to the real home folder", async (t) => {
  const { dir, config } = project(t);
  const home = path.join(dir, "real-home");
  mkdirSync(home);
  await runWrangler("live", ["deploy", "--dry-run"], {
    config,
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: home },
    out: () => {},
  });
  assert.deepEqual(
    spawnSync("find", [home, "-type", "f"], { encoding: "utf8" }).stdout,
    "",
  );
});
