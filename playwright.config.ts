import { readFileSync } from "node:fs";
import os from "node:os";
import { defineConfig } from "@playwright/test";
import { fromEnv } from "./scripts/old-names.mjs";

// Workers load this file too: only the main process says a variable's new name.
const env = (name: string) =>
  fromEnv(
    name,
    process.env,
    process.env.TEST_WORKER_INDEX ? () => {} : console.warn,
  );
// Browser tests start their own Vite server on a port of their own, never
// reusing one that is already running: that may be another checkout's dev
// server, and the tests would then check the wrong code. A busy port fails
// loudly instead (set FADEN_TEST_PORT to pick another).
const port = Number(env("TEST_PORT")) || 5179;

/** Free memory in MB: what Linux reports as available, else Node's figure. */
function availableMB() {
  try {
    const line = readFileSync("/proc/meminfo", "utf8").match(
      /^MemAvailable:\s+(\d+) kB/m,
    );
    if (line) return Number(line[1]) / 1024;
  } catch {}
  return os.freemem() / 2 ** 20;
}
/**
 * One browser per worker. The tests are CPU-bound: past one worker per CPU
 * core (two hardware threads) they only slow each other down, and timing
 * tests start to fail. Each worker also needs about 0.9 GB of memory, so a
 * busy machine runs fewer. FADEN_TEST_WORKERS overrides both.
 */
function workers() {
  const set = Number(env("TEST_WORKERS"));
  if (set > 0) return set;
  const cores = Math.max(1, Math.floor(os.availableParallelism() / 2));
  const memory = Math.floor((availableMB() - 1024) / 900);
  return Math.max(1, Math.min(cores, memory));
}

export default defineConfig({
  testDir: "./tests/browser",
  // Every test can run on any worker, so the long spec files don't keep one
  // worker busy while the others wait.
  fullyParallel: true,
  workers: workers(),
  use: { baseURL: `http://127.0.0.1:${port}`, headless: true },
  webServer: {
    command: `npx vite --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    // No file watching or hot reload: see vite.config.ts.
    // No flags from this shell: each test turns on the ones it needs.
    env: { FADEN_TEST_SERVER: "1", FADEN_FLAGS: "" },
  },
  reporter: "list",
});
