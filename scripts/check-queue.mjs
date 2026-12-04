// One check at a time on this machine, across every checkout.
//
// The place in the queue is a kernel lock (flock) on a file outside the
// repo, held by scripts/check.mjs: however that ends, even by a crash or a
// reboot, the lock goes with it. The check ends everything it started before
// it gives up its place, and the next check does that for one that crashed
// before it starts anything. Those processes are found by the check's id: in
// the name of the systemd scope they run in, which none can leave by outliving
// its parent or clearing its environment, and in MARGIN_CHECK_RUN in their
// environment, for systems without systemd and for a browser that moves to a
// scope of its own.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  constants,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fromEnv } from "./old-names.mjs";

/** Where the queue is kept. Not from $HOME or
 *  $XDG_CACHE_HOME: every checkout and shell must agree on it. It keeps the
 *  name from before the rename to Faden: checkouts from before take their
 *  turn there, and a folder of a new name would let them run a check at the
 *  same time as this one. The lock in it
 *  must never be /tmp/margin-check.lock, which people wrap the check in
 *  (`flock /tmp/margin-check.lock npm run check`): it would wait on itself. */
export const checkDir = () =>
  fromEnv("CHECK_DIR") ??
  path.join(os.userInfo().homedir, ".cache", "margin-check");

export function writeAtomically(
  file,
  text,
  // Not from the file's own name, which may already be as long as allowed.
  temporary = path.join(path.dirname(file), `.${randomUUID()}`),
) {
  // "wx" only ever creates it, so never writes through a link there.
  writeFileSync(temporary, text, { flag: "wx" });
  renameSync(temporary, file);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let scopes = 0;
/** The command that runs `program` in a scope of this run, where systemd can
 *  (else the program itself, with a warning). systemd-run becomes the program, so signals
 *  and the terminal work as usual. */
export function inScope(id, program, args) {
  if (process.platform !== "linux") return [program, args];
  const scope = "--user --scope --quiet --collect --slice-inherit".split(" ");
  const limit = { timeout: 5000, killSignal: "SIGKILL" };
  if (spawnSync("systemd-run", [...scope, "true"], limit).status !== 0) {
    console.log(
      "No systemd scopes here: a process that outlives its parent and clears its environment can be missed.",
    );
    return [program, args];
  }
  // Named before the rename to Faden and kept on purpose, as are
  // MARGIN_CHECK_RUN and the queue's folder: a check of an older checkout
  // cleans up after a crashed one of this, and the other way round. Never
  // rename them; tests/kept-names.test.js pins them.
  const unit = `--unit=margin-check-${id}-${++scopes}`;
  return ["systemd-run", [...scope, unit, "--", program, ...args]];
}

/** The processes of one run, on Linux: those in its scopes, those with its
 *  id in their environment and, as browsers clear theirs in some of their
 *  processes, the rest of the process groups those lead. `groups` remembers
 *  them. */
function processesOf(id, groups) {
  const found = new Set();
  const others = [];
  for (const entry of readdirSync("/proc")) {
    const pid = Number(entry);
    if (!pid || pid === process.pid) continue;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const [state, , group] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (state === "Z") continue;
      const cgroup = readFileSync(`/proc/${pid}/cgroup`, "utf8");
      if (cgroup.includes(`/margin-check-${id}-`)) {
        found.add(pid);
        continue;
      }
      const env = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
      if (env.includes(`MARGIN_CHECK_RUN=${id}`)) {
        found.add(pid);
        if (Number(group) === pid) groups.add(pid);
      } else others.push([pid, Number(group)]);
    } catch {} // It just ended, or isn't ours.
  }
  for (const [pid, group] of others) if (groups.has(group)) found.add(pid);
  return found;
}

/** Ends every process of a run and waits until they are gone: asks first,
 *  insists after 1 s. Throws when one can't be ended. */
export async function endRun(id) {
  if (process.platform !== "linux") return;
  const started = Date.now();
  const groups = new Set();
  const asked = new Set();
  // Twice none: one may have been starting another during the first look.
  for (let none = 0; none < 2; await sleep(100)) {
    const pids = processesOf(id, groups);
    none = pids.size ? 0 : none + 1;
    const waited = Date.now() - started;
    if (pids.size && waited > 30_000)
      throw new Error(
        `Can't end these processes of a check: ${[...pids].join(", ")}`,
      );
    for (const pid of pids) {
      if (waited <= 1000 && asked.has(pid)) continue;
      asked.add(pid);
      try {
        process.kill(pid, waited > 1000 ? "SIGKILL" : "SIGTERM");
      } catch {}
    }
  }
}

/**
 * Waits for this check's turn, saying what it waits for. Resolves with
 * { id, waited (seconds), leave }, or null when `signal` aborts the wait.
 * Without the flock command (macOS, Windows) there is no queue.
 */
export async function takeTurn({ dir, name, cwd, signal, log = console.log }) {
  const id = `${process.pid}-${Date.now()}`;
  mkdirSync(dir, { recursive: true });
  const info = path.join(dir, "running.json");
  // Never through a link: replacing the file it leads to, which nothing here
  // would recognise as the lock, would let two checks run at once.
  const { O_WRONLY, O_CREAT, O_NOFOLLOW = 0 } = constants;
  const fd = openSync(
    path.join(dir, "queue.lock"),
    O_WRONLY | O_CREAT | O_NOFOLLOW,
  );
  // flock locks the file this process opened, so the lock stays with this
  // process when flock ends.
  let helper;
  const flock = (...args) =>
    new Promise((resolve, reject) => {
      helper = spawn("flock", [...args, "3"], {
        stdio: ["ignore", "ignore", "inherit", fd],
      });
      helper.on("error", reject);
      helper.on("close", resolve);
    });
  const stopWaiting = () => helper?.kill();
  signal?.addEventListener("abort", stopWaiting);
  const started = Date.now();
  let waited = 0;
  try {
    let code = await flock("--nonblock");
    if (code === 1 && !signal?.aborted) {
      let shown;
      let at; // when: said again every 5 minutes
      const show = () => {
        let text = "another check";
        try {
          const { name, cwd, pid, since } = JSON.parse(
            readFileSync(info, "utf8"),
          );
          text = `${name} in ${cwd} (process ${pid}, since ${new Date(since).toLocaleTimeString()})`;
        } catch {}
        if (text === shown && Date.now() - at < 300_000) return;
        log(`Waiting for ${text}`);
        shown = text;
        at = Date.now();
      };
      show();
      const timer = setInterval(show, 2000);
      code = await flock();
      clearInterval(timer);
      waited = (Date.now() - started) / 1000;
    }
    if (signal?.aborted) return null;
    if (code !== 0) throw new Error(`flock failed (${code})`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    log("No queue here: it needs the flock command. Run one check at a time.");
    return { id, waited, leave() {} };
  } finally {
    signal?.removeEventListener("abort", stopWaiting);
  }
  let crashed;
  try {
    crashed = JSON.parse(readFileSync(info, "utf8")).id;
  } catch {}
  if (crashed) await endRun(crashed);
  writeAtomically(
    info,
    JSON.stringify({ id, name, cwd, pid: process.pid, since: Date.now() }),
  );
  // The lock itself goes when this process ends.
  return { id, waited, leave: () => rmSync(info, { force: true }) };
}
