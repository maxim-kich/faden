// The desktop app's saved workspace and version history: workspace.json,
// and one file per history record under history/, named by the record's
// ref (a UUID chosen by the app, never by document ids or titles). See
// src/historyStorage.ts for how records and refs are used.
import {
  readFile,
  readdir,
  rm,
  access,
  copyFile,
  mkdir,
} from "node:fs/promises";
import path from "node:path";
import { atomicWrite } from "../server/storage.js";

export const WORKSPACE_LIMIT = 30_000_000;
export const HISTORY_LIMIT = 64_000_000;
const REF = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const record = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value);
const optionalString = (value) =>
  value === undefined || typeof value === "string";
const date = (value) =>
  typeof value === "string" && Number.isFinite(Date.parse(value));
/** The same shape the app accepts when it loads versions. */
export function validRevisions(value) {
  return (
    Array.isArray(value) &&
    value.every(
      (r) =>
        record(r) &&
        typeof r.markdown === "string" &&
        date(r.at) &&
        ["id", "name", "description"].every((k) => optionalString(r[k])) &&
        (r.captured === undefined || date(r.captured)),
    )
  );
}

export class HistoryFiles {
  constructor(directory) {
    this.directory = directory;
    this.workspaceFile = path.join(directory, "workspace.json");
    this.historyDir = path.join(directory, "history");
    /** Which document each record read or written here belongs to. */
    this.owners = new Map();
    /** The records the saved workspace names, once known. */
    this.named = null;
    /** Whether the saved workspace has a later format than this app's. */
    this.newer = false;
    /** The saved appearance mode, or null while nothing is saved. */
    this.mode = null;
    // One operation at a time, even across a renderer reload, so a commit
    // is checked and written against what is actually on disk.
    this.queue = Promise.resolve();
  }
  serial(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }
  /** Whether the window opens in dark. New writers start in light; saved
   *  writing without a light or dark mode follows the system. */
  startsDark(systemDark) {
    return this.mode === "dark" || (this.mode === "system" && systemDark);
  }
  file(ref) {
    if (typeof ref !== "string" || !REF.test(ref))
      throw new Error("Invalid version history reference.");
    return path.join(this.historyDir, `${ref}.json`);
  }
  /**
   * The workspace and every record it names, read together: no commit
   * lands in between. A record that can't be read comes back as
   * `{ error }`; a missing one as null.
   */
  read() {
    return this.serial(async () => {
      const workspace = await this.readWorkspace();
      const history = [];
      for (const ref of refsIn(workspace))
        history.push([
          ref,
          await this.readHistory(ref).catch((e) => ({ error: e.message })),
        ]);
      return { workspace, history };
    });
  }
  async readWorkspace() {
    try {
      const workspace = JSON.parse(await readFile(this.workspaceFile, "utf8"));
      this.named = refsIn(workspace);
      this.mode = modeIn(workspace);
      this.newer =
        record(workspace) &&
        typeof workspace.version === "number" &&
        workspace.version > 1;
      return workspace;
    } catch (e) {
      if (e.code === "ENOENT") {
        this.named = new Set();
        this.mode = null;
        this.newer = false;
        return null;
      }
      throw new Error(
        "The saved workspace cannot be read. Recover it from the application data folder before replacing it.",
      );
    }
  }
  /**
   * Copies an unreadable workspace.json and the history files into
   * unreadable-<time>/ in the data folder. Throws (so nothing is replaced)
   * if they can't be copied.
   */
  async setAsideUnreadable() {
    if (!(await exists(this.workspaceFile))) return;
    const folder = path.join(
      this.directory,
      `unreadable-${new Date().toISOString().replace(/[:.]/g, "-")}`,
    );
    await mkdir(path.join(folder, "history"), { recursive: true, mode: 0o700 });
    await copyFile(this.workspaceFile, path.join(folder, "workspace.json"));
    const names = await readdir(this.historyDir).catch((e) => {
      if (e.code === "ENOENT") return [];
      throw e;
    });
    for (const name of names)
      if (name.endsWith(".json"))
        await copyFile(
          path.join(this.historyDir, name),
          path.join(folder, "history", name),
        );
  }
  async readHistory(ref) {
    // Whatever was known about this record holds only if it reads back.
    this.owners.delete(ref);
    let json;
    try {
      json = await readFile(this.file(ref), "utf8");
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
    let value;
    try {
      value = JSON.parse(json);
    } catch {
      throw new Error(
        `A file's saved version history (history/${ref}.json in the application data folder) cannot be read.`,
      );
    }
    if (
      record(value) &&
      value.version === 1 &&
      typeof value.docId === "string" &&
      validRevisions(value.revisions)
    )
      this.owners.set(ref, value.docId);
    return value;
  }
  /**
   * Removes records the saved workspace doesn't name: left by a save that
   * stopped part way. Runs at startup, before the window opens; the app
   * runs once per data folder, so nothing else is writing them. Does
   * nothing unless workspace.json is there and is a workspace: a missing,
   * unreadable or damaged one may be put back, and its history with it.
   */
  reclaim() {
    return this.serial(async () => {
      let workspace;
      try {
        workspace = await this.readWorkspace();
      } catch {
        return;
      }
      if (!validWorkspace(workspace)) return;
      const named = this.named;
      let files;
      try {
        files = await readdir(this.historyDir);
      } catch {
        return;
      }
      for (const name of files) {
        const ref = name.endsWith(".json") ? name.slice(0, -5) : null;
        if (ref && REF.test(ref) && named.has(ref)) continue;
        if ((ref && REF.test(ref)) || name.endsWith(".tmp"))
          await rm(path.join(this.historyDir, name), { force: true }).catch(
            () => {},
          );
      }
    });
  }
  commit(commit) {
    return this.serial(() => this.write(commit));
  }
  /**
   * Checks everything first, then writes the new records, then the
   * workspace that names them, then removes the records it no longer
   * names. A record is never overwritten. Stopping at any point leaves a
   * saved workspace whose history is all there; a failed write removes the
   * records it had added.
   */
  async write({ workspace, put, remove } = {}) {
    const json = JSON.stringify(workspace);
    if (
      !record(workspace) ||
      workspace.version !== 1 ||
      !Array.isArray(workspace.docs) ||
      !Array.isArray(put) ||
      !Array.isArray(remove) ||
      Buffer.byteLength(json) > WORKSPACE_LIMIT
    )
      throw new Error("Invalid or oversized workspace.");
    const owner = new Map();
    for (const doc of workspace.docs) {
      if (!record(doc) || doc.revisions !== undefined)
        throw new Error("Invalid workspace.");
      if (doc.historyRef !== undefined) {
        this.file(doc.historyRef);
        if (owner.has(doc.historyRef))
          throw new Error("Invalid version history reference.");
        owner.set(doc.historyRef, doc.id);
      }
    }
    const writes = [];
    for (const entry of put) {
      const [ref, history] = Array.isArray(entry) ? entry : [];
      const file = this.file(ref);
      const text = JSON.stringify(history);
      if (
        writes.some((w) => w.ref === ref) ||
        !record(history) ||
        history.version !== 1 ||
        typeof history.docId !== "string" ||
        owner.get(ref) !== history.docId ||
        !validRevisions(history.revisions)
      )
        throw new Error("Invalid version history.");
      if (Buffer.byteLength(text) > HISTORY_LIMIT)
        throw new Error(
          "A file's version history is too large to save. Remove some named versions, or fork the file and remove older ones there.",
        );
      if (await exists(file))
        throw new Error("Invalid version history: it is already saved.");
      writes.push({ ref, file, text, docId: history.docId });
    }
    const added = new Set(writes.map((w) => w.ref));
    for (const ref of remove) this.file(ref);
    // Every record kept must be there and belong to the file naming it.
    for (const [ref, docId] of owner) {
      if (added.has(ref)) continue;
      if (!this.owners.has(ref) || !(await exists(this.file(ref))))
        await this.readHistory(ref).catch(() => {});
      if (this.owners.get(ref) !== docId)
        throw new Error(
          "Some saved version history is missing. Back up your writing and restore the backup to save it again.",
        );
    }
    if (!this.named) await this.readWorkspace().catch(() => {});
    // An older app (after going back a version) never replaces writing a
    // newer one saved, not even with a backup.
    if (this.newer)
      throw new Error(
        "This writing was saved by a newer version of Faden, so this version can't replace it. Update Faden and try again. Nothing has been changed.",
      );
    // A workspace.json that can't be read is set aside, with every history
    // file, before anything replaces it: it may still hold writing (the
    // recovery screen lets a backup replace it without a copy in the app).
    if (!this.named) await this.setAsideUnreadable();
    const previous = this.named ?? new Set();
    try {
      for (const w of writes) await atomicWrite(w.file, w.text);
      await atomicWrite(this.workspaceFile, json);
    } catch (e) {
      for (const w of writes) await rm(w.file, { force: true }).catch(() => {});
      throw e;
    }
    for (const w of writes) this.owners.set(w.ref, w.docId);
    this.named = new Set(owner.keys());
    this.mode = modeIn(workspace);
    for (const ref of new Set([...remove, ...previous]))
      if (!owner.has(ref)) {
        this.owners.delete(ref);
        await rm(this.file(ref), { force: true }).catch(() => {});
      }
  }
}

function refsIn(workspace) {
  return new Set(
    record(workspace) && Array.isArray(workspace.docs)
      ? workspace.docs
          .filter(
            (d) =>
              record(d) &&
              d.revisions === undefined &&
              typeof d.historyRef === "string" &&
              REF.test(d.historyRef),
          )
          .map((d) => d.historyRef)
      : [],
  );
}
/** A saved workspace's appearance mode; see sanitizeAppearance in
 *  src/appearance.ts for what one without a usable mode means. */
const modeIn = (workspace) => {
  const mode = workspace?.settings?.appearance?.mode;
  return ["light", "dark"].includes(mode) ? mode : "system";
};
/** Whether a file is there; anything but "not found" is an error. */
const exists = (file) =>
  access(file).then(
    () => true,
    (e) => {
      if (e.code === "ENOENT") return false;
      throw e;
    },
  );
/** A saved workspace in the shape the app writes: worth cleaning up after. */
const validWorkspace = (w) =>
  record(w) &&
  w.version === 1 &&
  Array.isArray(w.docs) &&
  w.docs.length > 0 &&
  w.docs.every((d) => record(d) && typeof d.id === "string" && d.id);
