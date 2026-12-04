// Automatic backups: the writing as one ordinary backup (what Back up
// downloads, and Restore reads), in backups/ in the data folder, so it can be
// found and restored without the app's database. Each is written under a new
// name, flushed, then renamed into place; the newest KEEP stay, and nothing
// else here is ever removed. A backup that fails costs nothing: the writing is
// saved by the app, whatever happens here.
import {
  open,
  readdir,
  readFile,
  rename,
  rm,
  mkdir,
  stat,
} from "node:fs/promises";
import path from "node:path";
const KEEP = 3;
// Backups already written carry this name. Never rename it;
// tests/kept-names.test.js pins it.
const NAME = /^faden-workspace-\d{8}-\d{6}-\d{3}\.json$/;
/** When a backup was written, from its name. */
const timeOf = (name) => {
  const [, y, mo, d, h, mi, s, ms] = name.match(
    /(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)-(\d{3})/,
  );
  return Date.UTC(y, mo - 1, d, h, mi, s, ms);
};
/** JSON text with every object's keys sorted. */
const canonical = (json) =>
  JSON.stringify(JSON.parse(json), (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, value[k]]),
        )
      : value,
  );
export class BackupFiles {
  constructor(directory) {
    this.directory = path.join(directory, "backups");
    this.queue = Promise.resolve();
  }
  /** Writes `json` as the newest backup, and returns its path; null if it
   *  is the newest already, or if `current()` says, once it is written,
   *  that it no longer is the writing (it is then removed again). */
  write(json, current = () => true) {
    if (typeof json !== "string" || !json.startsWith("{"))
      return Promise.reject(new Error("Invalid backup."));
    const run = this.queue.then(() => this.#write(json, current));
    this.queue = run.catch(() => {});
    return run;
  }
  async #write(json, current) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    // The same writing as the newest backup (opened, closed, nothing typed)
    // isn't written again, whatever order its fields come in.
    const newest = (await this.#names()).at(-1);
    if (newest) {
      const text = await readFile(path.join(this.directory, newest), "utf8")
        .then(canonical)
        .catch(() => null);
      if (text !== null && text === canonical(json)) return null;
    }
    // UTC to the millisecond, so names sort as they were written, whatever
    // the clocks do in autumn: faden-workspace-20261203-142301-123.json. Never
    // a name already taken: renaming onto it would replace that backup.
    let name, file;
    for (;;) {
      const time = new Date().toISOString().replace(/[-:]/g, "");
      name = `faden-workspace-${time.slice(0, 8)}-${time.slice(9, 15)}-${time.slice(16, 19)}.json`;
      file = path.join(this.directory, name);
      if (!(await stat(file).catch(() => null))) break;
      await new Promise((done) => setTimeout(done, 1));
    }
    const tmp = file + ".tmp";
    try {
      const handle = await open(tmp, "w", 0o600);
      try {
        await handle.writeFile(json);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(tmp, file);
    } catch (e) {
      // Its own unfinished copy, which nothing else names.
      await rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
    // Saved meanwhile in another way: this one would pass for newer.
    if (!current()) {
      await rm(file, { force: true });
      return null;
    }
    // The oldest go only once the new one is in place; never the new one,
    // even if the clock was put back since an older one was named.
    const others = (await this.#names()).filter((n) => n !== name);
    for (const old of others.slice(0, -(KEEP - 1)))
      await rm(path.join(this.directory, old), { force: true });
    return file;
  }
  /**
   * The writing in each backup written after `file` (workspace.json) last
   * changed, or in each if there is no `file`, newest first; those that
   * can't be read as JSON are left out. What a start with nothing in the
   * app's database may move: writing saved since in another way is never
   * passed over for older.
   */
  async newerThan(file) {
    const since =
      (await stat(file).catch(() => null))?.mtimeMs ?? Number.NEGATIVE_INFINITY;
    const found = [];
    for (const name of (await this.#names().catch(() => [])).reverse()) {
      if (timeOf(name) <= since) break;
      try {
        found.push(
          JSON.parse(await readFile(path.join(this.directory, name), "utf8")),
        );
      } catch {
        // Damaged: the ones before it.
      }
    }
    return found;
  }
  /** The backups, oldest first. */
  async #names() {
    return (await readdir(this.directory)).filter((n) => NAME.test(n)).sort();
  }
}
