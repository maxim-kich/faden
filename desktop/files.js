import { atomicWrite } from "../server/storage.js";
import {
  readFile,
  writeFile,
  rename,
  mkdir,
  readdir,
  lstat,
  realpath,
  unlink,
} from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import path from "node:path";
export const hashText = (text) =>
  createHash("sha256").update(text).digest("hex");
export class FileBroker {
  constructor(directory) {
    this.directory = directory;
    this.handles = {};
  }
  async load() {
    try {
      const data = JSON.parse(
        await readFile(path.join(this.directory, "file-handles.json"), "utf8"),
      );
      if (
        !data ||
        typeof data !== "object" ||
        Object.values(data).some(
          (p) => typeof p !== "string" || !path.isAbsolute(p),
        )
      )
        throw new Error();
      this.handles = data;
    } catch (e) {
      if (e.code !== "ENOENT")
        throw new Error("The selected-file registry is invalid.");
    }
  }
  async grant(filename, relativePath) {
    const canonical = await realpath(filename);
    const stat = await lstat(canonical);
    if (
      !stat.isFile() ||
      stat.size > 2_000_000 ||
      !/\.(md|markdown|txt)$/i.test(canonical)
    )
      throw new Error("Choose a Markdown or text file smaller than 2 MB.");
    let handle = Object.keys(this.handles).find(
      (h) => this.handles[h] === canonical,
    );
    if (!handle) {
      handle = randomUUID();
      this.handles[handle] = canonical;
      await atomicWrite(
        path.join(this.directory, "file-handles.json"),
        JSON.stringify(this.handles),
      );
    }
    const content = decodeMarkdown(await readFile(canonical));
    return {
      handle,
      name: path.basename(canonical),
      relativePath: relativePath || "",
      content,
      hash: hashText(content),
    };
  }
  async chooseDirectory(directory) {
    const files = [];
    let bytes = 0;
    const walk = async (current) => {
      for (const entry of await readdir(current, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
        const filename = path.join(current, entry.name);
        if (entry.isDirectory()) await walk(filename);
        else if (entry.isFile() && /\.(md|markdown|txt)$/i.test(entry.name)) {
          const file = await this.grant(
            filename,
            path
              .relative(path.dirname(directory), filename)
              .split(path.sep)
              .join("/"),
          );
          bytes += Buffer.byteLength(file.content);
          if (files.length >= 1000 || bytes > 50_000_000)
            throw new Error(
              "Select fewer files: the folder limit is 1,000 files or 50 MB.",
            );
          files.push(file);
        }
      }
    };
    await walk(directory);
    return files;
  }
  async save(handle, content, expectedHash) {
    if (
      typeof content !== "string" ||
      Buffer.byteLength(content) > 2_000_000 ||
      typeof expectedHash !== "string" ||
      !Object.hasOwn(this.handles, handle)
    )
      throw new Error("Reconnect this file through Open files before saving.");
    const filename = this.handles[handle];
    const stat = await lstat(filename);
    if (!stat.isFile() || stat.isSymbolicLink())
      throw new Error("The selected path changed. Reopen the file.");
    const current = decodeMarkdown(await readFile(filename));
    if (hashText(current) !== expectedHash)
      throw new Error(
        "This file changed outside Faden. Your draft is safe here. Export a copy or reopen the file to compare before saving.",
      );
    await atomicWrite(filename, content, stat.mode & 0o777);
    return { hash: hashText(content) };
  }
}

function decodeMarkdown(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new Error(
      "This file is not valid UTF-8. Save a UTF-8 copy in its original editor before opening it here.",
    );
  }
}
