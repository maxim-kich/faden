import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkDir, endRun, inScope } from "../scripts/check-queue.mjs";

// The queue needs the flock command and Linux's /proc.
const options = {
  skip:
    process.platform !== "linux" || spawnSync("flock", ["--version"]).error
      ? "needs flock"
      : false,
  timeout: 60_000,
};

// A process that cleared its environment and whose parent has ended is
// found only with systemd, as check-queue.mjs says.
const scopes = inScope("probe", "true", [])[0] === "systemd-run";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, is) {
  for (let i = 0; i < 600; i++) {
    if (is()) return;
    await sleep(50);
  }
  assert.fail(`never: ${what}`);
}
const alive = (pid) => {
  try {
    // A zombie has ended; only its parent hasn't noticed.
    return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
};

function setUp(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-queue-"));
  const log = path.join(dir, "log");
  const started = [];
  writeFileSync(log, "");
  t.after(() => {
    for (const child of started) child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  /** A check whose stand-in command logs when it starts and ends. With
   *  `hang`, it never ends and, like Playwright, starts a process in a
   *  group of its own that ignores being asked. With `go`, it ends only
   *  once that file is there. Each also leaves a process without its
   *  environment or its parent: see `orphan`. */
  const check = (name, { hang = false, go = dir, wrapper = [] } = {}) => {
    const command = `
      import { appendFileSync, existsSync, writeFileSync } from "node:fs";
      import { spawn, spawnSync } from "node:child_process";
      const log = (text) => appendFileSync(${JSON.stringify(log)}, text + "\\n");
      if (${hang}) {
        const child = spawn(process.execPath, ["-e",
          "for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => {}); setTimeout(() => {}, 60000)"],
          { detached: true, stdio: "ignore" });
        log("child " + child.pid);
      }
      const left = spawnSync("env", ["-i", "sh", "-c", "sleep 60 >/dev/null 2>&1 & echo $!"], {
        detached: true,
        encoding: "utf8",
      });
      writeFileSync(${JSON.stringify(path.join(dir, `orphan-${name}`))}, left.stdout);
      writeFileSync(process.env.FADEN_CHECK_RESULT,
        '{"complete":true,"passed":"","ran":[]}');
      log("start ${name}");
      if (${hang}) setTimeout(() => {}, 60000);
      else {
        const timer = setInterval(() => {
          if (!existsSync(${JSON.stringify(go)})) return;
          clearInterval(timer);
          log("end ${name}");
        }, 100);
      }`;
    const code = `
      import { check } from ${JSON.stringify(new URL("../scripts/check-supervisor.mjs", import.meta.url).href)};
      process.exit(await check({
        root: ${JSON.stringify(dir)}, dir: ${JSON.stringify(dir)},
        name: "a quick check",
        command: ["--input-type=module", "-e", ${JSON.stringify(command)}],
      }));`;
    const [program, ...args] = [
      ...wrapper,
      process.execPath,
      ...["--input-type=module", "-e", code],
    ];
    const child = spawn(program, args, { stdio: ["ignore", "pipe", "pipe"] });
    started.push(child);
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    return {
      child,
      output: () => output,
      done: new Promise((resolve) => child.on("close", resolve)),
    };
  };
  const lines = () => readFileSync(log, "utf8").trim().split("\n");
  const has = (line) => () => lines().includes(line);
  const childPid = () =>
    Number(
      lines()
        .find((line) => line.startsWith("child "))
        .split(" ")[1],
    );
  const orphan = (name) =>
    Number(readFileSync(path.join(dir, `orphan-${name}`), "utf8"));
  const gone = (name) => assert.equal(scopes && alive(orphan(name)), false);
  return { dir, check, lines, has, childPid, gone };
}

test(
  "checks run one at a time and say what they wait for",
  options,
  async (t) => {
    const { dir, check, lines, has, gone } = setUp(t);
    const go = path.join(dir, "go");
    const a = check("a", { go });
    await until("a starts", has("start a"));
    const b = check("b");
    const c = check("c");
    await until("b and c wait", () =>
      [b, c].every((waiter) => /Waiting/.test(waiter.output())),
    );
    writeFileSync(go, "");
    assert.deepEqual(await Promise.all([a.done, b.done, c.done]), [0, 0, 0]);
    const order = lines();
    assert.equal(order.length, 6);
    for (let i = 0; i < 6; i += 2)
      assert.equal(order[i].replace("start", "end"), order[i + 1]);
    for (const waiter of [b, c]) {
      assert.match(waiter.output(), /Waiting for a quick check in /);
      assert.match(
        waiter.output(),
        /Ran for \d+ s\. Waited \d+ s for its turn/,
      );
    }
    assert.doesNotMatch(a.output(), /waited/i);
    for (const name of ["a", "b", "c"]) gone(name);
  },
);

test(
  "after a crash, the next check ends what was left running, then starts",
  options,
  async (t) => {
    const { check, lines, has, childPid, gone } = setUp(t);
    const a = check("a", { hang: true });
    await until("a starts", has("start a"));
    const left = childPid();
    const b = check("b");
    await until("b waits", () => /Waiting/.test(b.output()));
    a.child.kill("SIGKILL");
    await until("b starts", has("start b"));
    assert.equal(alive(left), false);
    gone("a");
    assert.equal(await b.done, 0);
    assert.equal(lines().at(-1), "end b");
  },
);

test(
  "Ctrl+C and kill end a check's processes before the next one starts",
  options,
  async (t) => {
    for (const [signal, code] of [
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ]) {
      const { dir, check, has, childPid, gone } = setUp(t);
      const a = check("a", { hang: true });
      await until("a starts", has("start a"));
      const left = childPid();
      const b = check("b");
      await until("b waits", () => /Waiting/.test(b.output()));
      a.child.kill(signal);
      await until("b starts", has("start b"));
      assert.equal(alive(left), false);
      gone("a");
      assert.equal(await a.done, code);
      assert.equal(await b.done, 0);
      assert.equal(existsSync(path.join(dir, "running.json")), false);
    }
  },
);

test(
  "a waiting check can be stopped, and loses only its own place",
  options,
  async (t) => {
    const { check, lines, has } = setUp(t);
    const a = check("a", { hang: true });
    await until("a starts", has("start a"));
    const b = check("b");
    const c = check("c");
    await until("b and c wait", () =>
      [b, c].every((waiter) => /Waiting/.test(waiter.output())),
    );
    b.child.kill("SIGINT");
    assert.equal(await b.done, 130);
    a.child.kill("SIGINT");
    assert.equal(await c.done, 0);
    assert.equal(lines().includes("start b"), false);
  },
);

test(
  "checks in the old flock wrapper still take turns with the others",
  options,
  async (t) => {
    assert.notEqual(checkDir(), "/tmp");
    const { dir, check, lines } = setUp(t);
    // As in `flock /tmp/margin-check.lock npm run check`.
    const wrapper = ["flock", path.join(dir, "margin-check.lock")];
    const checks = [
      check("a", { wrapper }),
      check("b"),
      check("c", { wrapper }),
      check("d"),
    ];
    for (const { done } of checks) assert.equal(await done, 0);
    const order = lines();
    assert.equal(order.length, 8);
    for (let i = 0; i < 8; i += 2)
      assert.equal(order[i].replace("start", "end"), order[i + 1]);
  },
);

test("ending a run leaves other processes alone", options, async (t) => {
  const start = (id) => {
    const child = spawn("sleep", ["60"], {
      stdio: "ignore",
      env: { ...process.env, MARGIN_CHECK_RUN: id },
    });
    t.after(() => child.kill("SIGKILL"));
    return child;
  };
  const mine = start("queue-test-1");
  const other = start("queue-test-12");
  await endRun("queue-test-1");
  assert.equal(alive(mine.pid), false);
  assert.equal(alive(other.pid), true);
});

test("the check commands refuse what they don't know", () => {
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [path.resolve(import.meta.dirname, "../scripts/check.mjs"), ...args],
      { encoding: "utf8" },
    );
  const typo = run("--quick", "history", "no-such-spec");
  assert.equal(typo.status, 2);
  assert.match(typo.stderr, /No browser spec file matches "no-such-spec"/);
  assert.equal(run("--force").status, 2);
  assert.equal(run("history").status, 2);
});
