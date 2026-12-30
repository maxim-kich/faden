// The few calls of Cloudflare's R2 the Worker's code makes, on a bucket in
// memory: so the local server and the tests run the very same code. As there,
// a file is whole or not there, and one that has another sum than announced is
// refused.
import { createHash } from "node:crypto";

/** A new bucket with `objects` in it, by name, each a text. `clock` gives the
 *  time of an upload. */
export function openR2(objects = {}, clock = Date.now) {
  const files = new Map();
  const keep = (name, bytes, customMetadata = {}) =>
    files.set(name, { bytes, customMetadata, uploaded: new Date(clock()) });
  for (const [name, text] of Object.entries(objects))
    keep(name, Buffer.from(text));
  const about = (name) => {
    const { bytes, customMetadata, uploaded } = files.get(name);
    return { key: name, size: bytes.length, customMetadata, uploaded };
  };
  return {
    /** What is in it: a Map of { bytes, customMetadata, uploaded }. */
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
      const all = [names].flat();
      if (all.length > 1000) throw new Error("At most 1,000 at once.");
      for (const name of all) files.delete(name);
    },
    /** By name. `cursor` goes on where a list ended. What was said of a file
     *  comes only if `include` asks for it. */
    async list({
      prefix = "",
      startAfter = "",
      cursor = "",
      limit = 1000,
      include = [],
    }) {
      const names = [...files.keys()]
        .filter((n) => n.startsWith(prefix) && n > startAfter && n > cursor)
        .sort();
      const objects = names.slice(0, limit).map((name) => {
        const { customMetadata, ...more } = about(name);
        return include.includes("customMetadata")
          ? { ...more, customMetadata }
          : more;
      });
      const truncated = names.length > limit;
      return {
        objects,
        truncated,
        ...(truncated && { cursor: objects.at(-1).key }),
      };
    },
  };
}
