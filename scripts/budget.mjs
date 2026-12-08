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
// when it is first used. Set in November 2026 at 390.4 kB of JavaScript and
// 18.0 kB of CSS, with about 2.5% to spare. JavaScript raised in December
// 2026 to 405 kB, for saving each file on its own, and to 405.6 kB for
// Update moving to the newest version: that code runs in a tab left open on
// an old version, whose chunks may no longer be on the server, so it can't
// be loaded on demand. Raised in December 2026 to 406 kB for keeping a
// save's failure in the banner beside other messages: it reports a failed
// save, so it has to be there from the start. Raised in December 2026 to
// 406.2 kB for keeping the text still as the banners above the writing wrap
// anew: it moves the writing as a banner shows, so it has to be there when
// one does. Raised in December 2026 to 407.6 kB for AI proofreading's
// buttons: the formatting bar's button, what loads the button beside a
// selection, and the file panel's mark are always shown (1.4 kB); the
// engine and the rest of its screen load on first use. Raised in December
// 2026 to 407.7 kB for the proofread buttons' short hover words, which say
// a button's state in a word or two from the first load. Raised in December
// 2026 to 408.4 kB and 18.7 kB of CSS when the formatting bar's list button
// with its menu of list kinds (the bar is there from the start, and loading
// the menu on demand saved less than sharing its parts cost) met AI
// proofreading's buttons: both are always shown; 406.8 kB and 18.6 kB
// measured locally, about 1.5 kB of JavaScript more on CI. Raised in
// December 2026 to 408.5 kB for the check at start for proofread
// suggestions kept from before a reload (26 bytes; the check itself loads
// on demand) and the review card's placement fix, which together went just
// past 408.4 kB on CI.
export const BUDGET = { js: 408.5, css: 18.7 };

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
