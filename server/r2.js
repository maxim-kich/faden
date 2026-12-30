// The few calls of Cloudflare's R2 the Worker's code makes, on a bucket in
// memory: so the local server and the tests run the very same code. As there,
// a file is whole or not there, and one that has another sum than announced is
// refused.
import { createHash } from "node:crypto";

/** A new bucket with `objects` in it, by name, each a text. */
export function openR2(objects = {}) {
  const files = new Map();
  const keep = (name, bytes, customMetadata = {}) =>
    files.set(name, { bytes, customMetadata });
  for (const [name, text] of Object.entries(objects))
    keep(name, Buffer.from(text));
  const about = (name) => {
    const { bytes, customMetadata } = files.get(name);
    return { key: name, size: bytes.length, customMetadata };
  };
  return {
    /** What is in it: a Map of { bytes, customMetadata }. */
    files,
    async put(name, value, { customMetadata, sha256 } = {}) {
      const bytes = Buffer.from(await new Response(value).arrayBuffer());
      if (sha256 && createHash("sha256").update(bytes).digest("hex") !== sha256)
        throw new Error("The file has another SHA-256 than was given.");
      keep(name, bytes, customMetadata);
      return about(name);
    },
    async get(name) {
      if (!files.has(name)) return null;
      const response = new Response(files.get(name).bytes);
      return {
        ...about(name),
        body: response.body,
        json: () => response.json(),
      };
    },
    async delete(names) {
      for (const name of [names].flat()) files.delete(name);
    },
  };
}
