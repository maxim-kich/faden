// `npm run check` shares its browser tests with a Mac, when one is set up
// (see "Sharing browser tests with a Mac" in the README). This file is the
// checking machine's side; scripts/mac-remote.mjs runs on the Mac.
//
// The browser tests are split into chunks (a browser, or half of one).
// Each machine works through its own list: WebKit, then Chromium, on the
// Mac; Firefox on this machine. A machine that runs out takes the other's
// chunks that haven't started, from the back of its list. This machine
// also runs a Mac chunk itself when the Mac takes twice as long as it
// should, or the connection drops: the first result counts. If anything
// about the Mac goes wrong, this machine runs the rest. Once five tests
// have failed for good, on either machine, both stop (see `failures`).
import { execFile, spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fromEnv, macConfigFile } from "./old-names.mjs";
import { pattern } from "./spec-files.mjs";

/** The Mac to share with, from the environment or ~/.config/faden/mac.json;
 *  null when there is none, which keeps the check as it always was. */
export function macConfig() {
  if (/^(0|off|no|false)$/i.test(fromEnv("MAC") ?? ""))
    return { off: "turned off (FADEN_MAC=off)" };
  const file = fromEnv("MAC_CONFIG") ?? macConfigFile();
  let saved = {};
  try {
    saved = JSON.parse(readFileSync(file, "utf8"));
  } catch {}
  const config = {
    host: fromEnv("MAC_HOST") ?? saved.host,
    user: fromEnv("MAC_USER") ?? saved.user,
    key: fromEnv("MAC_KEY") ?? saved.key,
    // The Mac's folder, its lock, PAUSE and MAX_WORKERS are shared with
    // checkouts of every age: named before the rename to Faden and kept on
    // purpose. Never rename it; tests/kept-names.test.js pins it.
    dir: fromEnv("MAC_DIR") ?? saved.dir ?? "~/margin-check",
  };
  return config.host ? config : null;
}

const home = (file) => file.replace(/^~(?=\/|$)/, os.homedir());
/** A folder on the Mac, for its shell: "~/x" stays relative to its home. */
const remote = (dir) =>
  dir.startsWith("~/")
    ? `"$HOME/${dir.slice(2).replace(/["$`\\]/g, "\\$&")}"`
    : `'${dir.replace(/'/g, "'\\''")}'`;
function ssh(config, command, options = {}) {
  const target = config.user ? `${config.user}@${config.host}` : config.host;
  return spawn(
    "ssh",
    [
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=3",
      // A connection that stays silent for 15 s counts as gone.
      "-o",
      "ServerAliveInterval=5",
      "-o",
      "ServerAliveCountMax=3",
      ...(config.key
        ? ["-i", home(config.key), "-o", "IdentitiesOnly=yes"]
        : []),
      target,
      command,
    ],
    options,
  );
}
/** Runs a short ssh command; resolves with its exit code and output. */
function sshOutput(config, command, { timeout = 10_000, input } = {}) {
  return new Promise((resolve) => {
    const child = ssh(config, command, {
      stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const end = (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };
    // Not "close": something ssh started may keep its output open.
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
      end(null);
    }, timeout);
    // No ssh here at all: the same as a Mac that can't be reached.
    child.on("error", () => end(null));
    if (input) input(child.stdin);
    child.on("close", end);
  });
}

/**
 * Snapshots of the code being checked, as git trees: commits, uncommitted
 * changes and untracked files (not ignored ones), without touching the
 * working tree, the index or the stash. What a snapshot stores goes into a
 * folder of its own, never the repository, which keeps reading its own
 * objects; `remove()` deletes it, with what it holds of untracked files.
 * `take()` resolves with a tree id, or null when git can't take one; `env`
 * lets git read that tree.
 */
export function snapshots(
  folder = mkdtempSync(path.join(os.tmpdir(), "faden-check-objects-")),
) {
  const git = (args, env = {}) =>
    spawnSync("git", args, {
      encoding: "utf8",
      env: { ...process.env, ...env },
    });
  const where = git([
    "rev-parse",
    "--git-path",
    "objects",
    "--git-path",
    "index",
  ]);
  const [objects, index] = where.stdout
    .trim()
    .split("\n")
    .map((p) => path.resolve(p));
  const env = {
    GIT_OBJECT_DIRECTORY: folder,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
  };
  const temporary = path.join(folder, "index");
  return {
    env,
    take() {
      if (where.status !== 0) return null;
      try {
        rmSync(temporary, { force: true });
        if (existsSync(index)) {
          copyFileSync(index, temporary);
          // Git looks again into files changed in the index's own second. A
          // copy with a newer time would hide a second change made in it.
          const second = Math.floor(statSync(index).mtimeMs / 1000);
          utimesSync(temporary, second, second);
        }
        const local = { ...env, GIT_INDEX_FILE: temporary };
        if (git(["add", "-A"], local).status !== 0) return null;
        const tree = git(["write-tree"], local);
        return tree.status === 0 ? tree.stdout.trim() : null;
      } finally {
        rmSync(temporary, { force: true });
      }
    },
    remove: () => rmSync(folder, { recursive: true, force: true }),
  };
}

// The Mac's memory. A 16 GB Mac ran out of it with eight WebKit workers on
// top of its owner's apps, and every test there timed out. Measured on that
// Mac, one WebKit worker took about half a GB.
/** GB of the Mac's memory set aside for each test worker: about twice what
 *  one took. */
export const workerGB = 1;
/** The share of the Mac's memory left to its owner: an estimate of what
 *  their apps need, not a measure of it. */
export const ownerShare = 0.25;

/** Why memory is short, from the system's own memory pressure level
 *  (`sysctl -n kern.memorystatus_vm_pressure_level`: 1 normal, 2 warning,
 *  4 critical), or null. One it can't read counts as short. */
export function pressed(sysctl) {
  const level = Number(String(sysctl ?? "").trim() || NaN);
  if (level === 1) return null;
  if (level === 2 || level === 4)
    return `Mac short of memory (system memory pressure ${level === 2 ? "warning" : "critical"})`;
  return "can't read the Mac's memory pressure";
}

/** Runs a short command without ever blocking; resolves with its output,
 *  or null when it fails or takes longer than `ms` (it is then ended). */
export function readWithin(command, args, ms = 2000) {
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      { encoding: "utf8", timeout: ms, killSignal: "SIGKILL" },
      (error, stdout) => resolve(error ? null : stdout),
    );
    child.on("error", () => resolve(null));
    // Whatever keeps its output open: the answer doesn't wait for it.
    setTimeout(() => resolve(null), ms + 500).unref();
  });
}

/** The environment variable that marks every process one attempt at a
 *  chunk on the Mac starts, whatever its group or parent becomes. */
// Named before the rename to Faden and kept on purpose: the Mac is shared
// with checkouts of every age. tests/kept-names.test.js pins it.
export const attemptVar = "MARGIN_CHECK_ATTEMPT";

/** Process ids carrying `mark`, from `ps axwwe -o pid=,command=`, which
 *  lists each process's environment after its command. */
export function carrying(ps, mark) {
  const needle = `${attemptVar}=${mark}`;
  return ps
    .split("\n")
    .map((line) => line.match(/^\s*(\d+)\s(.*)$/))
    .filter(Boolean)
    .filter(([, , rest]) => rest.split(/\s+/).includes(needle))
    .map(([, pid]) => Number(pid));
}

/** Ends every process of this account that carries `mark`, again until
 *  none is left, at most `rounds` times. Resolves with how many were left
 *  at the last look (null if `ps` couldn't be read). */
export async function endMarked(mark, { rounds = 10, pause = 300 } = {}) {
  let left = null;
  for (let i = 0; i < rounds; i++) {
    const ps = await readWithin("ps", ["axwwe", "-o", "pid=,command="]);
    if (ps !== null) {
      const pids = carrying(ps, mark).filter((pid) => pid !== process.pid);
      left = pids.length;
      if (!left) return 0;
      for (const pid of pids)
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
    }
    await sleep(pause);
  }
  return left;
}

/** The Mac's memory from `sysctl -n kern.memorystatus_level hw.memsize`:
 *  free (the kernel's own measure) and to spare for test workers, beyond
 *  the owner's share, in GB. Null when it can't tell. */
export function memory(sysctl) {
  const [level, bytes] = String(sysctl ?? "")
    .trim()
    .split(/\s+/)
    .map(Number);
  if (!(level >= 0 && level <= 100 && bytes > 0)) return null;
  const total = bytes / 2 ** 30;
  const free = (total * level) / 100;
  return { free, spare: free - total * ownerShare };
}

/** Test workers the Mac has room for now: one per free core and per
 *  `workerGB` it can spare. */
export const room = ({ free, spare }) =>
  Math.max(0, Math.floor(Math.min(free, spare / workerGB)));

/** What holds the Mac back now: its memory or its cores. `memory` is the
 *  GB it has free. */
export const short = ({ free, spare, memory }) =>
  spare / workerGB < free
    ? `Mac short of memory (${memory} GB free)`
    : `Mac busy (${free} cores free)`;

/** Test workers for a chunk: as many as the Mac has room for, 2 to 8 (more
 *  was slower); Firefox at most 6 (its scroll tests starve beyond that);
 *  never more than `most` (the owner's MAX_WORKERS). */
export function workersFor(project, measured, most = 8) {
  const cap = Math.min(most, project === "firefox" ? 6 : 8);
  return Math.max(2, Math.min(cap, room(measured)));
}

/** Why a Mac with these facts (from the probe) can't help, or null. */
export function unfit(facts) {
  if (facts.pause) return "paused by owner (PAUSE file on the Mac)";
  const battery = facts.battery?.match(/(\d+)%/);
  if (/Battery Power/.test(facts.battery) && battery && Number(battery[1]) < 10)
    return `Mac on battery at ${battery[1]}%`;
  const freeGB = Number(facts.freekb) / 2 ** 20;
  if (freeGB < 3) return `Mac low on disk (${freeGB.toFixed(1)} GB free)`;
  // Memory it can't read is memory it may not have.
  const mem = memory(facts.memory);
  if (!mem) return "can't read the Mac's free memory";
  const pressure = pressed(facts.pressure);
  if (pressure) return pressure;
  // Not even two test workers fit beside what its owner is running.
  if (mem.spare < 2 * workerGB)
    return `Mac short of memory (${mem.free.toFixed(1)} GB free)`;
  if (facts.locked) return "Mac busy with another check";
  if (!facts.node?.startsWith("/")) return "Node not found on the Mac";
  return null;
}

/**
 * Gets the Mac ready: checks it can help, sends it the code (`tree`, a
 * snapshot that git reads with `gitEnv`), starts the session there and
 * waits for the set-up. Resolves with a session, or with the reason the Mac
 * can't help.
 */
export async function connect(config, { log, signal, tree, gitEnv = {} }) {
  const root = config.dir;
  const id = `${os.hostname()}-${process.pid}-${Date.now()}`.replace(
    /[^\w.-]/g,
    "_",
  );
  const run = `${root.replace(/\/$/, "")}/runs/${id}`;
  const probe = await sshOutput(
    config,
    [
      `H=${remote(root)}`,
      `mkdir -p "$H/runs" || exit 9`,
      `[ -e "$H/PAUSE" ] && echo pause=1`,
      `echo battery=$(pmset -g batt 2>/dev/null | tr '\\n' ' ')`,
      `df -k "$H" | tail -1 | awk '{print "freekb=" $4}'`,
      `echo memory=$(sysctl -n kern.memorystatus_level hw.memsize 2>/dev/null)`,
      `echo pressure=$(sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null)`,
      `p=$(cat "$H/lock/pid" 2>/dev/null) && kill -0 "$p" 2>/dev/null && echo locked=1`,
      `echo node=$(zsh -lic 'command -v node' 2>/dev/null </dev/null | tail -1)`,
    ].join("\n"),
  );
  if (probe.code === 255 || probe.code === null)
    return { reason: "Mac not reachable (asleep or off the network)" };
  if (probe.code !== 0)
    return {
      reason: `Mac check failed (${probe.stderr.trim() || probe.code})`,
    };
  const facts = Object.fromEntries(
    probe.stdout
      .split("\n")
      .map((line) => line.match(/^(\w+)=(.*)$/))
      .filter(Boolean)
      .map(([, key, value]) => [key, value.trim()]),
  );
  const reason = unfit(facts);
  if (reason) return { reason };

  if (signal?.aborted) return { reason: "not needed" };
  if (!tree) return { reason: "could not snapshot the code with git" };
  const sent = await sshOutput(
    config,
    `mkdir -p ${remote(run)} && tar xf - -C ${remote(run)}`,
    {
      timeout: 60_000,
      input: (stdin) => {
        const archive = spawn("git", ["archive", "--format=tar", tree], {
          stdio: ["ignore", "pipe", "ignore"],
          env: { ...process.env, ...gitEnv },
        });
        archive.stdout.pipe(stdin);
      },
    },
  );
  if (sent.code !== 0) return { reason: "could not send the code to the Mac" };
  if (signal?.aborted) return { reason: "not needed" };

  const nodeDir = path.posix.dirname(facts.node);
  const child = ssh(
    config,
    `cd ${remote(run)} && PATH='${nodeDir}':$PATH exec nice -n 10 node scripts/mac-remote.mjs session ${remote(root)}`,
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  // Not ready in 5 minutes, or no longer needed: end the session.
  const session = new Session(config, run, child, log);
  const timer = setTimeout(
    () => session.drop("Mac set-up took too long"),
    300_000,
  );
  const stop = () => session.drop("not needed");
  signal?.addEventListener("abort", stop);
  const result = await session.ready();
  clearTimeout(timer);
  signal?.removeEventListener("abort", stop);
  return result;
}

/** Unpacks the tar file that `child` writes. Ends both within `limit`. */
export function unpack(child, into, limit = 30_000) {
  return new Promise((resolve) => {
    const untar = spawn("tar", ["xf", "-", "-C", into], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    const timer = setTimeout(() => untar.kill("SIGKILL"), limit);
    child.on("error", () => {});
    untar.stdin.on("error", () => {});
    child.stdout.pipe(untar.stdin);
    untar.on("close", () => {
      clearTimeout(timer);
      // It may still be there, with nothing more to send.
      child.kill("SIGKILL");
      resolve();
    });
  });
}

/**
 * The connection to the Mac. ssh can stay connected to a Mac that no longer
 * answers, so every answer has `patience` ms to come; without it, the
 * session is dropped and this machine runs the rest. Only a chunk that has
 * started may take longer: share() takes it over when it is late, and then
 * stops it here, which needs an answer again.
 */
export class Session {
  waiting = new Map(); // chunk id → { resolve, timer }
  lines = new Map(); // chunk id → output line handler
  alive = true;
  constructor(config, folder, child, log, patience = 20_000) {
    Object.assign(this, { config, folder, child, log, patience });
    this.stderr = "";
    child.stderr.on(
      "data",
      (d) => (this.stderr = (this.stderr + d).slice(-4000)),
    );
    child.stdin.on("error", () => {});
    this.ping = setInterval(() => this.send({ type: "ping" }), 5000);
    this.closed = new Promise((resolve) => (this.onClosed = resolve));
    child.on("close", (code) => this.gone(code));
    child.on("error", () => this.gone(null));
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      this.receive(message);
    });
  }
  gone(code) {
    if (!this.alive) return;
    this.alive = false;
    clearInterval(this.ping);
    if (!this.closing && this.stderr.trim())
      this.log(`Mac session ended: ${this.stderr.trim().slice(-1000)}`);
    for (const id of [...this.waiting.keys()]) this.answer(id, { lost: true });
    this.onReady?.({
      reason: this.failure ?? `Mac connection lost (${code})`,
    });
    this.onClosed();
  }
  /** Ends the session without waiting for anything. The Mac notices, and
   *  cleans up. */
  drop(reason) {
    if (!this.alive) return;
    this.failure = reason;
    this.child.kill("SIGKILL");
    this.child.stdout.destroy();
    this.child.stderr.destroy();
    this.gone(null);
  }
  /** Drops the session unless `id` is answered, or this is called again
   *  for it, in time. */
  expect(id) {
    const entry = this.waiting.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(
      () => this.drop("Mac stopped answering"),
      this.patience,
    );
  }
  /** Sends a message and waits for the answer to it. */
  ask(id, message) {
    if (!this.alive) return Promise.resolve({ lost: true });
    return new Promise((resolve) => {
      this.waiting.set(id, { resolve });
      this.expect(id);
      this.send(message);
    });
  }
  answer(id, message) {
    const entry = this.waiting.get(id);
    this.waiting.delete(id);
    clearTimeout(entry?.timer);
    entry?.resolve(message);
  }
  send(message) {
    if (this.alive) this.child.stdin.write(JSON.stringify(message) + "\n");
  }
  ready() {
    return new Promise((resolve) => {
      this.onReady = (result) => {
        this.onReady = null;
        resolve(result);
      };
    });
  }
  receive(message) {
    const { type, id } = message;
    if (type === "log") this.log(message.text);
    else if (type === "ready") {
      this.port = message.port;
      this.healed = message.healed;
      this.onReady?.({ session: this });
    } else if (type === "busy" || type === "failed") {
      this.failure = message.reason;
      if (message.output) this.log(message.output);
    } else if (type === "out") this.lines.get(id)?.(message.text);
    else if (type === "started") {
      clearTimeout(this.waiting.get(id)?.timer);
      this.started?.(message);
    } else if (type === "declined" || type === "done") this.answer(id, message);
    else if (type === "free") this.answer("measure", message);
  }
  /** Asks the Mac what it can take now; resolves with { free, spare,
   *  memory, paused } (see room()), or { lost } when the connection is
   *  gone. */
  measure() {
    return this.ask("measure", { type: "measure" });
  }
  /** Runs one chunk; resolves with the Mac's answer: done (with an exit
   *  code and the check reporter's lines), declined, or lost. */
  run(chunk, { retries, onLine, onStarted }) {
    this.lines.set(chunk.id, onLine);
    this.started = onStarted;
    const { id, project, shard, files } = chunk;
    return this.ask(id, { type: "run", id, project, shard, files, retries });
  }
  /** Stops a chunk, which then has to be answered in time. */
  kill(id) {
    this.expect(id);
    this.send({ type: "kill", id });
  }
  /** Copies a chunk's failure artefacts (traces, screenshots) back, or
   *  what it can in 30 s. */
  async fetch(id, into) {
    spawnSync("mkdir", ["-p", into]);
    const child = ssh(
      this.config,
      `cd ${remote(this.folder)}/out 2>/dev/null && [ -d '${id}' ] && COPYFILE_DISABLE=1 tar cf - '${id}'`,
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    await unpack(child, into);
  }
  /** Ends the session; the Mac then deletes the run folder and frees its
   *  lock. */
  async close() {
    this.closing = true;
    if (this.alive) this.child.stdin.end();
    const timer = setTimeout(() => this.drop("Mac didn't close"), 15_000);
    await this.closed;
    clearTimeout(timer);
  }
}

// Seconds a whole browser takes on an idle Mac with 8 workers (measured).
const macSeconds = { chromium: 89, firefox: 161, webkit: 107 };

/** The chunks of a full check, each with the machine that prefers it. */
/** A browser's tests in n chunks. */
const parts = (project, n, prefer) =>
  Array.from({ length: n }, (_, i) => ({
    id: `${project}-${i + 1}of${n}`,
    label: `${name(project)} ${i + 1}/${n}`,
    project,
    shard: `${i + 1}/${n}`,
    parts: n,
    prefer,
  }));
export function fullChunks() {
  // Firefox in thirds: a Mac that finishes early can take the last one.
  return [
    ...parts("webkit", 2, "mac"),
    ...parts("chromium", 2, "mac"),
    ...parts("firefox", 3, "linux"),
  ];
}
/** The chunks of a quick check, only the named specs: WebKit, then Chromium,
 *  on the Mac; Firefox here. */
export function quickChunks(specs) {
  const named = (project, prefer) => ({
    id: `${project}-named`,
    label: `${name(project)}, named specs`,
    project,
    files: specs.map(pattern),
    parts: 4,
    prefer,
  });
  return [
    named("webkit", "mac"),
    named("chromium", "mac"),
    named("firefox", "linux"),
  ];
}
const name = (project) =>
  ({ chromium: "Chromium", firefox: "Firefox", webkit: "WebKit" })[project];

/** Waits until nothing listens on the port, so the next chunk can use it. */
async function portFree(port) {
  for (let i = 0; i < 50; i++) {
    const busy = await new Promise((resolve) => {
      const socket = net.connect(port, "127.0.0.1");
      socket.on("connect", () => (socket.destroy(), resolve(true)));
      socket.on("error", () => resolve(false));
    });
    if (!busy) return;
    await sleep(200);
  }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The environment of a browser test run on this machine, `report` its
 *  check reporter's file. Its listing (scripts/run-check.mjs) gets the same. */
export const runEnv = (report, machine) => ({
  ...process.env,
  FADEN_CHECK_REPORT: report,
  ...(machine && { FADEN_CHECK_MACHINE: machine }),
});

/** Runs a chunk on this machine. */
function runHere(chunk, { retries, report, onLine }) {
  rmSync(report, { force: true });
  const child = spawn(
    "npx",
    chunk.args ?? [
      "playwright",
      "test",
      "--config",
      "playwright.web.config.ts",
      `--project=${chunk.project}`,
      ...(chunk.shard ? [`--shard=${chunk.shard}`] : []),
      `--retries=${retries}`,
      `--output=test-results/${chunk.id}`,
      "--forbid-only",
      "--reporter=list,./scripts/check-reporter.mjs",
      ...(chunk.files ?? []),
    ],
    {
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: runEnv(report, "linux"),
    },
  );
  for (const stream of [child.stdout, child.stderr])
    readline.createInterface({ input: stream }).on("line", onLine);
  const done = new Promise((resolve) =>
    child.on("close", async (code) => {
      await portFree(Number(fromEnv("TEST_PORT")) || 5179);
      let lines = "";
      try {
        lines = readFileSync(report, "utf8");
      } catch {}
      rmSync(report, { force: true });
      resolve({ code, report: lines });
    }),
  );
  const stop = () => {
    try {
      process.kill(-child.pid, "SIGINT");
    } catch {}
    setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
      // Its Vite server is in a group of its own and may still hold these,
      // which would keep `done` waiting.
      child.stdout.destroy();
      child.stderr.destroy();
    }, 10_000).unref();
  };
  return { done, stop };
}

// Failure artefacts from the Mac. Not in test-results/, which the desktop
// tests empty when they start.
const macResults = "test-results-mac";

/** How many tests may fail for good before the check stops. */
export const maxFailures = 5;
/** Up to this many of a Mac chunk's failures run again here. */
const maxAgain = 10;

/**
 * Runs the browser chunks on both machines. `mac` is a promise of what
 * connect() resolves with; `local` resolves when this machine may start
 * (after the steps that run before the browser tests). Returns every
 * chunk's result, the reporter lines and what the Mac did.
 */
export async function share({
  chunks,
  fallback,
  mac,
  stopMac,
  local,
  retries,
  startUp = 30, // seconds a chunk may take to start on the Mac
}) {
  const started = Date.now();
  rmSync(macResults, { recursive: true, force: true });
  const seconds = (since) => Math.round((Date.now() - since) / 1000);
  for (const chunk of chunks) chunk.state = "queued";
  let session = null;
  let macNote = null; // why the Mac stopped helping, if it did
  let wake = () => {};
  const changed = () => wake();
  const nextChange = () =>
    Promise.race([new Promise((resolve) => (wake = resolve)), sleep(1000)]);

  /**
   * The tests that have failed for good so far. A failure here is final
   * once its retries are used up. One on the Mac isn't while its retry here
   * is to come or running: that retry's own failures count meanwhile. It
   * counts with retries off, once its chunk has more than ten, too many for
   * a retry here (a Mac that fails that badly stops the check), and once
   * that retry ended without it passing, whatever the reason.
   * Where both machines run a chunk, only the first to finish it counts.
   */
  const failures = () => {
    const tests = new Map(); // by Playwright's id: names can be the same
    for (const { state, machine, failed, retried } of chunks) {
      const add = (m) => {
        if (state !== "done" || machine === m)
          for (const test of failed?.[m]?.values() ?? [])
            tests.set(test.id, { ...test, machine: m });
      };
      if (retried || Number(retries) < 1 || failed?.mac?.size > maxAgain)
        add("mac");
      add("linux");
    }
    return tests;
  };
  let stopped = null; // the failures it stopped for
  /** Stops both machines once too many tests have failed for good. */
  const stopIfFailing = () => {
    const failed = failures();
    if (stopped || failed.size < maxFailures) return;
    stopped = failed;
    console.log(`\nStopping: ${failed.size} browser tests failed.\n`);
    for (const chunk of chunks) {
      chunk.local?.stop();
      if (chunk.on?.has("mac")) session?.kill(chunk.id);
    }
    changed();
  };
  /** Prints a machine's output; the reporter's lines about tests that
   *  failed for good are for this check. */
  const onLine = (chunk, machine) => (text) => {
    const failed = text.match(/faden-check-failed: (.*)/)?.[1];
    if (!failed) return console.log(`[${machine}] ${text}`);
    const test = JSON.parse(failed);
    chunk.failed ??= {};
    (chunk.failed[machine] ??= new Map()).set(test.id, test);
    stopIfFailing();
  };

  const finish = (chunk, machine, result, extra = {}) => {
    if (chunk.state === "done") return false;
    // The whole report's failures, now that it is there.
    if (ran(result.report ?? ""))
      (chunk.failed ??= {})[machine] = byId(failedIn(result.report));
    Object.assign(chunk, {
      state: "done",
      machine,
      code: result.code,
      report: result.report,
      seconds: seconds(chunk.startedAt[machine]),
      // When it started, in seconds since the check started.
      from: Math.round((chunk.startedAt[machine] - started) / 1000),
      ...extra,
    });
    stopIfFailing();
    changed();
    return true;
  };
  const entriesOf = (report) =>
    report
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const ran = (report) =>
    entriesOf(report).reduce((n, entry) => n + entry.ran.length, 0);
  const failedIn = (report) => entriesOf(report).flatMap((e) => e.failed);
  const byId = (tests) => new Map(tests.map((test) => [test.id, test]));

  /** A few tests that failed on the Mac (busy, perhaps) run again here, as
   *  their retry. Those reported as passed here count as flaky; with
   *  retries off, a failure stands. */
  const confirmHere = (chunk, report) => {
    if (Number(retries) < 1) return;
    const failed = failedIn(report);
    if (!failed.length || failed.length > maxAgain) return;
    chunks.push({
      id: `${chunk.id}-again`,
      label: `${chunk.label}: ${failed.length} failed on the Mac, again here`,
      project: chunk.project,
      files: failed.map(({ at }) => `${pattern(at.file)}:${at.line}`),
      parts: chunk.parts,
      prefer: "linux",
      confirms: chunk,
      state: "queued",
    });
    changed();
  };
  /** After that retry: the tests it reports as passed are flaky. The rest
   *  failed, also those it didn't run or skipped. */
  const confirmed = (again) => {
    const chunk = again.confirms;
    const entries = entriesOf(again.report);
    const passedHere = new Set(entries.flatMap((e) => e.passed));
    const passed = ({ id }) => passedHere.has(id);
    const [entry] = entriesOf(chunk.report);
    entry.flaky.push(...entry.failed.filter(passed));
    // They count as passed, where the check accounts for every test.
    entry.passed.push(...entry.failed.filter(passed).map(({ id }) => id));
    chunk.failed.mac = byId([
      ...entry.failed.filter((test) => !passed(test)),
      // "file:line" can name several tests: one the Mac passed may fail.
      ...entries.flatMap((e) => e.failed),
    ]);
    entry.failed = [...chunk.failed.mac.values()];
    chunk.report = JSON.stringify(entry);
    chunk.retried = true;
    stopIfFailing();
    // Passing tests don't make up for an error outside any test, or a run
    // that crashed: only tests that failed make Playwright exit with 1.
    if (
      again.code === 0 &&
      chunk.code === 1 &&
      !entry.failed.length &&
      !entry.errors
    ) {
      chunk.code = 0;
      chunk.note = "its failures passed here";
    }
    // Its tests already count once, in the Mac's chunk.
    again.report = "";
  };

  let macDone = false;
  let macWaited = 0; // seconds the Mac was too busy to take a chunk
  const macLane = (async () => {
    const connected = await mac;
    if (!connected.session) {
      macNote = connected.reason;
      return;
    }
    session = connected.session;
    const queued = () => chunks.filter((c) => c.state === "queued");
    /** The Mac's next chunk: its own first, then this machine's from the
     *  back. With room for fewer than 5 workers (by cores and memory), only
     *  WebKit, closest to Safari; for fewer than 2, none. */
    const pick = (workers) => {
      const fits = (c) =>
        workers >= 5 || (workers >= 2 && c.project === "webkit");
      return (
        queued().find((c) => c.prefer === "mac" && fits(c)) ??
        queued()
          .reverse()
          .find((c) => c.prefer === "linux" && !c.confirms && fits(c))
      );
    };
    while (!stopped && session.alive && queued().length) {
      // Measured before every chunk: the Mac takes more once it is free,
      // and less once its owner is busy.
      const measured = await session.measure();
      if (measured.lost || stopped) break;
      if (measured.unknown) {
        macNote = "can't read the Mac's free memory";
        return;
      }
      if (measured.paused) {
        macNote = "paused by owner (PAUSE file on the Mac)";
        return;
      }
      const chunk = pick(room(measured));
      if (!chunk) {
        // Too busy for what is left: ask again in 10 s while this machine
        // carries on.
        if (!macNote)
          console.log(
            `[mac] ${short(measured).replace(/^Mac /, "")}, asking again`,
          );
        macNote = short(measured);
        const since = Date.now();
        for (
          let i = 0;
          i < 10 && !stopped && queued().length && session.alive;
          i++
        )
          await sleep(1000);
        macWaited += seconds(since);
        continue;
      }
      if (macNote)
        console.log(
          `[mac] room now (${measured.free} cores, ${measured.memory} GB free)`,
        );
      macNote = null;
      chunk.state = "running";
      chunk.on = new Set(["mac"]);
      chunk.startedAt = { mac: Date.now() };
      changed();
      const answer = await session.run(chunk, {
        retries,
        onLine: onLine(chunk, "mac"),
        onStarted: ({ workers, free }) => {
          Object.assign(chunk, { workers, free });
          // Twice what it should take, plus start-up.
          const expected =
            (macSeconds[chunk.project] / chunk.parts) * (8 / workers);
          chunk.deadline = Date.now() + (2 * expected + startUp) * 1000;
        },
      });
      chunk.on.delete("mac");
      // Declined for memory, whatever else has happened: say why. The Mac
      // takes nothing more in this check.
      if (answer.type === "declined" && answer.memory) {
        console.log(
          `[mac] ${answer.reason}, at ${chunk.label}: it runs here, and the Mac takes nothing more in this check.`,
        );
        macNote = `${answer.reason}, at ${chunk.label}, which ran here`;
        // It runs here instead, so the Mac's failures don't count.
        chunk.failed?.mac?.clear();
        if (chunk.state === "running" && !chunk.on.size) chunk.state = "queued";
        changed();
        return;
      }
      if (stopped) {
        // What it had so far, if it still answered.
        const { workers, free } = chunk;
        if (
          answer.type === "done" &&
          finish(chunk, "mac", answer, { workers, free })
        )
          await session.fetch(chunk.id, macResults);
        return;
      }
      // This machine finished it first and stopped the Mac's run.
      if (chunk.state === "done" && !answer.lost) continue;
      // Busy after all: back in the queue, and measure again.
      if (answer.type === "declined" && answer.busy) {
        macNote = answer.reason;
        if (chunk.state === "running" && !chunk.on.size) chunk.state = "queued";
        changed();
        continue;
      }
      if (
        answer.lost ||
        answer.type === "declined" ||
        (answer.code !== 0 && !ran(answer.report))
      ) {
        macNote = answer.lost
          ? (session.failure ?? "Mac connection lost")
          : answer.type === "declined"
            ? answer.reason
            : "a chunk failed to start on the Mac";
        // It runs here instead, so the Mac's failures don't count.
        chunk.failed?.mac?.clear();
        if (chunk.state === "running" && !chunk.on.size) chunk.state = "queued";
        changed();
        return;
      }
      // Queued before the chunk counts as done, so this machine can't
      // finish in between.
      if (answer.code !== 0 && chunk.state !== "done")
        confirmHere(chunk, answer.report);
      if (
        finish(chunk, "mac", answer, {
          workers: chunk.workers,
          free: chunk.free,
        })
      ) {
        chunk.local?.stop();
        if (answer.code !== 0) await session.fetch(chunk.id, macResults);
      }
    }
    if (!session.alive && !macNote && !stopped)
      macNote = session.failure ?? "Mac connection lost";
  })().finally(() => (macDone = true));

  const linuxLane = (async () => {
    await local;
    // The Mac can't help at all: run the browser tests as the check
    // always has, in one go.
    if (!stopped && macDone && chunks.every((c) => c.state === "queued")) {
      chunks.splice(0, chunks.length, ...fallback);
      for (const chunk of chunks)
        Object.assign(chunk, { state: "queued", prefer: "linux" });
    }
    const report = (id) =>
      path.join(os.tmpdir(), `faden-check-${process.pid}-${id}.jsonl`);
    const runLocally = async (chunk, note) => {
      chunk.state = "running";
      chunk.on ??= new Set();
      chunk.on.add("linux");
      chunk.startedAt = { ...chunk.startedAt, linux: Date.now() };
      changed();
      chunk.local = runHere(chunk, {
        retries,
        report: report(chunk.id),
        onLine: onLine(chunk, "linux"),
      });
      const result = await chunk.local.done;
      chunk.on.delete("linux");
      chunk.local = null;
      if (finish(chunk, "linux", result, { note }) && chunk.on.has("mac"))
        session?.kill(chunk.id);
      if (chunk.confirms) confirmed(chunk);
    };
    while (!stopped) {
      const queued = chunks.filter((c) => c.state === "queued");
      // First the Mac's failures: they may be enough to stop.
      const own =
        queued.find((c) => c.confirms) ??
        queued.find((c) => c.prefer === "linux") ??
        queued.reverse()[0];
      if (own) {
        await runLocally(own);
        continue;
      }
      const running = chunks.filter((c) => c.state === "running");
      if (!running.length) return;
      const late = running.find(
        (c) =>
          c.on.has("mac") &&
          !c.on.has("linux") &&
          c.deadline &&
          Date.now() > c.deadline,
      );
      if (late) {
        console.log(
          `[linux] ${late.label} is late on the Mac; running it here too`,
        );
        await runLocally(late, "taken over: late on the Mac");
        continue;
      }
      await nextChange();
    }
  })();

  await linuxLane;
  // A Mac still getting ready isn't needed any more.
  if (!macDone) stopMac();
  // Nothing is left to run, so the Mac lane is about to see that too.
  await macLane;
  await session?.close();
  // Failures that no report has: a run that was cut off doesn't write one.
  const missing = new Map(stopped);
  for (const { report, confirms, failed = {} } of chunks)
    if (!report && !confirms)
      for (const machine in failed)
        for (const test of failed[machine].values())
          missing.set(test.id, { ...test, machine });
  for (const chunk of chunks)
    for (const { id } of failedIn(chunk.report ?? "")) missing.delete(id);
  return {
    seconds: seconds(started),
    ok: !stopped && chunks.every((c) => c.code === 0),
    stopped: !!stopped,
    missing: [...missing.values()],
    chunks,
    macNote,
    macWaited,
    healed: session?.healed ?? [],
  };
}
