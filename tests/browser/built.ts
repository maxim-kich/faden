// The built app, for tests that need the production build. The check builds
// it first; where no build exists (a checkout the check sent to a Mac, or a
// test run on its own), the first test to need one builds it.
import { expect } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

export const root = path.resolve(import.meta.dirname, "../..");
export const built = path.join(root, "dist");

export const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  );
/** The build writes sw.js last, so with sw.js in place the build is whole. */
export async function ensureBuilt() {
  if (await exists(path.join(built, "sw.js"))) return;
  // Other workers may need it at the same time: one builds, the others wait
  // for its sw.js.
  const lock = path.join(root, "node_modules", ".faden-offline-build");
  const mine = await mkdir(lock).then(
    () => true,
    () => false,
  );
  if (mine) {
    try {
      await promisify(execFile)(
        process.execPath,
        [
          path.join(root, "node_modules/vite/bin/vite.js"),
          "build",
          "--logLevel",
          "error",
        ],
        { cwd: root },
      );
    } finally {
      await rm(lock, { recursive: true, force: true });
    }
  }
  await expect
    .poll(() => exists(path.join(built, "sw.js")), { timeout: 170000 })
    .toBe(true);
}
