// Reading files brought in from outside into import entries, and the hash a
// desktop file is compared by. No React, no screen, no platform. Adding the
// entries to a workspace is `addImported` in ./files.
import type { Failed, ImportEntry } from "./files";

/** Whether a file of this name can be imported: Markdown or plain text. */
export function importable(fileName: string): boolean {
  return /\.(md|markdown|txt)$/i.test(fileName);
}

/** A file's name without its Markdown or text extension. */
export function importName(fileName: string): string {
  return fileName.replace(/\.(md|markdown|txt)$/i, "");
}

/** The folder of a file's path relative to the folder picked, or "". */
export function importFolder(relativePath: string): string {
  return relativePath.split("/").slice(0, -1).join("/");
}

/**
 * A picked file as an import entry. Refuses a file over the 2 MB limit
 * before reading it. Text that is not valid UTF-8, or a read that fails,
 * throws, as `TextDecoder` and the read do; a byte-order mark is kept in
 * the text.
 */
export async function readImport(file: {
  name: string;
  relativePath: string;
  size: number;
  bytes: () => Promise<ArrayBuffer>;
}): Promise<Failed | { ok: true; entry: Omit<ImportEntry, "file"> }> {
  if (file.size > 2_000_000)
    return {
      ok: false,
      error: `${file.name} exceeds the 2 MB import limit.`,
    };
  return {
    ok: true,
    entry: {
      name: importName(file.name),
      folder: importFolder(file.relativePath),
      markdown: new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(await file.bytes()),
    },
  };
}

/**
 * The SHA-256 of `text` in UTF-8, as lowercase hex. Not `async`: a digest
 * that throws at once throws to the caller, not into the promise.
 */
export function sha256Hex(text: string): Promise<string> {
  return crypto.subtle
    .digest("SHA-256", new TextEncoder().encode(text))
    .then((bytes) =>
      Array.from(new Uint8Array(bytes))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join(""),
    );
}
