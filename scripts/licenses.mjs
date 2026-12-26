// THIRD_PARTY_NOTICES.md: every package the web app and the desktop app ship,
// with its license text and copyright line. `npm run licenses` writes it.
//
// What ships:
// - The web bundle: every package Vite puts code from into a built chunk, and
//   the packages the app's CSS imports. The editors, the UI framework and the
//   component primitives are devDependencies because the bundler packs them,
//   so the list comes from the build, not from `dependencies`.
// - The desktop package: the same bundle, the production dependencies
//   (electron-builder copies them into the package) and Electron itself.
//   Electron's own LICENSE and Chromium's LICENSES.chromium.html stay in the
//   package: electron-builder keeps them, and nothing here removes them.
// - Code that reaches the bundle from inside another package (EMBEDDED), and
//   source files copied into this repository from elsewhere (VENDORED). Both
//   lists are kept by hand, so that each new one is added on purpose.
//
// The build (vite.config.ts) fails when what it bundles differs from the
// list in the notices, and tests/licenses.test.js fails when a shipped
// package has a license outside ALLOWED or the notices are out of date.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const NOTICES = "THIRD_PARTY_NOTICES.md";
/** The licenses a shipped package may have. */
export const ALLOWED = [
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "0BSD",
];
/** The build mode `npm run licenses` uses, which skips the build's check. */
export const LIST_MODE = "licenses";

/**
 * Whether an SPDX license expression is allowed: every license it names must
 * be in ALLOWED (an OR doesn't excuse a license outside it), joined by AND
 * or OR, with parentheses. Anything else, such as `WITH`, a `+` or an
 * expression that doesn't parse, is not allowed. Never throws.
 */
export function allowedLicense(expression) {
  if (typeof expression !== "string") return false;
  const tokens = expression.match(/\(|\)|[^\s()]+/g) ?? [];
  let at = 0;
  // Each step returns whether the part it read is well formed.
  const term = () => {
    const token = tokens[at++];
    if (token === "(") return list() && tokens[at++] === ")";
    return ALLOWED.includes(token);
  };
  const list = () => {
    if (!term()) return false;
    while (tokens[at] === "AND" || tokens[at] === "OR") {
      at++;
      if (!term()) return false;
    }
    return true;
  };
  return tokens.length > 0 && list() && at === tokens.length;
}

/**
 * The license a package.json names, as one expression: `license` (text, or
 * the old `{ type }`), else the old `licenses` list as an OR of its entries.
 * null when the field is missing or anything in it isn't a license name.
 */
export function licenseField(pkg) {
  const name = (entry) =>
    typeof entry === "string"
      ? entry
      : entry && typeof entry === "object" && typeof entry.type === "string"
        ? entry.type
        : null;
  if (pkg?.license !== undefined) return name(pkg.license);
  if (!Array.isArray(pkg?.licenses) || !pkg.licenses.length) return null;
  const names = pkg.licenses.map(name);
  if (names.some((n) => !n)) return null;
  return names.length === 1 ? names[0] : `(${names.join(" OR ")})`;
}

/**
 * Licenses of earlier work a package includes, which its own license file
 * names without giving their text. Added after the package's text.
 */
export const UPSTREAM = [
  {
    package: "lucide-react",
    name: "Feather",
    origin: "https://github.com/feathericons/feather",
    text: `The MIT License (MIT)

Copyright (c) 2013-2023 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
  },
];

/**
 * Code a build adds from inside another package, credited to the package it
 * comes from. `ids` matches the module ids it has in the bundle; its license
 * is the section of `file` that `section` names.
 */
export const EMBEDDED = [
  {
    name: "@rollup/plugin-commonjs",
    ids: /^\0?commonjsHelpers/,
    host: "node_modules/vite",
    file: "LICENSE.md",
    section: "@rollup/plugin-commonjs",
    license: "MIT",
  },
];

/**
 * Source files copied into this repository from elsewhere, and changed
 * since. Shown in a section of their own.
 */
export const VENDORED = [
  {
    paths: ["src/components/ui/", "src/lib/utils.ts", "src/theme.css"],
    what: "The UI components in src/components/ui/, the cn() helper in src/lib/utils.ts and the colour mapping (@theme block) in src/theme.css",
    origin: "shadcn/ui, https://github.com/shadcn-ui/ui",
    license: "MIT",
    text: `MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
  },
];

/**
 * What the app downloads when the writer turns dictation on and asks for a
 * language: not in the build or the desktop package, but served beside the
 * app (speech/README.md). tinyasr is the one exception to ALLOWED: named
 * here, so that no other work under the GPL gets in with it.
 */
export const DOWNLOADED = [
  {
    name: "tinyasr",
    what: "The engine that turns speech into words, and its languages",
    origin: "https://github.com/dkaraush/tinyasr",
    license: "GPL-3.0-or-later",
    exception: true,
    note: `Commit 39021c5372df3d311c9968583c60331e03ab097b. Free software, without any
warranty: you may pass it on and change it under the terms of the GNU General
Public License, version 3 or any later version. Its text stands beside the
files, at https://writer.fdn.md/speech/1/LICENSE.txt, and in Faden's
repository, in speech/LICENSE. The exact source of the engine, with the script
that builds it, is at https://writer.fdn.md/speech/1/tinyasr-source.tar.gz.

Its languages were trained mainly on YODAS v3 by ESPnet
(https://huggingface.co/datasets/espnet/yodas3), under the Creative Commons
Attribution 3.0 license (https://creativecommons.org/licenses/by/3.0/). They
are also published at https://huggingface.co/TelegramMessenger/TinyASR.

Faden's own code is under the MIT license, also where it uses tinyasr. Faden
together with tinyasr, as dictation runs it and as a build with these files
in it would be, is under the GPL, version 3 or any later version.`,
  },
  {
    name: "Silero VAD",
    what: "Tells speech from silence",
    origin: "https://github.com/snakers4/silero-vad",
    license: "MIT",
    text: `MIT License

Copyright (c) 2020-present Silero Team

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
  },
];

/** The package folder (relative, with `node_modules/`) of a module id. */
export function packageOfModule(id) {
  const embedded = EMBEDDED.find((e) => e.ids.test(id));
  if (embedded) return `embedded:${embedded.name}`;
  // Vite's own helpers (module preload) have virtual ids.
  if (/^\0?vite\//.test(id)) return "node_modules/vite";
  const clean = id.replace(/^\0/, "").split("?")[0].split(path.sep).join("/");
  const match = clean.match(/^.*?\/((?:node_modules\/(?:@[^/]+\/)?[^/]+\/?)+)/);
  return match ? match[1].replace(/\/$/, "") : null;
}

/** A Vite plugin that collects the packages a build puts code from. */
export function collectBundled(found) {
  return {
    name: "faden-licenses-collect",
    apply: "build",
    generateBundle(_, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;
        for (const [id, info] of Object.entries(chunk.modules)) {
          if (!info.renderedLength) continue;
          const dir = packageOfModule(id);
          if (dir) found.add(dir);
        }
      }
    },
  };
}

/** Packages the app's CSS imports by name (`@import "tailwindcss"`). */
export function cssPackages(root = ROOT) {
  const out = new Set();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.name.endsWith(".css"))
        for (const [, spec] of readFileSync(file, "utf8").matchAll(
          /@import\s+["']([^"'./][^"']*)["']/g,
        )) {
          const name = spec.match(/^(@[^/]+\/)?[^/]+/)[0];
          out.add(`node_modules/${name}`);
        }
    }
  };
  walk(path.join(root, "src"));
  return out;
}

/** Builds the web app into a temporary folder and lists what it bundles. */
export async function bundledPackages(root = ROOT) {
  const { build } = await import("vite");
  const found = new Set();
  const outDir = await mkdtemp(path.join(os.tmpdir(), "faden-licenses-"));
  try {
    await build({
      root,
      mode: LIST_MODE,
      logLevel: "error",
      build: { outDir, emptyOutDir: true },
      plugins: [collectBundled(found)],
    });
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
  for (const dir of cssPackages(root)) found.add(dir);
  return [...found].sort();
}

/**
 * The production dependencies electron-builder copies into the desktop
 * package, resolved from package-lock.json the way Node finds them, and
 * Electron itself.
 */
export function desktopPackages(root = ROOT) {
  const lock = JSON.parse(
    readFileSync(path.join(root, "package-lock.json"), "utf8"),
  ).packages;
  const found = new Set(["node_modules/electron"]);
  const resolve = (from, name) => {
    for (let at = from; ;) {
      const candidate = `${at ? at + "/" : ""}node_modules/${name}`;
      if (lock[candidate]) return candidate;
      if (!at) return null;
      const up = at.lastIndexOf("/node_modules/");
      at = up === -1 ? "" : at.slice(0, up);
    }
  };
  const visit = (from) => {
    const entry = lock[from];
    const deps = {
      ...entry.dependencies,
      ...entry.optionalDependencies,
    };
    for (const name of Object.keys(deps)) {
      const dir = resolve(from, name);
      if (!dir) {
        if (entry.optionalDependencies?.[name]) continue;
        throw new Error(`${name}, needed by ${from || "the app"}, is missing`);
      }
      if (found.has(dir)) continue;
      found.add(dir);
      visit(dir);
    }
  };
  visit("");
  return [...found].sort();
}

const LICENSE_FILE = /^(licen[cs]e|copying)(\b|[-._])/i;

/** An embedded entry's license section, from its host package's file. */
function embeddedPackage(name, root) {
  const entry = EMBEDDED.find((e) => e.name === name);
  if (!entry) throw new Error(`${name} is not in EMBEDDED`);
  const host = describePackage(entry.host, root);
  const file = readFileSync(path.join(root, entry.host, entry.file), "utf8")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const start = file.findIndex(
    (line) => line.startsWith("## ") && line.includes(entry.section),
  );
  const end = file.findIndex((line, i) => i > start && /^-{10,}$/.test(line));
  const text =
    start === -1
      ? null
      : file
          .slice(start, end === -1 ? undefined : end)
          .filter((line) => line.startsWith(">"))
          .map((line) => line.replace(/^> ?/, ""))
          .join("\n")
          .trim() || null;
  const copyright = (text ?? "")
    .split("\n")
    .filter((line) => /^copyright\b/i.test(line.trim()));
  return {
    dir: `embedded:${name}`,
    name,
    version: `in ${host.name} ${host.version}`,
    license: entry.license,
    text,
    standardText: false,
    copyright,
  };
}

/** What a package says about itself: name, version, license, text. */
export function describePackage(dir, root = ROOT) {
  if (dir.startsWith("embedded:"))
    return embeddedPackage(dir.slice("embedded:".length), root);
  const folder = path.join(root, dir);
  const pkg = JSON.parse(
    readFileSync(path.join(folder, "package.json"), "utf8"),
  );
  const license = licenseField(pkg);
  const files = readdirSync(folder)
    .filter((name) => LICENSE_FILE.test(name))
    .sort();
  // Vite's file goes on to the licenses of what its own tools bundle, none
  // of which reaches the app: only Vite's own helpers do.
  const fileText = files.length
    ? readFileSync(path.join(folder, files[0]), "utf8")
        .replace(/\r\n?/g, "\n")
        .split("\n# Licenses of bundled dependencies")[0]
        .trim()
    : null;
  const author = typeof pkg.author === "string" ? pkg.author : pkg.author?.name;
  const holder = author?.replace(/\s*[<(][^>)]*[>)]/g, "").trim();
  // A package with no license file: the standard text of its license, with
  // the author from its package.json.
  const standard =
    !fileText && STANDARD[license] && holder
      ? STANDARD[license].replace("<holder>", holder)
      : null;
  const upstream = UPSTREAM.filter((u) => u.package === pkg.name)
    .map(
      (u) =>
        `${pkg.name} includes work from ${u.name} (${u.origin}), under this license:\n\n${u.text}`,
    )
    .join("\n\n");
  const own = fileText ?? standard;
  const text = own && upstream ? `${own}\n\n---\n\n${upstream}` : own;
  const copyright = (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^copyright\b.*(\d{4}|\(c\)|©)/i.test(line));
  return {
    dir,
    name: pkg.name,
    version: pkg.version,
    license: license ?? "INVALID",
    text,
    standardText: Boolean(standard),
    copyright: copyright.length
      ? copyright
      : holder
        ? [`Copyright (c) ${holder}`]
        : [],
  };
}

const STANDARD = {
  MIT: `MIT License

Copyright (c) <holder>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
};

/** Problems with the shipped packages: licenses outside ALLOWED, no text. */
export function problems(packages) {
  const out = [];
  for (const p of packages) {
    if (!allowedLicense(p.license))
      out.push(
        p.license === "INVALID"
          ? `${p.name} ${p.version}: its package.json names no license that can be read`
          : `${p.name} ${p.version}: license ${p.license} is not allowed`,
      );
    if (!p.text)
      out.push(`${p.name} ${p.version}: no license file or author to name`);
  }
  return out;
}

const HEADER = `# Third-party notices

Faden is released under the MIT license (see LICENSE). It includes software
from the packages below, each under its own license, and source code copied
from elsewhere and what dictation downloads, both listed at the end.

The desktop app also includes Electron. Its own license (LICENSE.electron.txt)
and the licenses of Chromium and its components (LICENSES.chromium.html) are
in every desktop package: on Linux and Windows next to the Faden program, in
the folder it is installed in; on macOS inside the app, in
Faden.app/Contents/Resources.

The logo's letters are drawn from the Space Mono typeface (SIL Open Font
License 1.1) and converted to outlines; no font files are included.

The photo in the waitlist dialog (src/ui/waitlist-window-light.webp and
src/ui/waitlist-window-dark.webp), and in the waitlist's email and confirm
page (public/email/window-band-light.jpg and
public/email/window-band-dark.jpg), is by Sevde Şen, from
https://www.pexels.com/photo/workplace-with-opened-notebook-and-pen-placed-on-table-7582013/,
under the Pexels License (https://www.pexels.com/license/); it is cropped
and toned. The confirm page's pictures once an email is on the list
(public/email/seal-*.jpg) are crops of the same photo's wall, with the logo
added as raised letters.

This file is written by \`npm run licenses\`. Don't edit it by hand.`;

/** The notices file for these packages, with where each ships. */
export function renderNotices(web, desktop) {
  const where = new Map();
  for (const p of web) where.set(p.dir, { p, in: "web, desktop" });
  for (const p of desktop)
    if (!where.has(p.dir)) where.set(p.dir, { p, in: "desktop" });
  const all = [...where.values()].sort(
    (a, b) =>
      a.p.name.localeCompare(b.p.name) ||
      a.p.version.localeCompare(b.p.version),
  );
  const rows = all.map(
    ({ p, in: shipsIn }) =>
      `| ${p.name} | ${p.version} | ${p.license} | ${shipsIn} |`,
  );
  // Packages with the same license text share one copy of it.
  const byText = new Map();
  for (const { p } of all) {
    const key = p.text ?? `(no license file: ${p.license})`;
    if (!byText.has(key)) byText.set(key, []);
    byText.get(key).push(p);
  }
  const texts = [...byText].map(([text, list]) => {
    const names = list.map((p) => `${p.name} ${p.version}`).join(", ");
    const fence = text.includes("```") ? "````" : "```";
    // A copyright line the license text doesn't carry, from package.json.
    const own = list
      .filter((p) => p.copyright.some((line) => !text.includes(line)))
      .map((p) => `${p.name}: ${p.copyright.join("; ")}`);
    const standard = list
      .filter((p) => p.standardText)
      .map(
        (p) =>
          `${p.name} has no license file: this is the standard ${p.license} text, with the author its package.json names.`,
      );
    const notes = [...standard, ...own];
    const lines = notes.length ? `${notes.join("\n\n")}\n\n` : "";
    return `### ${names}\n\n${lines}${fence}text\n${text}\n${fence}`;
  });
  return `${HEADER}

## Packages

| Package | Version | License | Ships in |
| ------- | ------- | ------- | -------- |
${rows.join("\n")}

## License texts

${texts.join("\n\n")}

## Source code copied into Faden

${VENDORED.map(
  (v) =>
    `### ${v.origin}\n\n${v.what}: adapted from ${v.origin}, under the ${v.license} license.\n\n\`\`\`text\n${v.text}\n\`\`\``,
).join("\n\n")}

## What dictation downloads

Not part of the app's files: only a writer who turns dictation on and asks for
a language downloads these.

${DOWNLOADED.map(
  (d) =>
    `### ${d.name}, ${d.origin}\n\n${d.what}, under the ${d.license} license.\n\n` +
    (d.note ?? `\`\`\`text\n${d.text}\n\`\`\``),
).join("\n\n")}
`;
}

/** The packages listed in a notices file: [{ name, version, license, in }]. */
export function listedPackages(notices) {
  const table = notices.split("## Packages")[1]?.split("## License texts")[0];
  if (!table) return [];
  return table
    .split("\n")
    .filter((line) => line.startsWith("| ") && !/^\| (Package|-)/.test(line))
    .map((line) => {
      const [name, version, license, shipsIn] = line
        .slice(2, -2)
        .split(" | ")
        .map((cell) => cell.trim());
      return { name, version, license, in: shipsIn };
    });
}

/** The licenses text: Faden's license, then the notices. Its first line,
 *  "Faden", is what src/platform/licenses.ts checks for. */
export function licensesText(root = ROOT) {
  const own = readFileSync(path.join(root, "LICENSE"), "utf8").trim();
  const notices = readFileSync(path.join(root, NOTICES), "utf8").trim();
  return `Faden\n\n${own}\n\n\n${notices}\n`;
}

/** What `import url from "virtual:faden-licenses"` gives the app. */
export const LICENSES_MODULE = "virtual:faden-licenses";

/**
 * The build's part:
 * - The app imports the address of the licenses from LICENSES_MODULE. In a
 *   build that is an asset named by its content (assets/licenses-<hash>.txt),
 *   so a page only ever loads its own build's licenses; the offline worker
 *   leaves it out (pwa/vite-plugin.ts). In development it is /licenses.txt.
 * - /licenses.txt stays as a copy at a fixed address.
 * - A build whose bundle differs from the notices' list fails.
 */
export function licenses(root = ROOT) {
  let check = true;
  let serve = false;
  return {
    name: "faden-licenses",
    configResolved(config) {
      serve = config.command === "serve";
      check = config.command === "build" && config.mode !== LIST_MODE;
    },
    configureServer(server) {
      server.middlewares.use("/licenses.txt", (_req, res) => {
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end(licensesText(root));
      });
    },
    resolveId(id) {
      return id === LICENSES_MODULE ? "\0" + LICENSES_MODULE : null;
    },
    load(id) {
      if (id !== "\0" + LICENSES_MODULE) return null;
      if (serve) return `export default "/licenses.txt";`;
      const ref = this.emitFile({
        type: "asset",
        name: "licenses.txt",
        source: licensesText(root),
      });
      return `export default import.meta.ROLLUP_FILE_URL_${ref};`;
    },
    generateBundle(_, bundle) {
      if (!check) return;
      const found = new Set();
      collectBundled(found).generateBundle.call(this, _, bundle);
      for (const dir of cssPackages(root)) found.add(dir);
      const listed = new Set(
        listedPackages(readFileSync(path.join(root, NOTICES), "utf8"))
          .filter((p) => p.in.includes("web"))
          .map((p) => `${p.name}@${p.version}`),
      );
      const bundled = new Set(
        [...found].map((dir) => {
          const p = describePackage(dir, root);
          return `${p.name}@${p.version}`;
        }),
      );
      const missing = [...bundled].filter((p) => !listed.has(p));
      const extra = [...listed].filter((p) => !bundled.has(p));
      if (missing.length || extra.length)
        this.error(
          `${NOTICES} is out of date: run npm run licenses.` +
            (missing.length
              ? `\nBundled but not listed: ${missing.join(", ")}`
              : "") +
            (extra.length
              ? `\nListed but not bundled: ${extra.join(", ")}`
              : ""),
        );
      this.emitFile({
        type: "asset",
        fileName: "licenses.txt",
        source: licensesText(root),
      });
    },
  };
}

/** Everything the notices need, from the bundle list and package-lock.json. */
export function noticesFor(webDirs, root = ROOT) {
  const web = webDirs.map((dir) => describePackage(dir, root));
  const desktop = desktopPackages(root).map((dir) =>
    describePackage(dir, root),
  );
  return { web, desktop, text: renderNotices(web, desktop) };
}

/** The web bundle's package folders as the notices list them. */
export function listedWebDirs(root = ROOT) {
  const listed = listedPackages(
    readFileSync(path.join(root, NOTICES), "utf8"),
  ).filter((p) => p.in.includes("web"));
  // Each listed package is found where Node would find it from the root,
  // else in a nested folder with the listed version.
  const lock = JSON.parse(
    readFileSync(path.join(root, "package-lock.json"), "utf8"),
  ).packages;
  return listed.map(({ name, version }) => {
    if (EMBEDDED.some((e) => e.name === name)) return `embedded:${name}`;
    const dirs = Object.keys(lock).filter(
      (dir) =>
        dir.endsWith(`node_modules/${name}`) && lock[dir].version === version,
    );
    return (
      dirs.sort((a, b) => a.length - b.length)[0] ?? `node_modules/${name}`
    );
  });
}

/** `npm run licenses` (scripts/write-licenses.mjs). */
export async function writeNotices() {
  const webDirs = await bundledPackages();
  const { web, desktop, text } = noticesFor(webDirs);
  const issues = problems([...web, ...desktop]);
  writeFileSync(path.join(ROOT, NOTICES), text);
  console.log(
    `${NOTICES}: ${web.length} packages in the web bundle, ${desktop.length} more in the desktop package.`,
  );
  if (issues.length) {
    console.error(issues.join("\n"));
    process.exitCode = 1;
  }
}
