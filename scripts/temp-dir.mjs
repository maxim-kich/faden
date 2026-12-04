import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";

/**
 * A temporary folder on disk for one check, removed when the process that
 * made it ends. One that is killed outright leaves it. /tmp is often in memory, small and shared: what every browser
 * writes there (profiles, saved writing, downloads, traces) takes memory
 * from the tests and, with several checks running, can fill it. /var/tmp is
 * on disk, and its path is short enough for the sockets browsers open in it.
 *
 * Null, leaving things as they are, elsewhere, when TMPDIR is already set
 * (someone chose it), or when /var/tmp can't be written to.
 */
export function diskTempDir({
  platform = process.platform,
  env = process.env,
  base = "/var/tmp",
} = {}) {
  if (platform !== "linux" || env.TMPDIR) return null;
  try {
    const dir = mkdtempSync(path.join(base, "faden-check-"));
    process.on("exit", () => {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      } catch {}
    });
    return dir;
  } catch {
    return null;
  }
}
