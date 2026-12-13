// Keeps the app light: fails when what loads before a writer can start typing
// (the JavaScript and CSS that dist/index.html loads) grows past its budget.
// Parts loaded on demand (the Markdown source view, Settings…) are listed but
// not limited. Run after `npm run build`: `node scripts/budget.mjs`.
// With `--since=<time in ms>`, as `npm run check` runs it, it also fails when
// any file of the build is older than that: then it is not this run's build.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

// The budget, in kB (1,000 bytes) after gzip. Raise it only on purpose: a
// new feature that must be there from the start, not one that could load
// when it is first used. JavaScript set to 420 kB in December 2026 to leave
// room, by the owner's decision; CSS raised to 18.9 kB the same month, also
// by the owner's decision, for the dialog changes and the text style picker.
// CSS set to 20 kB for now, also by the owner's decision: temporary room
// while the old look and the new one (the "stone" flag) are both shipped.
// The last redesign PR removes the old styles and lowers it again.
export const BUDGET = { js: 420, css: 20 };

const kB = (bytes) => (bytes / 1000).toFixed(1);
const gzip = (file) => gzipSync(readFileSync(file)).length;

/** What dist/index.html loads up front, and every other chunk, gzipped. */
export function measure(dist) {
  const html = readFileSync(path.join(dist, "index.html"), "utf8");
  const refs = (pattern) =>
    [...html.matchAll(pattern)].map((m) => m[1].replace(/^\.?\//, ""));
  const initialJs = refs(
    /<(?:script[^>]*\bsrc|link[^>]*rel="modulepreload"[^>]*\bhref)="([^"]+\.js)"/g,
  );
  const initialCss = refs(/<link[^>]*rel="stylesheet"[^>]*\bhref="([^"]+)"/g);
  const sized = (files) =>
    files.map((file) => ({ file, gzip: gzip(path.join(dist, file)) }));
  const js = sized(initialJs);
  const css = sized(initialCss);
  // Every other script Vite wrote is loaded on demand.
  const initial = new Set(initialJs);
  const lazy = sized(
    readdirSync(path.join(dist, "assets"))
      .map((name) => `assets/${name}`)
      .filter((file) => file.endsWith(".js") && !initial.has(file)),
  );
  const total = (list) => list.reduce((sum, f) => sum + f.gzip, 0);
  return { js: total(js), css: total(css), files: { js, css, lazy } };
}

/** Problems with `sizes` against `budget`, as messages; none means it fits. */
export function overBudget(sizes, budget = BUDGET) {
  return ["js", "css"]
    .filter((kind) => sizes[kind] > budget[kind] * 1000)
    .map(
      (kind) =>
        `Initial ${kind.toUpperCase()} is ${kB(sizes[kind])} kB gzip, over its budget of ${budget[kind]} kB. ` +
        `Load what a writer doesn't need to start typing on demand (a dynamic import), ` +
        `or, if it must be there from the start, raise BUDGET in scripts/budget.mjs.`,
    );
}

/** The files of the build in `dist` that are missing or were written before
 *  `since` (in ms): the page, sw.js, which the build writes last, and the
 *  measured files in assets/. Files copied from public/ don't count: macOS
 *  and Windows keep the original's time on a copy. The build empties dist/
 *  before it copies them, so they are as new as the rest. */
export function staleFiles(dist, sizes, since) {
  const { js, css, lazy } = sizes.files;
  const measured = [...js, ...css, ...lazy]
    .map(({ file }) => file)
    .filter((file) => file.startsWith("assets/"));
  return ["index.html", "sw.js", ...measured].filter((file) => {
    const stat = statSync(path.join(dist, file), { throwIfNoEntry: false });
    return !(stat?.mtimeMs >= since);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({
    options: { since: { type: "string" } },
    allowPositionals: true,
  });
  const dist = path.resolve(positionals[0] ?? "dist");
  const fail = (message) => {
    console.error(`✗ ${message}`);
    process.exit(1);
  };
  let sizes;
  try {
    sizes = measure(dist);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    fail(`No complete build to measure: ${error.path} is missing.`);
  }
  if (values.since !== undefined) {
    // An empty or unreadable time makes every file stale, never none.
    const stale = staleFiles(dist, sizes, Number(values.since || NaN));
    if (stale.length) {
      const more = stale.length > 1 ? ` (and ${stale.length - 1} more)` : "";
      fail(
        `Not this run's build: ${stale[0]}${more} is missing or older than this run.`,
      );
    }
  }
  const row = (label, bytes, limit) =>
    console.log(
      `  ${label.padEnd(44)} ${kB(bytes).padStart(7)} kB${limit ? `  (budget ${limit} kB)` : ""}`,
    );
  console.log("Initial load, gzip:");
  row("JavaScript", sizes.js, BUDGET.js);
  row("CSS", sizes.css, BUDGET.css);
  console.log("Loaded on demand, gzip:");
  for (const { file, gzip } of sizes.files.lazy) row(file, gzip);
  const problems = overBudget(sizes);
  for (const problem of problems) console.error(`\n✗ ${problem}`);
  process.exit(problems.length ? 1 : 0);
}
