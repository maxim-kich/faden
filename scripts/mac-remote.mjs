// The Mac side of `npm run check` sharing its browser tests with a Mac (see
// scripts/mac-share.mjs, which starts this over ssh). It runs inside a run
// folder that holds a copy of the code being checked, under `nice -n 10`.
//
//   node scripts/mac-remote.mjs session <home>
//
// <home> is the Mac's folder for all of this (normally ~/margin-check).
// The session takes the Mac's lock (one check at a time), heals the set-up
// (dependencies by lock-file hash, browsers), then runs one chunk of tests
// at a time as the check asks. Messages are JSON lines both ways: in on
// stdin, out on stdout. When stdin closes or goes quiet for 30 s (the check
// ended, crashed or lost its connection), it stops every test process,
// deletes the run folder and frees the lock: nothing is left running.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import {
  attemptVar,
  endMarked,
  memory,
  pressed,
  readWithin,
  room,
  short,
  workersFor,
} from "./mac-share.mjs";

const [, , command, home] = process.argv;
if (command !== "session" || !home) {
  console.error("usage: node scripts/mac-remote.mjs session <home>");
  process.exit(2);
}
const run = process.cwd();
const lock = path.join(home, "lock");
const browsers = path.join(home, "browsers.noindex");
const deps = path.join(home, "deps.noindex");
const say = (message) => process.stdout.write(JSON.stringify(message) + "\n");
// The check is gone (its connection broke): clean up.
process.stdout.on("error", () => end(1));
const log = (text) => say({ type: "log", text });

// ── Lock: a folder with the holder's process id; a dead holder's is stale.
function takeLock() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, "pid"), String(process.pid));
      return true;
    } catch {
      const pid = Number(readOr(path.join(lock, "pid"), "0"));
      if (pid && alive(pid)) return false;
      // Stale, or being written this instant: a holder that is still
      // writing its pid is younger than 10 s.
      const age = Date.now() - (statOr(lock)?.mtimeMs ?? 0);
      if (!pid && age < 10_000) return false;
      fs.rmSync(lock, { recursive: true, force: true });
    }
  }
  return false;
}
const readOr = (file, fallback) => {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return fallback;
  }
};
const statOr = (file) => {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

let chunk = null; // the running test process: { id, child }
const steps = new Set(); // set-up commands that are running
let ending = false;
let holdsLock = false;
function end(code = 0) {
  if (ending) return;
  ending = true;
  for (const child of steps)
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {}
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    fs.rmSync(run, { recursive: true, force: true });
    if (holdsLock) fs.rmSync(lock, { recursive: true, force: true });
    exit(code);
  };
  // Stopping takes seconds at most; the lock is freed regardless.
  setTimeout(finish, 15_000);
  stopChunk().finally(finish);
}
/** Exits once the last messages are out: on macOS a pipe is written to
 *  asynchronously, so process.exit alone can drop them. */
function exit(code) {
  process.stdout.write("", () => process.exit(code));
  setTimeout(() => process.exit(code), 2000);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Stops what an attempt at a chunk started, and nothing else: asks its
 *  process group (Playwright and its workers) to stop, insists after 5 s,
 *  then ends every process carrying the attempt's mark, also those in
 *  groups of their own whose parent has gone (its Vite server, the
 *  browsers). Never blocks; resolves once done. */
function stopChunk(current = chunk) {
  if (!current) return Promise.resolve();
  current.stopping ??= (async () => {
    const group = (s) => {
      try {
        process.kill(-current.child.pid, s);
      } catch {}
    };
    group("SIGINT");
    for (let i = 0; i < 25 && alive(current.child.pid); i++) await sleep(200);
    group("SIGKILL");
    await endMarked(current.mark);
  })();
  return current.stopping;
}
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => end(1));
// A bug here must still clean up.
for (const event of ["uncaughtException", "unhandledRejection"])
  process.on(event, (error) => {
    console.error(error);
    end(1);
  });

if (!takeLock()) {
  say({ type: "busy", reason: "Mac busy with another check" });
  fs.rmSync(run, { recursive: true, force: true });
  exit(0);
  await new Promise(() => {}); // Nothing more to do here.
}
holdsLock = true;
// Keep the Mac awake while this session lives (not with the lid closed).
spawn("caffeinate", ["-i", "-w", String(process.pid)], {
  stdio: "ignore",
}).unref();

// Watchdog: the check pings every 5 s.
let heard = Date.now();
setInterval(() => {
  if (Date.now() - heard > 30_000) end(1);
}, 2000).unref();
const input = readline.createInterface({ input: process.stdin });
input.on("close", () => end(0));
input.on("line", () => (heard = Date.now()));

// Run folders left by a check that crashed long ago.
for (const name of readdirOr(path.join(home, "runs"))) {
  const folder = path.join(home, "runs", name);
  if (
    folder !== run &&
    Date.now() - (statOr(folder)?.mtimeMs ?? 0) > 6 * 3600_000
  )
    fs.rmSync(folder, { recursive: true, force: true });
}
function readdirOr(folder) {
  try {
    return fs.readdirSync(folder);
  } catch {
    return [];
  }
}

const env = {
  ...process.env,
  PLAYWRIGHT_BROWSERS_PATH: browsers,
  ELECTRON_SKIP_BINARY_DOWNLOAD: "1",
};
/** Runs a command to its end, passing its output on as log lines. */
function step(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, detached: true, ...options });
    steps.add(child);
    let output = "";
    const keep = (d) => (output += d);
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("close", (code) => {
      steps.delete(child);
      resolve({ ok: code === 0, output });
    });
    child.on("error", (error) => resolve({ ok: false, output: error.message }));
  });
}

// ── Set-up that heals itself. A disk clean-up may delete any of it.
fs.writeFileSync(
  path.join(home, "README.txt"),
  `This folder lets \`npm run check\` on another machine run some of Faden's
browser tests here, at low priority (nice -n 10). Every check rebuilds what
is missing, so it is safe to delete the whole folder at any time.

  PAUSE             create this file to keep checks off this Mac
  MAX_WORKERS       optional: a number, the most test workers to use
  browsers.noindex  Playwright's browsers
  deps.noindex      node_modules, one folder per package-lock.json
  runs              the code of the check that is running now
  lock              present while a check is using this Mac
`,
);
const healed = [];
const lockFile = fs.readFileSync(path.join(run, "package-lock.json"));
const hash = createHash("sha256")
  .update(lockFile)
  .update(process.version)
  .digest("hex")
  .slice(0, 16);
const installed = path.join(deps, hash);
const ready = path.join(installed, ".installed");
if (
  !fs.existsSync(ready) ||
  !fs.existsSync(path.join(installed, "node_modules", ".package-lock.json"))
) {
  log("Installing dependencies on the Mac (npm ci)");
  fs.rmSync(installed, { recursive: true, force: true });
  fs.mkdirSync(installed, { recursive: true });
  for (const file of ["package.json", "package-lock.json"])
    fs.copyFileSync(path.join(run, file), path.join(installed, file));
  const started = Date.now();
  const result = await step("npm", ["ci", "--no-audit", "--no-fund"], {
    cwd: installed,
  });
  if (!result.ok) {
    fs.rmSync(installed, { recursive: true, force: true });
    say({
      type: "failed",
      reason: "npm ci failed on the Mac",
      output: result.output.slice(-3000),
    });
    end(1);
  }
  fs.writeFileSync(ready, "");
  healed.push(`dependencies (${Math.round((Date.now() - started) / 1000)} s)`);
}
const now = new Date();
fs.utimesSync(ready, now, now);
// Keep the two most recently used dependency folders.
const others = readdirOr(deps)
  .map((name) => ({
    name,
    used: statOr(path.join(deps, name, ".installed"))?.mtimeMs ?? 0,
  }))
  .sort((a, b) => b.used - a.used)
  .slice(2);
for (const { name } of others)
  fs.rmSync(path.join(deps, name), { recursive: true, force: true });
// The code may bring a node_modules link of its own.
fs.rmSync(path.join(run, "node_modules"), { recursive: true, force: true });
fs.symlinkSync(
  path.join(installed, "node_modules"),
  path.join(run, "node_modules"),
);

{
  const started = Date.now();
  const result = await step(
    "npx",
    ["playwright", "install", "chromium", "firefox", "webkit"],
    { cwd: run },
  );
  if (!result.ok) {
    say({
      type: "failed",
      reason: "browser install failed on the Mac",
      output: result.output.slice(-3000),
    });
    end(1);
  }
  if (/download/i.test(result.output))
    healed.push(`browsers (${Math.round((Date.now() - started) / 1000)} s)`);
}

/** A free port for this session's Vite servers. */
const port = await new Promise((resolve) => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

// Every reading has a time limit and never blocks, so PAUSE, a stop, the
// connection closing and the watchdog are always heard.
const sysctl = (...names) => readWithin("sysctl", ["-n", ...names]);
/** Memory free right now, and to spare for test workers beyond the share
 *  kept for the owner (see memory() in scripts/mac-share.mjs); null when
 *  it can't be read in time. */
const memoryNow = async () =>
  memory(await sysctl("kern.memorystatus_level", "hw.memsize"));
/** Why memory is short now, by the system's own pressure level, or null.
 *  Unread in time counts as short. */
const pressureNow = async () =>
  pressed(await sysctl("kern.memorystatus_vm_pressure_level"));
/** What the Mac can take right now: free cores (the idle share of the CPU
 *  over one second) and memory. Whatever the owner runs counts as taken,
 *  so their own work always comes first. */
let measured = { at: 0 };
async function measure() {
  const top = await readWithin("top", ["-l", "2", "-n", "0", "-s", "1"], 5000);
  const idle = [...(top ?? "").matchAll(/([\d.]+)% idle/g)].pop();
  // Unread: no free cores.
  const free = idle ? (Number(idle[1]) / 100) * os.cpus().length : 0;
  const mem = await memoryNow();
  measured = {
    free: Number(free.toFixed(1)),
    // Can't read the memory: no room, and the check stops asking.
    unknown: !mem,
    spare: mem ? Number(mem.spare.toFixed(1)) : 0,
    memory: mem ? Number(mem.free.toFixed(1)) : 0,
    at: Date.now(),
  };
  return measured;
}
const paused = () => fs.existsSync(path.join(home, "PAUSE"));
const maxWorkers = () =>
  Number(readOr(path.join(home, "MAX_WORKERS"), "")) || 8;

say({ type: "ready", port, healed, free: (await measure()).free });

input.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  // Asked before each chunk, so the Mac takes more once it is free and
  // less once its owner is busy.
  if (message.type === "measure")
    measure().then(({ free, spare, memory, unknown }) =>
      say({ type: "free", free, spare, memory, unknown, paused: paused() }),
    );
  if (message.type === "run") runChunk(message);
  if (message.type === "kill" && chunk?.id === message.id) stopChunk();
});

let attempts = 0;
let starting = false;
async function runChunk(message) {
  if (chunk || starting)
    return say({
      type: "done",
      id: message.id,
      code: -1,
      error: "already running a chunk",
    });
  starting = true;
  try {
    await startChunk(message);
  } finally {
    starting = false;
  }
}
async function startChunk({ id, project, shard, files = [], retries }) {
  if (paused()) return say({ type: "declined", id, reason: "paused by owner" });
  // The check has just measured; measure again only if that was a while ago.
  const now = Date.now() - measured.at < 5000 ? measured : await measure();
  // Memory it can't read, or the system says is short: not this check.
  const why = now.unknown
    ? "can't read the Mac's free memory"
    : await pressureNow();
  if (why) return say({ type: "declined", id, memory: true, reason: why });
  if (room(now) < 2)
    return say({ type: "declined", id, busy: true, reason: short(now) });
  if (ending) return;
  const { free } = now;
  const workers = workersFor(project, now, maxWorkers());
  const out = path.join(run, "out");
  fs.mkdirSync(out, { recursive: true });
  // A report file of this attempt's own: the reporter appends. Its mark
  // is on every process it starts.
  const mark = `${process.pid}-${++attempts}-${Date.now()}`;
  const report = path.join(out, `${id}-${attempts}.jsonl`);
  const child = spawn(
    "npx",
    [
      "playwright",
      "test",
      "--config",
      "playwright.web.config.ts",
      `--project=${project}`,
      ...(shard ? [`--shard=${shard}`] : []),
      `--workers=${workers}`,
      `--retries=${retries}`,
      "--trace=retain-on-failure",
      "--forbid-only",
      `--output=${path.join(out, id)}`,
      "--reporter=list,./scripts/check-reporter.mjs",
      ...files,
    ],
    {
      cwd: run,
      detached: true,
      env: {
        ...env,
        FADEN_TEST_PORT: String(port),
        FADEN_CHECK_REPORT: report,
        FADEN_CHECK_MACHINE: "mac",
        [attemptVar]: mark,
      },
    },
  );
  const current = { id, child, mark };
  chunk = current;
  say({ type: "started", id, workers, free });
  // Output goes on in order. A failure while memory is short says nothing
  // about the code: the chunk stops, and the failure stays here.
  let lines = Promise.resolve();
  for (const stream of [child.stdout, child.stderr])
    readline.createInterface({ input: stream }).on("line", (text) => {
      lines = lines.then(async () => {
        if (/faden-check-failed:/.test(text)) await shortOf(current);
        if (!current.stopped) say({ type: "out", id, text });
      });
    });
  child.on("close", async (code) => {
    await lines;
    if (current.stopped) {
      await stopChunk(current);
      // Half a run: none of it counts.
      fs.rmSync(report, { force: true });
      chunk = null;
      say({ type: "declined", id, ...current.stopped });
    } else {
      chunk = null;
      say({ type: "done", id, code, report: readOr(report, "") });
    }
  });
}

/** Stops the chunk when the system says memory is short, or can't say. */
async function shortOf(current) {
  if (current.stopped) return;
  const why = await pressureNow();
  if (!why || current.stopped) return;
  current.stopped = { memory: true, reason: why };
  stopChunk(current);
}

// A PAUSE file created during a chunk stops it at once, and so does memory
// pressure. The check runs that chunk itself, and the Mac takes nothing
// more in that check.
let checking = false;
setInterval(async () => {
  const current = chunk;
  if (!current || current.stopped || checking) return;
  if (paused()) {
    current.stopped = { reason: "paused by owner" };
    stopChunk(current);
    return;
  }
  checking = true;
  await shortOf(current).finally(() => (checking = false));
}, 1000).unref();
