// Copies of the workspace a restore replaced, one file each under
// before-restore/ in the data folder, named by the copy's id (chosen by the
// app: when it was made, then a UUID). A copy is saved as <id>.pending.json
// and renamed to <id>.json once its restore has taken effect. A pending
// copy is not listed, counted or removed; one still pending after an hour
// is listed and counted like a kept one. Nothing removes a copy for being
// pending. See RestoreCopies in src/historyStorage.ts.
import { readFile, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { atomicWrite } from "../server/storage.js";

export const RESTORE_COPIES_KEPT = 3;
export const RESTORE_PENDING_MS = 60 * 60_000;
const COPY_LIMIT = 500_000_000;
const ID =
  /^[0-9a-z]{9,12}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const titles = (workspace) =>
  Array.isArray(workspace?.docs)
    ? workspace.docs.map((d) => String(d?.title ?? ""))
    : [];

export class RestoreCopyFiles {
  constructor(directory) {
    this.directory = path.join(directory, "before-restore");
    this.queue = Promise.resolve();
  }
  serial(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }
  check(id) {
    if (typeof id !== "string" || !ID.test(id))
      throw new Error("Invalid restore copy.");
    return id;
  }
  file(id) {
    return path.join(this.directory, `${this.check(id)}.json`);
  }
  pendingFile(id) {
    return path.join(this.directory, `${this.check(id)}.pending.json`);
  }
  /** Ids of the copies whose files end in `suffix`, oldest first. */
  async ids(suffix = ".json") {
    const names = await readdir(this.directory).catch((e) => {
      if (e.code === "ENOENT") return [];
      throw e;
    });
    return names
      .filter((n) => n.endsWith(suffix))
      .map((n) => n.slice(0, -suffix.length))
      .filter((id) => ID.test(id))
      .sort();
  }
  /** Saves the copy as pending, replacing one with its id. */
  keep(copy) {
    return this.serial(async () => {
      const file = this.pendingFile(copy?.id);
      const text = JSON.stringify(copy);
      if (
        copy.version !== 1 ||
        typeof copy.savedAt !== "string" ||
        !copy.workspace ||
        typeof copy.workspace !== "object" ||
        Buffer.byteLength(text) > COPY_LIMIT
      )
        throw new Error("Invalid or oversized restore copy.");
      await atomicWrite(file, text);
    });
  }
  /** Its restore went ahead: the copy is listed and counts from now on. */
  markKept(id) {
    return this.serial(() => rename(this.pendingFile(id), this.file(id)));
  }
  /** Removes one copy: that of a restore that didn't go ahead. */
  discard(id) {
    return this.serial(async () => {
      await rm(this.pendingFile(id), { force: true });
      await rm(this.file(id), { force: true });
    });
  }
  /**
   * Counted copies, oldest first, with their files: kept ones, and pending
   * ones older than RESTORE_PENDING_MS (taken as kept).
   */
  async counted() {
    const copies = (await this.ids()).map((id) => [id, this.file(id)]);
    for (const id of await this.ids(".pending.json")) {
      const file = this.pendingFile(id);
      const { mtimeMs } = await stat(file).catch(() => ({ mtimeMs: NaN }));
      if (Date.now() - mtimeMs >= RESTORE_PENDING_MS) copies.push([id, file]);
    }
    return copies.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }
  /** Removes the oldest counted copies beyond RESTORE_COPIES_KEPT. */
  prune() {
    return this.serial(async () => {
      const copies = await this.counted();
      for (const [, file] of copies.slice(
        0,
        Math.max(0, copies.length - RESTORE_COPIES_KEPT),
      ))
        await rm(file, { force: true }).catch(() => {});
    });
  }
  /** Counted copies, newest first; a copy that can't be read is left out. */
  list() {
    return this.serial(async () => {
      const out = [];
      for (const [id, file] of (await this.counted()).reverse()) {
        const copy = await this.readFile(id, file).catch(() => null);
        if (copy)
          out.push({
            id: copy.id,
            savedAt: copy.savedAt,
            titles: titles(copy.workspace),
          });
      }
      return out;
    });
  }
  /** A copy by id, kept or pending (Undo reads one before it is kept). */
  read(id) {
    return this.serial(async () => {
      for (const file of [this.file(id), this.pendingFile(id)])
        try {
          return await this.readFile(id, file);
        } catch (e) {
          if (e.code !== "ENOENT") throw e;
        }
      return null;
    });
  }
  async readFile(id, file) {
    const copy = JSON.parse(await readFile(file, "utf8"));
    return copy?.id === id ? copy : null;
  }
}
