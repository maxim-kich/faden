// Runs one check, in its turn: see scripts/check.mjs.
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  checkDir,
  endRun,
  inScope,
  takeTurn,
  writeAtomically,
} from "./check-queue.mjs";
import { fromEnv } from "./old-names.mjs";
import { diskTempDir } from "./temp-dir.mjs";

/** The file that FADEN_CHECK_TESTS asks to write the tests that ran to, or
 *  null. Never one in the checkout, which would change what is checked, in
 *  the queue's folder `dir`, where replacing the lock would let two checks
 *  run at once, or one that git tracks anywhere. */
function testsFile(root, dir) {
  const tests = fromEnv("CHECK_TESTS");
  if (!tests) return null;
  const asked = path.resolve(root, tests);
  const file = existsSync(asked)
    ? realpathSync(asked)
    : path.join(realpathSync(path.dirname(asked)), path.basename(asked));
  const git = spawnSync(
    "git",
    [
      ...["--literal-pathspecs", "ls-files", "--error-unmatch", "--"],
      path.basename(file),
    ],
    {
      cwd: path.dirname(file),
      timeout: 10_000,
      // Those a git hook sets are about its own checkout.
      env: {
        ...process.env,
        ...{ GIT_DIR: undefined, GIT_WORK_TREE: undefined },
        GIT_INDEX_FILE: undefined,
      },
    },
  );
  mkdirSync(dir, { recursive: true });
  const reserved = [root, dir].some((folder) =>
    file.startsWith(realpathSync(folder) + path.sep),
  );
  if (reserved || git.status === 0)
    throw new Error(
      `FADEN_CHECK_TESTS must be outside the checkout and the queue's folder, and not a file git tracks: ${file}`,
    );
  return file;
}

/**
 * Runs `command` (Node arguments) as a check of `root`, in its turn; others
 * that wait for it are told its `name`. Resolves with the exit code. The
 * command writes its result to the file FADEN_CHECK_RESULT names; without a
 * complete one, it isn't a pass.
 */
export async function check({ root, name, command, dir = checkDir() }) {
  const tests = testsFile(root, dir);
  const stop = new AbortController();
  let signalled = 0;
  let child;
  let turn;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.on(signal, () => {
      signalled ||= 128 + os.constants.signals[signal];
      stop.abort();
      child?.kill(signal);
      // Waited for, and reported, below.
      if (turn && child) endRun(turn.id).catch(() => {});
    });

  turn = await takeTurn({
    dir,
    name,
    cwd: root,
    signal: stop.signal,
  });
  if (!turn) return signalled;
  const waited = turn.waited
    ? `Waited ${turn.waited.toFixed(0)} s for its turn.`
    : "";
  const started = Date.now();
  // Every step, and what it starts, keeps its temporary files on disk.
  const temp = diskTempDir();
  const env = { ...process.env, ...(temp && { TMPDIR: temp }) };
  const output = path.join(
    temp ?? os.tmpdir(),
    `faden-check-result-${turn.id}.json`,
  );
  let code = 1;
  if (!signalled)
    code = await new Promise((resolve) => {
      child = spawn(...inScope(turn.id, process.execPath, command), {
        cwd: root,
        // The channel tells the command when this process is gone.
        stdio: ["inherit", "inherit", "inherit", "ipc"],
        env: {
          ...env,
          // Kept from before the rename to Faden on purpose (check-queue.mjs).
          MARGIN_CHECK_RUN: turn.id,
          FADEN_CHECK_RESULT: output,
        },
      });
      child.on("error", () => resolve(1));
      child.on("close", (status) => resolve(status ?? 1));
    });
  // Nothing it started may still run when the next check starts.
  await endRun(turn.id);
  let result = null;
  try {
    result = JSON.parse(readFileSync(output, "utf8"));
    rmSync(output);
  } catch {}
  // Never through a link, whatever the file has become since.
  if (tests && result?.ran)
    writeAtomically(tests, result.ran.join("\n") + "\n");
  if (signalled) code = signalled;
  else if (code === 0 && result?.complete) console.log(`\n${result.passed}`);
  else if (code === 0) {
    console.log(
      "\nNot a pass, so it failed: it didn't report a complete result. Run it again.",
    );
    code = 1;
  }
  turn.leave();
  const seconds = ((Date.now() - started) / 1000).toFixed(0);
  console.log(`\nRan for ${seconds} s. ${waited}`.trimEnd());
  return code;
}
