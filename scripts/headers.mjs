// Reads public/_headers the way Wrangler's asset parser does (in the pinned
// Wrangler: parseHeaders and constructHeaders), so the checks know which
// headers each address gets:
// - a rule is a path line, then indented "Name: value" or "! Name" lines;
// - a header named twice in one rule is joined with ", ";
// - two rules with the same path: the later replaces the earlier
//   (constructHeaders keeps them by path), so staging's headers must go
//   inside the existing "/*" rule, never in a second one;
// - every rule whose path matches applies, in order: its "!" lines remove a
//   header, then its headers are added (joined with ", " to one already
//   there).
// Only the kinds of path this repository uses are understood: an exact path,
// or one ending in "/*". Anything else is an error, so a new kind of rule
// can't be checked wrongly without notice.
import { readFileSync } from "node:fs";

/** The rules in a _headers text: [{ path, set: {name: value}, unset: [] }]. */
export function parseRules(text) {
  const byPath = new Map();
  let rule = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("/")) {
      if (!/^(\/[^*]*|(\/[^*]*)?\/\*)$/.test(line))
        throw new Error(`_headers: a path this check doesn't know: ${line}`);
      rule = { path: line, set: {}, unset: [] };
      // A later rule for the same path replaces the earlier one, in the
      // earlier one's place (as an object key keeps its place).
      byPath.set(line, rule);
      continue;
    }
    if (!rule) throw new Error(`_headers: a header before any path: ${line}`);
    if (line.startsWith("!")) {
      rule.unset.push(line.slice(1).trim().toLowerCase());
      continue;
    }
    const at = line.indexOf(":");
    if (at < 1) throw new Error(`_headers: not a header: ${line}`);
    const name = line.slice(0, at).trim().toLowerCase();
    const value = line.slice(at + 1).trim();
    rule.set[name] = rule.set[name] ? `${rule.set[name]}, ${value}` : value;
  }
  return [...byPath.values()];
}

const matches = (rule, path) =>
  rule.path.endsWith("/*")
    ? path.startsWith(rule.path.slice(0, -1))
    : path === rule.path;

/** The headers `path` gets from `rules`: { name (lower case): value }. */
export function headersFor(rules, path) {
  const out = {};
  for (const rule of rules) {
    if (!matches(rule, path)) continue;
    for (const name of rule.unset) delete out[name];
    for (const [name, value] of Object.entries(rule.set))
      out[name] = out[name] ? `${out[name]}, ${value}` : value;
  }
  return out;
}

/**
 * `text` with `extra` headers added at the end of its "/*" rule, which must
 * be there exactly once. Every other line stays as it is.
 */
export function addToCatchAll(text, extra) {
  const lines = text.split("\n");
  const starts = lines
    .map((line, i) => (line.trim() === "/*" ? i : -1))
    .filter((i) => i >= 0);
  if (starts.length !== 1)
    throw new Error(
      `_headers must have exactly one "/*" rule, and has ${starts.length}.`,
    );
  // The rule's last header line: the lines after "/*" up to the next path.
  let end = starts[0];
  for (let i = starts[0] + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith("/")) break;
    if (line && !line.startsWith("#")) end = i;
  }
  const added = Object.entries(extra).map(
    ([name, value]) => `  ${name}: ${value}`,
  );
  lines.splice(end + 1, 0, ...added);
  return lines.join("\n");
}

/** The committed public/_headers. */
export const committedHeaders = () =>
  readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
