import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
  connect,
  fullChunks,
  maxFailures,
  attemptVar,
  carrying,
  endMarked,
  memory,
  pressed,
  readWithin,
  quickChunks,
  runEnv,
  Session,
  share,
  snapshots,
  unfit,
  unpack,
  workersFor,
} from "../scripts/mac-share.mjs";
import { pattern, specFiles } from "../scripts/spec-files.mjs";
import { account, listTests } from "../scripts/test-accounting.mjs";

const root = path.resolve(import.meta.dirname, "..");

test("names stand for spec files, and each must match one", () => {
  const files = ["history", "history-cleanup", "goals"].map(
    (name) => `tests/browser/${name}.spec.ts`,
  );
  assert.deepEqual(specFiles([], files), []);
  assert.deepEqual(specFiles(["History"], files), files.slice(0, 2));
  assert.deepEqual(specFiles(["goals", "./tests/browser/goals"], files), [
    files[2],
  ]);
  assert.throws(() => specFiles(["goals:12"], files), /whole spec files/);
  assert.throws(() => specFiles(["history", "goals:9:1"], files), /whole spec/);
  // Playwright also matches the end of a path. Where that would add a file,
  // it's an error.
  const nested = "tests/browser/tests/browser/goals.spec.ts";
  assert.throws(
    () => specFiles(["browser/goals.spec.ts"], [files[2], nested]),
    /from another spec file/,
  );
  const similar = "tests/browser/x/mytests/browser/goals.spec.ts";
  assert.deepEqual(specFiles(["x/my"], [files[2], similar]), [similar]);
  // Playwright takes patterns: only exactly this file.
  const only = new RegExp(pattern("tests/browser/a[1].spec.ts"));
  assert.match("/x/tests/browser/a[1].spec.ts", only);
  assert.doesNotMatch("/x/tests/browser/a1.spec.ts", only);
  // Playwright alone would ignore the second name.
  assert.throws(() => specFiles(["goals", "gaols"], files), /"gaols"/);
});

// The kernel's free memory in percent, and the whole memory, of a 16 GB Mac.
const mac16 = (percent) => `${percent} ${16 * 2 ** 30}`;
/** What the probe finds on a Mac that can help. */
const fine = {
  ...{ freekb: String(50 * 2 ** 20), node: "/bin/node" },
  ...{ memory: mac16(80), pressure: "1" },
};

test("a Mac on battery helps down to 10%", () => {
  const facts = fine;
  const on = (source, percent) =>
    unfit({
      ...facts,
      battery: `Now drawing from '${source}' -InternalBattery-0 ${percent}%; discharging`,
    });
  assert.equal(on("Battery Power", 10), null);
  assert.equal(on("Battery Power", 9), "Mac on battery at 9%");
  assert.equal(on("AC Power", 9), null);
});

test("a Mac short of memory doesn't help: its owner keeps a quarter, and two workers need 2 GB", () => {
  // 6 GB free: 4 kept for the owner, 2 for two workers.
  assert.equal(unfit({ ...fine, memory: mac16(37.5) }), null);
  assert.equal(
    unfit({ ...fine, memory: mac16(37) }),
    "Mac short of memory (5.9 GB free)",
  );
  // The system's own word, whatever the share.
  assert.equal(
    unfit({ ...fine, pressure: "2" }),
    "Mac short of memory (system memory pressure warning)",
  );
  assert.equal(
    unfit({ ...fine, pressure: "4" }),
    "Mac short of memory (system memory pressure critical)",
  );
  // What it can't read, it may not have.
  assert.equal(
    unfit({ ...fine, memory: "" }),
    "can't read the Mac's free memory",
  );
  assert.equal(
    unfit({ ...fine, pressure: "" }),
    "can't read the Mac's memory pressure",
  );
  assert.equal(memory("x 1"), null);
  assert.equal(pressed("1\n"), null);
  assert.equal(pressed("3"), "can't read the Mac's memory pressure");
});

test("a stop finds an attempt's processes by their mark, never by command", () => {
  const ps = [
    `  900 node vite --port 5391 PATH=/bin ${attemptVar}=7-1-5`,
    `  901 node vite --port 5391 PATH=/bin ${attemptVar}=7-1-50`, // another attempt
    "  777 node vite --port 5391 PATH=/bin", // the owner's, same command
    `  401 /x/Playwright.app --inspector-pipe ${attemptVar}=7-1-5 HOME=/h`,
  ].join("\n");
  assert.deepEqual(carrying(ps, "7-1-5"), [900, 401]);
});

test(
  "a stop ends an attempt's processes whose parent has gone, and only those",
  { timeout: 30_000 },
  async () => {
    const mark = `test-${process.pid}-${Date.now()}`;
    const forever = "setInterval(() => {}, 1000)";
    // Like Playwright's server: started in a group of its own by a process
    // that has already exited.
    const launcher = spawn(
      process.execPath,
      [
        "-e",
        `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(forever)}], { detached: true, stdio: "ignore" });
         console.log(c.pid); c.unref();`,
      ],
      { env: { ...process.env, [attemptVar]: mark } },
    );
    const orphan = Number(
      await new Promise((resolve) => launcher.stdout.once("data", resolve)),
    );
    await new Promise((resolve) => launcher.on("close", resolve));
    const owners = spawn(process.execPath, ["-e", forever], {
      stdio: "ignore",
    });
    const running = (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      assert.ok(running(orphan));
      assert.equal(await endMarked(mark, { pause: 100 }), 0);
      for (let i = 0; i < 50 && running(orphan); i++) await tick();
      assert.equal(running(orphan), false);
      assert.equal(running(owners.pid), true);
    } finally {
      owners.kill("SIGKILL");
      try {
        process.kill(orphan, "SIGKILL");
      } catch {}
    }
  },
);

test("a reading that never returns counts as unread, and blocks nothing", async () => {
  let heard = false;
  setTimeout(() => (heard = true), 50);
  const started = Date.now();
  const read = await readWithin(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    300,
  );
  assert.equal(read, null);
  assert.equal(heard, true);
  assert.ok(Date.now() - started < 2000);
  // Unread pressure means short of memory: the chunk stops.
  assert.match(pressed(read), /can't read/);
});

test("the Mac's test workers fit its free memory, not only its cores", () => {
  const at = (percent, free = 10) => ({ ...memory(mac16(percent)), free });
  // Where it failed: a dozen free cores' worth of workers, no memory.
  assert.equal(workersFor("webkit", at(80)), 8);
  assert.equal(workersFor("webkit", at(50)), 4);
  assert.equal(workersFor("webkit", at(50, 3.5)), 3);
  assert.equal(workersFor("firefox", at(90)), 6);
  assert.equal(workersFor("webkit", at(90), 5), 5); // MAX_WORKERS
});

// ── Sharing, with a stand-in for the Mac and for npx.

const dir = mkdtempSync(path.join(os.tmpdir(), "faden-sharing-"));
const log = path.join(dir, "log");
const plans = path.join(dir, "plans.json");
mkdirSync(path.join(dir, "bin"));
// Instead of `npx playwright test …`: does what the test planned for this
// chunk, and reports like scripts/check-reporter.mjs.
writeFileSync(
  path.join(dir, "bin", "npx"),
  `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2).join(" ");
const plans = JSON.parse(fs.readFileSync(${JSON.stringify(plans)}, "utf8"));
const chunk = Object.keys(plans).find((id) => args.includes("test-results/" + id + " "));
const test = (name) => ({ id: "id " + name, name, spec: "a.ts", at: { file: "a.ts", line: 1 } });
const { failed = [], ran = ["[x] ok"], flaky = [], skipped = [], hang, crash } = plans[chunk] ?? {};
if (!args.includes("--forbid-only") && args !== "all") process.exit(9);
if (crash) process.exit(1);
const end = (code) => {
  fs.appendFileSync(process.env.FADEN_CHECK_REPORT,
    JSON.stringify({ machine: "linux", failed: failed.map(test), flaky: flaky.map(test),
      ran: [...ran, ...failed, ...skipped].map(test), passed: [...ran, ...flaky].map((name) => test(name).id),
      total: 1, errors: 0, slowest: [] }) + "\\n");
  process.exit(code);
};
process.on("SIGINT", () => {
  fs.appendFileSync(${JSON.stringify(log)}, "stopped " + chunk + "\\n");
  end(130);
});
fs.appendFileSync(${JSON.stringify(log)}, "start " + (chunk ?? "all") + "\\n");
for (const name of failed) console.log("faden-check-failed: " + JSON.stringify(test(name)));
setTimeout(() => end(failed.length ? 1 : 0), hang ? 60000 : 50);
`,
  { mode: 0o755 },
);
const start = process.cwd();
process.chdir(dir); // share() writes to the current folder.
process.env.PATH = path.join(dir, "bin") + path.delimiter + process.env.PATH;
process.env.FADEN_TEST_PORT = "1"; // Nothing listens on it.
after(() => {
  process.chdir(start);
  rmSync(dir, { recursive: true, force: true });
});

const names = (project, from, count) =>
  Array.from({ length: count }, (_, i) => `[${project}] a.ts:${from + i} › t`);

/** A test as the reporter reports it. Its id is its own, not its name. */
const asTest = (name) => ({
  ...{ id: `id ${name}`, name, spec: "a.ts" },
  at: { file: "a.ts", line: 1 },
});
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

/** A stand-in Mac. Its plans are like npx's, plus `once`: what must be in
 *  the log first, and `short`: memory runs short during the chunk, which
 *  stops it. `took` is every chunk it took; `measured` what it has room
 *  for. */
function mac(plan, measured = { free: 8, spare: 12, memory: 16 }) {
  const waiting = new Map();
  const session = {
    alive: true,
    took: [],
    killed: [],
    measure: async () => measured,
    async run(chunk, { onLine, onStarted }) {
      session.took.push(chunk.id);
      onStarted({ workers: 8, free: 8 });
      const { hang, lost, once, errors = 0, code } = plan[chunk.id] ?? {};
      const { short } = plan[chunk.id] ?? {};
      const failed = (plan[chunk.id]?.failed ?? []).map((test) =>
        typeof test === "string" ? asTest(test) : test,
      );
      while (once && !readFileSync(log, "utf8").includes(once)) await tick();
      const done = (code) => ({
        type: "done",
        code,
        report: JSON.stringify({
          ...{ machine: "mac", failed, flaky: [], slowest: [], total: 1 },
          ...{ errors, passed: ["id [x] ok"] },
          ran: [asTest("[x] ok"), ...failed],
        }),
      });
      return new Promise((resolve) => {
        waiting.set(chunk.id, () => resolve(done(130)));
        for (const test of failed)
          onLine(`faden-check-failed: ${JSON.stringify(test)}`);
        if (lost) {
          session.alive = false;
          resolve({ lost: true });
        } else if (short)
          resolve({
            type: "declined",
            id: chunk.id,
            memory: true,
            reason: short,
          });
        else if (!hang)
          setTimeout(() => resolve(done(code ?? (failed.length ? 1 : 0))), 20);
      });
    },
    kill(id) {
      session.killed.push(id);
      waiting.get(id)?.();
    },
    fetch: async () => {},
    close: async () => (session.closed = true),
  };
  return session;
}

async function run(chunks, { here = {}, on, retries = "1", startUp }) {
  writeFileSync(plans, JSON.stringify(here));
  writeFileSync(log, "");
  const outcome = await share({
    chunks,
    fallback: [{ id: "local", label: "all", args: ["all"] }],
    mac: Promise.resolve(on ? { session: on } : { reason: "asleep" }),
    stopMac() {},
    // Connecting is done by the time the first steps are.
    local: tick(),
    ...{ retries, startUp },
  });
  const failed = [
    ...outcome.chunks.flatMap((c) =>
      c.report ? JSON.parse(c.report).failed.map((t) => t.name) : [],
    ),
    ...outcome.missing.map((m) => m.name),
  ];
  return {
    ...outcome,
    failed: failed.sort(),
    started: readFileSync(log, "utf8").trim().split("\n"),
  };
}

test("the quick check shares only the named specs, in all three browsers", async () => {
  const specs = ["tests/browser/goals.spec.ts"];
  const chunks = quickChunks(specs);
  assert.deepEqual(
    chunks.map((c) => [c.project, c.files, c.shard]),
    ["webkit", "chromium", "firefox"].map((p) => [
      ...[p, specs.map(pattern), undefined],
    ]),
  );
  const on = mac({});
  const here = { "firefox-named": {}, "chromium-named": {} };
  const shared = await run(chunks, { on, here });
  assert.equal(shared.ok, true);
  assert.equal(shared.chunks.length, 3);
  assert.equal(on.took[0], "webkit-named");
  assert.ok(shared.started.includes("start firefox-named"));
  const alone = await run(quickChunks(specs), {});
  assert.deepEqual([alone.ok, alone.started], [true, ["start all"]]);
  assert.equal(alone.macNote, "asleep");
});

test("the full check still has every part of every browser", () => {
  const parts = fullChunks().map((c) => `${c.project} ${c.shard}`);
  assert.deepEqual(parts.sort(), [
    ...["chromium 1/2", "chromium 2/2"],
    ...["firefox 1/3", "firefox 2/3", "firefox 3/3"],
    ...["webkit 1/2", "webkit 2/2"],
  ]);
  assert.ok(fullChunks().every((c) => !c.files));
});

test("five failures across chunks and machines stop both", async () => {
  assert.equal(maxFailures, 5);
  // Retries off: the Mac's two count at once, with three here.
  const on = mac({
    "webkit-1of2": { failed: names("webkit", 1, 2) },
    "webkit-2of2": { hang: true },
  });
  const here = {
    "firefox-1of3": { failed: names("firefox", 1, 1) },
    "firefox-2of3": { failed: names("firefox", 2, 2), hang: true },
  };
  const { ok, stopped, failed, started, chunks } = await run(fullChunks(), {
    ...{ on, here, retries: "0" },
  });
  assert.deepEqual([ok, stopped], [false, true]);
  assert.deepEqual(failed, [
    ...names("firefox", 1, 3),
    ...names("webkit", 1, 2),
  ]);
  assert.ok(started.includes("stopped firefox-2of3"));
  assert.deepEqual([on.killed, on.closed], [["webkit-2of2"], true]);
  assert.equal(chunks.filter((c) => c.state === "queued").length, 3);
});

test("four failures don't stop it, nor do the Mac's that pass here", async () => {
  // Nine failures on the Mac in all, which pass in their retry here.
  const on = mac({
    "webkit-1of2": { failed: names("webkit", 1, 4) },
    "webkit-2of2": { failed: names("webkit", 5, 5) },
  });
  const here = {
    "webkit-1of2-again": { ran: names("webkit", 1, 4) },
    "webkit-2of2-again": { ran: names("webkit", 5, 5) },
    "firefox-1of3": { failed: names("firefox", 1, 4) },
    "firefox-2of3": { flaky: names("firefox", 5, 5) },
  };
  const { ok, stopped, failed, chunks } = await run(fullChunks(), { on, here });
  assert.deepEqual([ok, stopped], [false, false]);
  assert.deepEqual(failed, names("firefox", 1, 4));
  assert.ok(chunks.every((c) => c.state === "done"));
});

test("the Mac's failures that fail here too stop it; those that passed don't count", async () => {
  const on = mac({
    "webkit-1of2": { failed: names("webkit", 1, 8) },
    "webkit-2of2": { hang: true },
  });
  const here = {
    "webkit-1of2-again": {
      failed: names("webkit", 4, 5),
      ran: names("webkit", 1, 3),
      hang: true,
    },
  };
  const { stopped, failed, started } = await run(fullChunks(), { on, here });
  assert.equal(stopped, true);
  assert.deepEqual(failed, names("webkit", 4, 5));
  assert.ok(started.includes("stopped webkit-1of2-again"));
});

test("the Mac's failure counts as passed only if that very test passed here", async () => {
  const here = {
    // It exits 0, but didn't run the first and skipped the third. The fourth
    // only has the same name as the second, which passed.
    "webkit-1of2-again": {
      ran: names("webkit", 2, 1),
      skipped: names("webkit", 3, 1),
    },
  };
  const on = mac({
    "webkit-1of2": {
      failed: [
        ...names("webkit", 1, 3),
        { ...asTest(names("webkit", 2, 1)[0]), id: "another" },
      ],
    },
  });
  const { ok, stopped, failed, chunks } = await run(fullChunks(), { on, here });
  assert.deepEqual([ok, stopped], [false, false]);
  const [one, two, three] = names("webkit", 1, 3);
  assert.deepEqual(failed, [one, two, three]);
  const { flaky } = JSON.parse(chunks[0].report);
  assert.deepEqual(
    flaky.map((t) => t.id),
    [`id ${two}`],
  );
});

test("a passing retry doesn't make up for an error outside the tests", async () => {
  const failed = names("webkit", 1, 1);
  const on = mac({ "webkit-1of2": { failed, errors: 1 } });
  const here = { "webkit-1of2-again": { ran: failed } };
  assert.equal((await run(fullChunks(), { on, here })).ok, false);
});

test("a passing retry doesn't make up for a run that crashed on the Mac", async () => {
  const failed = names("webkit", 1, 1);
  const here = { "webkit-1of2-again": { ran: failed } };
  // 137: ended by SIGKILL; -1 stands for a signal, which has no exit code.
  for (const [code, ok] of [
    [1, true],
    [137, false],
    [-1, false],
  ]) {
    const on = mac({ "webkit-1of2": { failed, code } });
    assert.equal((await run(fullChunks(), { on, here })).ok, ok);
  }
});

test("tests with the same name count as several failures", async () => {
  const [name] = names("webkit", 1, 1);
  const failed = [1, 2, 3, 4, 5].map((id) => ({ ...asTest(name), id }));
  const on = mac({ "webkit-1of2": { failed, hang: true } });
  const outcome = await run(fullChunks(), { on, retries: "0" });
  assert.equal(outcome.stopped, true);
  assert.equal(outcome.failed.length, 5);
});

test(
  "a Mac that stays connected but stops answering never holds up the check",
  { timeout: 60_000 },
  async () => {
    // The real Session, with a process that answers up to a point and, like
    // a hung ssh, ignores being asked to end.
    const silentAfter = (answers) =>
      new Session(
        { host: "nowhere", dir: "~/x" },
        "~/x/run",
        spawn(process.execPath, [
          "-e",
          `process.on("SIGTERM", () => {});
           setInterval(() => {}, 1000);
           const answers = ${JSON.stringify(answers)};
           require("node:readline").createInterface({ input: process.stdin })
             .on("line", (line) => {
               const { type, id } = JSON.parse(line);
               if (answers[type]) console.log(JSON.stringify({ ...answers[type], id }));
             });`,
        ]),
        () => {},
        500,
      );
    const here = Object.fromEntries(fullChunks().map(({ id }) => [id, {}]));
    const free = { type: "free", free: 8, spare: 12, memory: 16 };
    const started = { type: "started", workers: 8000, free: 8 };
    for (const answers of [
      {}, // not even measuring
      { measure: free }, // not starting a chunk
      { measure: free, run: started }, // late with it, and not stopping it
    ]) {
      const on = silentAfter(answers);
      const { ok, chunks, macNote } = await run(fullChunks(), {
        ...{ on, here, startUp: 1 },
      });
      assert.equal(ok, true);
      assert.ok(chunks.every((c) => c.machine === "linux"));
      assert.equal(macNote, "Mac stopped answering");
      while (!on.child.signalCode) await tick();
      assert.equal(on.child.signalCode, "SIGKILL");
      assert.equal(on.alive, false);
    }
  },
);

test("a Mac with more failures than can run again here stops both at once", async () => {
  const on = mac({
    "webkit-1of2": {
      ...{ failed: names("webkit", 10, 11), hang: true },
      once: "start firefox-1of3",
    },
  });
  const here = { "firefox-1of3": { hang: true } };
  const { ok, stopped, failed, started } = await run(fullChunks(), {
    ...{ on, here },
  });
  assert.deepEqual([ok, stopped], [false, true]);
  assert.deepEqual(failed, names("webkit", 10, 11));
  assert.deepEqual(on.took, ["webkit-1of2"]);
  assert.deepEqual(started, ["start firefox-1of3", "stopped firefox-1of3"]);
});

test("the Mac's failures count once their retry here ends without a report", async () => {
  const on = mac({
    "webkit-1of2": { failed: names("webkit", 1, 5) },
    "webkit-2of2": { hang: true },
  });
  const here = { "webkit-1of2-again": { crash: true } };
  const { ok, stopped, failed, chunks } = await run(fullChunks(), { on, here });
  assert.deepEqual([ok, stopped], [false, true]);
  assert.deepEqual(failed, names("webkit", 1, 5));
  assert.ok(chunks.some((c) => c.state === "queued"));
});

test("copying from the Mac ends by itself, whatever ssh does", async () => {
  const into = path.join(dir, "copied");
  mkdirSync(into);
  writeFileSync(path.join(dir, "trace"), "trace");
  const ssh = (script) =>
    spawn("sh", ["-c", script], {
      cwd: dir,
      stdio: ["ignore", "pipe", "ignore"],
    });
  for (const [script, limit] of [
    // Everything sent, but the connection stays open; and nothing sent.
    ["tar cf - trace; exec sleep 60", 10_000],
    ["exec sleep 60", 200],
  ]) {
    const child = ssh(script);
    const ended = new Promise((resolve) => child.on("exit", resolve));
    await unpack(child, into, limit);
    await ended;
    assert.equal(child.signalCode, "SIGKILL");
  }
  assert.equal(readFileSync(path.join(into, "trace"), "utf8"), "trace");
});

test("without ssh, the Mac can't be reached", async () => {
  const { PATH } = process.env;
  process.env.PATH = dir;
  try {
    const config = { host: "nowhere", dir: "~/x" };
    assert.match((await connect(config, {})).reason, /not reachable/);
  } finally {
    process.env.PATH = PATH;
  }
});

test("failures on a Mac that drops out don't count: the chunk runs here", async () => {
  const on = mac({
    "webkit-1of2": {
      ...{ failed: names("webkit", 1, 10), lost: true },
      once: "start firefox-1of3",
    },
  });
  const here = Object.fromEntries(fullChunks().map(({ id }) => [id, {}]));
  const { ok, stopped, failed, started } = await run(fullChunks(), {
    ...{ on, here, retries: "1" },
  });
  assert.deepEqual([ok, stopped, failed], [true, false, []]);
  assert.ok(started.includes("start webkit-1of2"));
});

test("a Mac short of memory takes no chunk, and the check says why", async () => {
  const on = mac({}, { free: 8, spare: 1.2, memory: 5.2 });
  const here = Object.fromEntries(fullChunks().map(({ id }) => [id, {}]));
  const { ok, chunks, macNote } = await run(fullChunks(), { on, here });
  assert.equal(ok, true);
  assert.deepEqual(on.took, []);
  assert.ok(chunks.every((c) => c.machine === "linux"));
  assert.equal(macNote, "Mac short of memory (5.2 GB free)");
});

test("with memory for 2 to 4 workers, the Mac takes only WebKit", async () => {
  const on = mac({}, { free: 8, spare: 3.5, memory: 7.5 });
  const here = Object.fromEntries(fullChunks().map(({ id }) => [id, {}]));
  const { ok, chunks } = await run(fullChunks(), { on, here });
  assert.equal(ok, true);
  assert.ok(on.took.length > 0);
  assert.ok(on.took.every((id) => id.startsWith("webkit")));
  assert.ok(
    chunks.every((c) => c.project === "webkit" || c.machine === "linux"),
  );
});

test("a Mac whose memory can't be read takes no chunk", async () => {
  const on = mac({}, { free: 8, spare: 0, memory: 0, unknown: true });
  const here = Object.fromEntries(fullChunks().map(({ id }) => [id, {}]));
  const { ok, chunks, macNote } = await run(fullChunks(), { on, here });
  assert.equal(ok, true);
  assert.deepEqual(on.took, []);
  assert.ok(chunks.every((c) => c.machine === "linux"));
  assert.equal(macNote, "can't read the Mac's free memory");
});

test("a chunk stopped for memory runs here, each test once, and the Mac takes nothing more", async () => {
  const reason = "Mac short of memory (system memory pressure warning)";
  const on = mac({
    "webkit-1of2": { short: reason, once: "start firefox-1of3" },
  });
  // Each chunk runs tests of its own, as the listing has them.
  const own = ({ id, project }) => `[${project}] ${id} › t`;
  const here = Object.fromEntries(
    fullChunks().map((c) => [c.id, { ran: [own(c)] }]),
  );
  const { ok, chunks, macNote } = await run(fullChunks(), { on, here });
  assert.equal(ok, true);
  assert.deepEqual(on.took, ["webkit-1of2"]);
  assert.ok(chunks.every((c) => c.state === "done" && c.machine === "linux"));
  assert.equal(macNote, `${reason}, at WebKit 1/2, which ran here`);
  const entries = chunks.map((c) => JSON.parse(c.report));
  assert.ok(entries.every((e) => e.machine === "linux"));
  assert.deepEqual(
    account(
      fullChunks().map((c) => asTest(own(c))),
      entries,
    ),
    [],
  );
});

// ── Accounting for every test the checkout has (scripts/test-accounting.mjs).

/** Tests as the listing has them: `count` in each browser of each spec. */
const listing = (specs, count = 2) =>
  ["chromium", "firefox", "webkit"].flatMap((project) =>
    specs.flatMap((spec) =>
      Array.from({ length: count }, (_, i) => ({
        id: `${project} ${spec} ${i}`,
        project,
        spec,
        at: { file: spec, line: i + 1 },
        name: `[${project}] ${path.basename(spec)}:${i + 1} › t${i}`,
      })),
    ),
  );
/** A reporter line from `machine` for these tests, all passed. */
const ranOn = (machine, tests, { skipped = [], failed = [] } = {}) => ({
  machine,
  ran: tests.map((t) => ({ ...t, skipped: skipped.includes(t) })),
  passed: tests
    .filter((t) => !skipped.includes(t) && !failed.includes(t))
    .map((t) => t.id),
  failed: tests.filter((t) => failed.includes(t)),
  flaky: [],
  slowest: [],
});
const spec = "tests/browser/a.spec.ts";

test("every test the checkout has must run once, on either machine, and pass", () => {
  const expected = listing([spec], 4);
  const [chromium, firefox, webkit] = [0, 4, 8].map((at) =>
    expected.slice(at, at + 4),
  );
  // WebKit in two shards, one on each machine; Chromium on the Mac.
  const all = [
    ranOn("mac", webkit.slice(0, 2)),
    ranOn("linux", webkit.slice(2)),
    ranOn("mac", chromium, { skipped: [chromium[3]] }),
    ranOn("linux", firefox),
  ];
  assert.deepEqual(account(expected, all), []);

  // 1. The Mac's copy lacks a test: its chunk accounts for all it has.
  const missing = [ranOn("mac", webkit.slice(0, 1)), ...all.slice(1)];
  assert.deepEqual(account(expected, missing), [
    `WebKit, didn't run (1):\n  ${webkit[1].name}`,
  ]);
  // 2. The two machines split WebKit differently: one test runs on both,
  // another on neither.
  const shifted = [
    ranOn("mac", webkit.slice(0, 3)),
    ranOn("linux", webkit.slice(2, 3)),
    ...all.slice(2),
  ];
  assert.deepEqual(account(expected, shifted), [
    `WebKit, ran more than once (1):\n  ${webkit[2].name}`,
    `WebKit, didn't run (1):\n  ${webkit[3].name}`,
  ]);
  // 3. A test the checkout doesn't have, such as one from an older copy.
  const stranger = { ...webkit[0], id: "older", name: "[webkit] old › t" };
  const extra = [
    ranOn("mac", [...webkit.slice(0, 2), stranger]),
    ...all.slice(1),
  ];
  assert.deepEqual(account(expected, extra), [
    `WebKit, ran but the checkout doesn't have them (1):\n  ${stranger.name}`,
  ]);
  // 5. An empty shard: Playwright exits 0 with nothing to run.
  const empty = [ranOn("mac", []), ...all.slice(1)];
  assert.match(account(expected, empty).join("\n"), /WebKit, didn't run \(2\)/);
  // A test that ran but didn't pass, whatever the exit code said.
  const broken = [
    ranOn("mac", webkit.slice(0, 2), { failed: [webkit[0]] }),
    ...all.slice(1),
  ];
  assert.deepEqual(account(expected, broken), [
    `WebKit, ran but didn't pass (1):\n  ${webkit[0].name}`,
  ]);
  // Each browser must execute some: skipping every one isn't a run.
  const skipped = [
    ranOn("linux", firefox, { skipped: firefox }),
    ...all.slice(0, 3),
  ];
  assert.deepEqual(account(expected, skipped), [
    "Firefox: no tests were executed",
  ]);
  // Ten names at most for each problem in each browser, then a count.
  const many = listing([spec], 13);
  const [text] = account(many, [
    ranOn(
      "linux",
      many.filter((t) => t.project !== "webkit"),
    ),
  ]).filter((t) => t.startsWith("WebKit, didn't"));
  assert.equal(text.split("\n").length, 12);
  assert.match(text, /^WebKit, didn't run \(13\):\n/);
  assert.match(text, /\n {2}and 3 more$/);
});

test("the quick check accounts for every test of every named spec", () => {
  // 6. One test of a named spec is missing in one browser.
  const specs = [spec, "tests/browser/b.spec.ts"];
  const expected = listing(specs);
  const ran = (tests) => [ranOn("linux", tests)];
  assert.deepEqual(account(expected, ran(expected), specs), []);
  const last = expected.at(-1);
  assert.deepEqual(account(expected, ran(expected.slice(0, -1)), specs), [
    `WebKit, didn't run (1):\n  ${last.name}`,
  ]);
  // A named spec with none executed in one browser.
  const none = expected.filter(
    (t) => t.project !== "firefox" || t.spec !== spec,
  );
  assert.match(
    account(expected, ran(none), specs).at(-1),
    /^Firefox: no tests were executed for tests\/browser\/a\.spec\.ts$/,
  );
});

test("a Mac failure counts as passed only once that very test passed here", async () => {
  // Through share(): its reports, then the accounting.
  const [one, two] = names("webkit", 1, 2);
  const expected = [asTest("[x] ok"), asTest(one), asTest(two)].map((t) => ({
    ...t,
    project: "webkit",
  }));
  const check = async (passedHere) => {
    const on = mac({
      "webkit-1of2": { failed: [asTest(one), asTest(two)] },
    });
    const here = { "webkit-1of2-again": { ran: passedHere } };
    const chunks = fullChunks().slice(0, 1);
    const outcome = await run(chunks, { on, here });
    const entries = outcome.chunks
      .filter((c) => c.report)
      .map((c) => JSON.parse(c.report));
    return { ok: outcome.ok, problems: account(expected, entries) };
  };
  // 7. Both passed in their retry here: passed.
  const cleared = await check([one, two]);
  assert.equal(cleared.ok, true);
  assert.deepEqual(
    cleared.problems.filter((p) => p.startsWith("WebKit")),
    [],
  );
  // 4. Only the first did: the second's failure stands, here as well.
  const one_only = await check([one]);
  assert.equal(one_only.ok, false);
  assert.deepEqual(
    one_only.problems.filter((p) => p.startsWith("WebKit")),
    [`WebKit, ran but didn't pass (1):\n  ${two}`],
  );
});

test("a check fails unless every listed test ran, and the code stayed the same", () => {
  // scripts/run-check.mjs in a checkout of its own, with stand-ins for
  // everything it starts: the listing writes `planned.list`, a run appends
  // `planned.report`.
  const checkout = path.join(dir, "checkout");
  const bin = path.join(dir, "steps");
  const result = path.join(dir, "result.json");
  const planned = path.join(dir, "planned");
  mkdirSync(checkout);
  mkdirSync(bin);
  const git = (...args) =>
    spawnSync("git", args, { cwd: checkout, encoding: "utf8" });
  git("init", "-q");
  writeFileSync(path.join(checkout, "code.js"), "1\n");
  for (const name of ["npm", "node", "npx"])
    writeFileSync(
      path.join(bin, name),
      `#!/bin/sh
[ -n "$CHANGE" ] && [ "$1" = test ] && echo 2 > code.js
[ "$1" = playwright ] || exit 0
if [ -n "$FADEN_CHECK_LIST" ]; then
  # Listed as the tests run: with the report's variable, as a test file
  # could read it.
  [ -n "$FADEN_CHECK_REPORT" ] || exit 1
  [ -f '${planned}.list' ] || exit 1
  cat '${planned}.list' > "$FADEN_CHECK_LIST"
else
  cat '${planned}.report' >> "$FADEN_CHECK_REPORT"
fi
`,
      { mode: 0o755 },
    );
  const specs = ["goals", "settings"].map((n) => `tests/browser/${n}.spec.ts`);
  const expected = listing(specs, 1);
  const check = (
    args,
    { ran = expected, list = expected, skip = [], env = {} } = {},
  ) => {
    writeFileSync(
      `${planned}.report`,
      JSON.stringify(ranOn(undefined, ran, { skipped: skip })) + "\n",
    );
    rmSync(`${planned}.list`, { force: true });
    if (list) writeFileSync(`${planned}.list`, JSON.stringify(list));
    rmSync(result, { force: true });
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [path.join(root, "scripts/run-check.mjs"), ...args],
      {
        cwd: checkout,
        encoding: "utf8",
        env: {
          ...process.env,
          ...env,
          PATH: bin + path.delimiter + process.env.PATH,
          FADEN_MAC: "off",
          FADEN_CHECK_RESULT: result,
        },
      },
    );
    // Whether it's a pass is for the supervisor to say, but a run that
    // failed never looks like one.
    assert.doesNotMatch(stdout, /checks passed/);
    assert.equal(stderr, "");
    const { complete } = JSON.parse(readFileSync(result, "utf8"));
    return { status, stdout, complete };
  };
  const quick = ["--quick", ...specs];
  for (const args of [quick, [], ["--quick"]]) {
    const { status, complete, stdout } = check(args);
    assert.deepEqual([status, complete], [0, true], stdout);
    if (args.length !== 1)
      assert.match(stdout, /Tests run: Chromium 2, Firefox 2, WebKit 2\n/);
  }
  // Skipped tests are named in their browser, and don't count as run.
  const skipped = expected.filter((t) => t.project === "webkit");
  writeFileSync(`${planned}.list`, JSON.stringify(expected));
  const { stdout: summary } = check([], { skip: skipped });
  assert.match(summary, /Tests run: Chromium 2, Firefox 2, WebKit 0\n/);
  assert.match(
    summary,
    /Skipped in WebKit: goals\.spec\.ts:1 › t0; settings\.spec\.ts:1 › t0\n/,
  );
  assert.match(summary, /WebKit: no tests were executed/);
  for (const [args, options, why] of [
    // The listing knows of a test that no run reported.
    [
      [],
      { ran: expected.slice(1) },
      /Chromium, didn't run \(1\):\n {2}\[chromium\] goals/,
    ],
    [
      quick,
      { ran: expected.slice(0, -1) },
      /WebKit, didn't run \(1\):\n {2}\[webkit\] settings/,
    ],
    // No listing, no pass.
    [
      [],
      { list: null },
      /The browser tests the checkout has couldn't be listed/,
    ],
    // 8. The code changed while it ran (here, during the unit tests).
    [["--change"], {}, /The code changed while the check ran/],
  ]) {
    const { status, stdout, complete } = check(
      args[0] === "--change" ? [] : args,
      { ...options, env: args[0] === "--change" ? { CHANGE: "1" } : {} },
    );
    assert.deepEqual([status, complete], [1, false], stdout);
    assert.match(stdout, why);
    git("checkout", "--", ".");
    rmSync(path.join(checkout, "code.js"), { force: true });
    writeFileSync(path.join(checkout, "code.js"), "1\n");
  }
});

test("Playwright lists what the checkout has, and the reporter what ran", () => {
  // Real Playwright, without any browser.
  const project = path.join(dir, "project");
  const report = path.join(dir, "report.jsonl");
  const list = path.join(dir, "list.json");
  mkdirSync(project);
  symlinkSync(
    path.join(root, "node_modules"),
    path.join(project, "node_modules"),
  );
  writeFileSync(
    path.join(project, "a.spec.js"),
    `const { test } = require("@playwright/test");
     test.skip("skipped", () => {});
     test("skips itself", () => test.skip());
     for (const group of ["one", "two"])
       test.describe(group, () => same());
     function same() { test("same", () => {}); }
     for (let i = 1; i <= 2; i++)
       test("flaky " + i, ({}, info) => { if (!info.retry) throw new Error("once"); });
     for (let i = 1; i <= 3; i++)
       test("broken " + i, () => { throw new Error("always"); });`,
  );
  const playwright = (args, env, cwd = project) =>
    spawnSync(
      process.execPath,
      [
        path.join(root, "node_modules/@playwright/test/cli.js"),
        "test",
        ...args,
        `--reporter=list,${path.join(root, "scripts/check-reporter.mjs")}`,
      ],
      { cwd, encoding: "utf8", env: { ...process.env, ...env } },
    );
  const listed = playwright(["--list"], { FADEN_CHECK_LIST: list });
  assert.equal(listed.status, 0);
  const expected = JSON.parse(readFileSync(list, "utf8"));
  const { status, stdout } = playwright(
    ["--retries=1", "--workers=1", "--max-failures=2"],
    { FADEN_CHECK_REPORT: report, FADEN_CHECK_MACHINE: "linux" },
  );
  assert.equal(status, 1);
  const entry = JSON.parse(readFileSync(report, "utf8"));
  const { flaky, failed, ran, passed } = entry;
  assert.deepEqual(
    ran.filter((t) => t.skipped).map((t) => t.name.split(" › ")[1]),
    ["skipped", "skips itself"],
  );
  const same = ran.filter((t) => t.name.endsWith("same"));
  assert.equal(same[0].name, same[1].name);
  assert.notEqual(same[0].id, same[1].id);
  assert.equal(same[0].spec, "a.spec.js");
  assert.deepEqual(
    passed,
    [...same, ...flaky].map((t) => t.id),
  );
  assert.deepEqual([flaky.length, failed.length], [2, 2]);
  const printed = [...stdout.matchAll(/faden-check-failed: (.*)/g)];
  assert.deepEqual(
    printed.map(([, test]) => JSON.parse(test)),
    failed.map(({ id, name }) => ({ id, name })),
  );
  // It stopped after two failures: the listing knows of the third.
  assert.equal(expected.length, 9);
  assert.equal(ran.length, 8);
  assert.match(
    account(expected, [entry]).join("\n"),
    /didn't run \(1\):\n {2}\[\] a\.spec\.js:\d+ › broken 3/,
  );

  // A copy that lacks a spec file (as the Mac's might), run in two shards
  // with this checkout: each shard accounts for all it has, yet a test the
  // checkout has never runs.
  const copy = path.join(dir, "copy");
  mkdirSync(copy);
  symlinkSync(path.join(root, "node_modules"), path.join(copy, "node_modules"));
  for (const folder of [project, copy])
    for (const name of ["b", "c", "d"].filter(
      (n) => folder === project || n !== "c",
    ))
      writeFileSync(
        path.join(folder, `${name}.spec.js`),
        `const { test } = require("@playwright/test");
         for (let i = 1; i <= 3; i++) test("${name} " + i, () => {});`,
      );
  rmSync(path.join(project, "a.spec.js"));
  rmSync(list);
  playwright(["--list"], { FADEN_CHECK_LIST: list });
  const shards = [
    [copy, "1/2"],
    [project, "2/2"],
  ].map(([folder, shard]) => {
    const file = path.join(dir, `shard-${shard[0]}.jsonl`);
    const shardRun = playwright(
      ["--workers=1", "--fully-parallel", `--shard=${shard}`],
      { FADEN_CHECK_REPORT: file },
      folder,
    );
    assert.equal(shardRun.status, 0);
    return JSON.parse(readFileSync(file, "utf8"));
  });
  const problems = account(JSON.parse(readFileSync(list, "utf8")), shards);
  assert.match(
    problems.join("\n"),
    /, didn't run \(\d+\):\n {2}\[\] [bcd]\.spec\.js/,
  );
});

test("snapshots keep untracked files out of the repository", () => {
  const repo = path.join(dir, "snapshots");
  mkdirSync(repo);
  const git = (args, env = {}) =>
    spawnSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, ...env },
    });
  git(["init", "-q"]);
  writeFileSync(path.join(repo, "tracked"), "1\n");
  git(["add", "tracked"]);
  git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "t"]);
  writeFileSync(path.join(repo, "note"), "a private note\n");
  const blob = git(["hash-object", "note"]).stdout.trim();
  const here = process.cwd();
  process.chdir(repo);
  let code;
  try {
    code = snapshots();
    const tree = code.take();
    assert.match(tree, /^[0-9a-f]{40}$/);
    // The Mac's copy has it, read through the snapshots' own folder.
    const files = git(["ls-tree", "--name-only", tree], code.env).stdout;
    assert.deepEqual(files.trim().split("\n"), ["note", "tracked"]);
    // The repository never had it.
    assert.notEqual(git(["cat-file", "-e", blob]).status, 0);
    assert.notEqual(git(["cat-file", "-e", tree]).status, 0);
    // The same code, the same tree; another, another.
    assert.equal(code.take(), tree);
    writeFileSync(path.join(repo, "tracked"), "2\n");
    assert.notEqual(code.take(), tree);
    code.remove();
    assert.equal(existsSync(code.env.GIT_OBJECT_DIRECTORY), false);
    assert.equal(git(["status", "--short"]).stdout, " M tracked\n?? note\n");
  } finally {
    process.chdir(here);
  }
});

test("a snapshot sees a file changed twice in one second", () => {
  const repo = path.join(dir, "snapshots-second");
  mkdirSync(repo);
  const git = (...args) =>
    spawnSync("git", args, { cwd: repo, encoding: "utf8" }).stdout;
  const file = path.join(repo, "tracked");
  // Everything happens in this second, and the snapshot is taken later.
  const second = Math.floor(Date.now() / 1000) - 10;
  const write = (text) => {
    writeFileSync(file, text);
    utimesSync(file, second, second);
  };
  git("init", "-q");
  // The one time that can't be set.
  git("config", "core.trustctime", "false");
  write("1\n");
  git("add", "tracked");
  utimesSync(path.join(repo, ".git/index"), second, second);
  write("2\n");
  const here = process.cwd();
  process.chdir(repo);
  try {
    const code = snapshots();
    const tree = code.take();
    const blob = git("hash-object", "tracked").trim();
    const listed = spawnSync("git", ["ls-tree", tree], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, ...code.env },
    }).stdout;
    code.remove();
    assert.match(listed, new RegExp(`blob ${blob}\\ttracked`));
  } finally {
    process.chdir(here);
  }
});

/** A Playwright project of its own in `folder`, with the check reporter. */
function toyProject(folder, specs) {
  mkdirSync(path.join(folder, "scripts"), { recursive: true });
  symlinkSync(
    path.join(root, "node_modules"),
    path.join(folder, "node_modules"),
  );
  symlinkSync(
    path.join(root, "scripts/check-reporter.mjs"),
    path.join(folder, "scripts/check-reporter.mjs"),
  );
  writeFileSync(
    path.join(folder, "pw.config.js"),
    `module.exports = { projects: [{ name: "chromium" }, { name: "firefox" }, { name: "webkit" }] };`,
  );
  for (const [name, text] of Object.entries(specs))
    writeFileSync(
      path.join(folder, `${name}.spec.js`),
      `const { test } = require("@playwright/test");\n${text}`,
    );
  // The real npx, not this file's stand-in.
  const PATH = process.env.PATH.split(path.delimiter)
    .filter((p) => p !== path.join(dir, "bin"))
    .join(path.delimiter);
  return { PATH };
}

test("the listing sees the environment the tests run in", async () => {
  const folder = path.join(dir, "environment");
  const { PATH } = toyProject(folder, {
    a: `if (process.env.FADEN_CHECK_REPORT)
          test("only with a report", () => {});
        test("always", () => {});`,
  });
  const report = path.join(dir, "environment.jsonl");
  const args = ["playwright", "test", "--config", "pw.config.js"];
  const here = process.cwd();
  process.chdir(folder);
  try {
    // As the check runs them, with or without a Mac.
    for (const env of [
      { ...process.env, FADEN_CHECK_REPORT: report },
      runEnv(report, "linux"),
    ]) {
      const listed = await listTests(args, { ...env, PATH }, folder);
      assert.equal(listed.tests.length, 6);
      rmSync(report, { force: true });
      const reporter = "--reporter=./scripts/check-reporter.mjs";
      const ran = spawnSync("npx", [...args, reporter], {
        cwd: folder,
        env: { ...env, PATH },
        encoding: "utf8",
      });
      assert.equal(ran.status, 0, ran.stdout);
      const entry = JSON.parse(readFileSync(report, "utf8"));
      assert.equal(entry.ran.length, 6);
      assert.deepEqual(account(listed.tests, [entry]), []);
    }
    // Listed without it, the tests that ran wouldn't match.
    const { FADEN_CHECK_REPORT, ...without } = process.env;
    void FADEN_CHECK_REPORT;
    const bare = await listTests(args, { ...without, PATH }, folder);
    assert.equal(bare.tests.length, 3);
  } finally {
    process.chdir(here);
  }
});

test("a test that fails, then skips itself on its retry, didn't pass", () => {
  const folder = path.join(dir, "skips-on-retry");
  const { PATH } = toyProject(folder, {
    a: `test("fails, then skips", ({}, info) => {
          if (!info.retry) throw new Error("fails");
          test.skip();
        });
        test("passes", () => {});`,
  });
  const report = path.join(dir, "skips-on-retry.jsonl");
  const ran = spawnSync(
    "npx",
    [
      ...["playwright", "test", "--config", "pw.config.js", "--project=webkit"],
      ...["--retries=1", "--reporter=./scripts/check-reporter.mjs"],
    ],
    {
      cwd: folder,
      encoding: "utf8",
      env: { ...process.env, PATH, FADEN_CHECK_REPORT: report },
    },
  );
  // Playwright itself calls it flaky and exits 0.
  assert.equal(ran.status, 0, ran.stdout);
  const entry = JSON.parse(readFileSync(report, "utf8"));
  const [failing, passing] = entry.ran;
  assert.deepEqual(
    [failing.name.split(" › ")[1], failing.skipped],
    ["fails, then skips", false],
  );
  assert.deepEqual(entry.passed, [passing.id]);
  assert.deepEqual(
    entry.failed.map((t) => t.id),
    [failing.id],
  );
  assert.deepEqual(entry.flaky, []);
  const expected = entry.ran.map((t) => ({ ...t, project: "webkit" }));
  assert.match(
    account(expected, [entry]).join("\n"),
    /WebKit, ran but didn't pass \(1\):\n {2}\[webkit\] a\.spec\.js:\d+ › fails, then skips/,
  );
});
