// THIRD_PARTY_NOTICES.md lists what the app ships, under allowed licenses,
// and matches what is installed. A package the bundle starts to include is
// caught by the build itself (scripts/licenses.mjs, from vite.config.ts).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  ALLOWED,
  DOWNLOADED,
  EMBEDDED,
  NOTICES,
  UPSTREAM,
  ROOT,
  VENDORED,
  allowedLicense,
  licenseField,
  desktopPackages,
  describePackage,
  listedPackages,
  listedWebDirs,
  noticesFor,
  packageOfModule,
  problems,
} from "../scripts/licenses.mjs";

const notices = readFileSync(path.join(ROOT, NOTICES), "utf8");

test("license expressions: every license named must be allowed, and the expression must parse", () => {
  assert.deepEqual(ALLOWED, [
    "MIT",
    "ISC",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "Apache-2.0",
    "BlueOak-1.0.0",
    "0BSD",
  ]);
  for (const id of ALLOWED) assert.ok(allowedLicense(id), id);
  for (const ok of [
    "MIT OR Apache-2.0",
    "(MIT OR ISC)",
    "MIT AND ISC",
    "MIT AND (ISC OR 0BSD)",
    "((MIT))",
  ])
    assert.equal(allowedLicense(ok), true, ok);
  for (const bad of [
    "GPL-3.0-only",
    "LGPL-3.0-or-later",
    "MPL-2.0",
    "CC-BY-4.0",
    "BSD",
    "MIT OR GPL-3.0-only",
    "MIT OR nonsense!",
    "MIT OR GPL-2.0+",
    "Apache-2.0 AND LGPL-3.0-or-later",
    "GPL-3.0-only AND (MIT OR ISC)",
    "(MIT OR ISC) AND GPL-3.0-only",
    "Apache-2.0 WITH LLVM-exception",
    "MIT+",
    "(MIT",
    "MIT)",
    "()",
    "MIT OR",
    "AND MIT",
    "MIT ISC",
    "UNKNOWN",
    "",
    undefined,
    null,
    42,
  ])
    assert.equal(allowedLicense(bad), false, String(bad));
});

test("a package.json's license field, old forms included, never throws", () => {
  assert.equal(licenseField({ license: "MIT" }), "MIT");
  assert.equal(licenseField({ license: { type: "ISC" } }), "ISC");
  assert.equal(licenseField({ licenses: [{ type: "MIT" }] }), "MIT");
  assert.equal(
    licenseField({ licenses: ["MIT", { type: "Apache-2.0" }] }),
    "(MIT OR Apache-2.0)",
  );
  for (const odd of [
    {},
    null,
    { license: null },
    { license: 3 },
    { license: { kind: "MIT" } },
    { licenses: [] },
    { licenses: [null] },
    { licenses: [{ type: "MIT" }, null] },
    { licenses: "MIT" },
  ])
    assert.equal(licenseField(odd), null, JSON.stringify(odd));
  // A package with no readable license is named in the problems.
  assert.deepEqual(
    problems([
      { name: "odd", version: "1.0.0", license: "INVALID", text: "x" },
    ]),
    ["odd 1.0.0: its package.json names no license that can be read"],
  );
});

test("an upstream that a license names gets its own text", () => {
  for (const u of UPSTREAM) {
    const listed = listedPackages(notices).find((p) => p.name === u.package);
    assert.ok(listed, u.package);
    assert.ok(notices.includes(u.text), u.name);
  }
});

test("a module's package: nested folders, scopes and Vite's helpers", () => {
  assert.equal(
    packageOfModule("/x/node_modules/@tiptap/core/dist/index.js"),
    "node_modules/@tiptap/core",
  );
  assert.equal(
    packageOfModule("/x/node_modules/a/node_modules/b/lib/b.js?commonjs"),
    "node_modules/a/node_modules/b",
  );
  assert.equal(
    packageOfModule("\0vite/preload-helper.js"),
    "node_modules/vite",
  );
  // The CommonJS helper is the bundler plugin's, inside Vite.
  assert.equal(
    packageOfModule("\0commonjsHelpers.js"),
    "embedded:@rollup/plugin-commonjs",
  );
  assert.equal(packageOfModule("/x/src/App.tsx"), null);
});

test("every shipped package has an allowed license and a license text", () => {
  const listed = listedPackages(notices);
  assert.ok(listed.length > 100, "the notices list the shipped packages");
  for (const p of listed)
    assert.ok(allowedLicense(p.license), `${p.name}: ${p.license}`);
  const web = listedWebDirs().map((dir) => describePackage(dir));
  const desktop = desktopPackages().map((dir) => describePackage(dir));
  assert.deepEqual(problems([...web, ...desktop]), []);
});

test("the notices are up to date: run npm run licenses if not", () => {
  const listed = listedPackages(notices).filter((p) => p.in.includes("web"));
  const dirs = listedWebDirs();
  // Each listed package is installed at the listed version.
  for (const [i, dir] of dirs.entries()) {
    const p = describePackage(dir);
    assert.equal(
      `${p.name}@${p.version}`,
      `${listed[i].name}@${listed[i].version}`,
    );
  }
  assert.equal(noticesFor(dirs).text, notices);
});

test("the desktop package lists the production dependencies and Electron", () => {
  const dirs = desktopPackages();
  assert.ok(dirs.includes("node_modules/electron"));
  assert.ok(dirs.includes("node_modules/express"));
  assert.ok(
    !dirs.includes("node_modules/react"),
    "react is bundled, not copied",
  );
});

test("embedded code is credited with its own license text", () => {
  for (const { name } of EMBEDDED) {
    const p = describePackage(`embedded:${name}`);
    assert.ok(allowedLicense(p.license), name);
    assert.match(p.text ?? "", /Copyright/, name);
  }
});

test("copied source code: each path exists, with an allowed license and its text", () => {
  for (const v of VENDORED) {
    for (const file of v.paths)
      assert.ok(existsSync(path.join(ROOT, file)), file);
    assert.ok(allowedLicense(v.license), v.origin);
    assert.match(v.text, /Copyright/);
    assert.ok(notices.includes(v.text), v.origin);
  }
});

test("what dictation downloads: tinyasr is the only exception, with its license, source and credits", () => {
  const exceptions = DOWNLOADED.filter((d) => !allowedLicense(d.license));
  assert.deepEqual(
    exceptions.map((d) => [d.name, d.license, d.exception]),
    [["tinyasr", "GPL-3.0-or-later", true]],
  );
  for (const d of DOWNLOADED) {
    assert.ok(notices.includes(d.origin), d.name);
    assert.ok(notices.includes(d.note ?? d.text), d.name);
  }
  assert.match(notices, /speech\/1\/LICENSE\.txt/);
  assert.match(notices, /speech\/1\/tinyasr-source\.tar\.gz/);
  assert.match(notices, /YODAS v3[^]*Attribution 3\.0/);
  assert.match(
    readFileSync(path.join(ROOT, "speech/LICENSE"), "utf8"),
    /GNU GENERAL PUBLIC LICENSE\s+Version 3/,
  );
});
