import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
export async function atomicWrite(filename, content, mode = 0o600) {
  await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
  const tmp = filename + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(tmp, content, { mode, flag: "wx" });
    // Windows readers and antivirus can briefly lock the destination. Keep the
    // original intact and retry the atomic replacement; never unlink it first.
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(tmp, filename);
        break;
      } catch (error) {
        if (attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(error.code))
          throw error;
        await delay(10 * 3 ** attempt);
      }
    }
  } finally {
    await fs.unlink(tmp).catch(() => {});
  }
}
