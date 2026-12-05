// The boundary rules in eslint.config.js, on small made-up files: each rule
// fires where it should and stays quiet on allowed code.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const root = fileURLToPath(new URL("..", import.meta.url));
const eslint = new ESLint({ cwd: root });

/** The rules that fire on `code` as if it were the file at `path`. */
async function fired(path, code) {
  const [result] = await eslint.lintText(code, { filePath: path });
  return result.messages.map(({ ruleId }) => ruleId);
}

test("R1: core code uses no React, no screen and no browser", async () => {
  const code = [
    'import { useState } from "react";',
    'import { Editor } from "@tiptap/react";',
    'import { App } from "../App";',
    'import { desktop } from "../desktop";',
    "export const width = () => window.innerWidth;",
    'export const saved = () => localStorage.getItem("a");',
  ].join("\n");
  const rules = await fired("src/store/fixture.ts", code);
  assert.equal(rules.filter((id) => id === "faden/core-is-pure").length, 6);
});

test("R1: core code may use other core code and the platform-free globals", async () => {
  const code = [
    'import type { JSONContent } from "@tiptap/core";',
    'import { uid } from "../id";',
    'import type { Workspace } from "../types";',
    "export const later = () => setTimeout(() => uid(), 1);",
    "export const now = () => new Date();",
    "export const random = () => crypto.randomUUID();",
    "export function own(window: { name: string }) { return window.name; }",
    "export type Doc = JSONContent & { workspace?: Workspace };",
  ].join("\n");
  assert.deepEqual(await fired("src/store/fixture.ts", code), []);
});

test("R2: only platform code uses the desktop bridge and browser storage", async () => {
  const code = [
    'import { desktop } from "./desktop";',
    'import { get } from "idb-keyval";',
    'export const saved = () => localStorage.getItem("a");',
    "export const keep = () => navigator.storage.persist();",
    "export const bridge = () => window.fadenDesktop;",
    'export const open = () => indexedDB.open("a");',
  ].join("\n");
  const rules = await fired("src/fixture.ts", code);
  assert.deepEqual(rules, Array(6).fill("faden/one-place-for-platform"));
  assert.deepEqual(await fired("src/fullscreen.ts", code), []);
});

test("R2: the bridge's type may be imported anywhere", async () => {
  const code = [
    'import type { DesktopBridge } from "./desktop";',
    'import { type DesktopBridge as Bridge } from "./desktop";',
    "export type Both = DesktopBridge | Bridge;",
    "export const online = () => navigator.onLine;",
  ].join("\n");
  assert.deepEqual(await fired("src/fixture.ts", code), []);
});

test("R3: screen code does not import storage", async () => {
  const code = [
    'import { SAVED_ELSEWHERE } from "../historyStorage";',
    'import { load } from "../store/saved";',
    'export const later = () => import("../storage/automaticBackups");',
  ].join("\n");
  assert.deepEqual(
    await fired("src/settings/Fixture.tsx", code),
    Array(3).fill("faden/ui-not-storage"),
  );
  assert.deepEqual(
    await fired("src/settings/useFixture.ts", code),
    [],
    "a .ts file that isn't on the screen list",
  );
});

test("R3: screen code may import storage's types, and everything else", async () => {
  const code = [
    'import type { RestoreCopyInfo } from "../historyStorage";',
    'import { type Commit } from "../historyStorage";',
    'import { download } from "../platform/download";',
    'import { useState } from "react";',
    "export type Both = RestoreCopyInfo | Commit;",
  ].join("\n");
  assert.deepEqual(await fired("src/settings/Fixture.tsx", code), []);
});

test("R4: platform code does not import screen code", async () => {
  const code = [
    'import { App } from "../App";',
    'import { Button } from "@/components/ui/button";',
    'import { useEffect } from "react";',
  ].join("\n");
  assert.deepEqual(
    await fired("src/storage/fixture.ts", code),
    Array(2).fill("faden/platform-not-ui"),
  );
});

test("R5: desktop/ and src/ do not import each other", async () => {
  assert.deepEqual(
    await fired("desktop/fixture.js", 'import { uid } from "../src/id.ts";'),
    ["faden/desktop-apart"],
  );
  assert.deepEqual(
    await fired("src/fixture.ts", 'import { PAGE } from "../desktop/page.js";'),
    ["faden/desktop-apart"],
  );
  assert.deepEqual(
    await fired(
      "desktop/fixture.js",
      'import { x } from "../server/storage.js";',
    ),
    [],
  );
});

test("globals count when read off window, globalThis or self", async () => {
  const platform = [
    'export const a = () => globalThis.indexedDB.open("a");',
    'export const b = () => self.localStorage.getItem("a");',
    'export const c = () => window["fadenDesktop"];',
    "export const d = () => window.navigator.storage.persist();",
    "export const e = () => globalThis.window.localStorage;",
    "export const f = () => window[`IDBKeyRange`];",
  ].join("\n");
  assert.deepEqual(
    await fired("src/fixture.ts", platform),
    Array(6).fill("faden/one-place-for-platform"),
  );
  const allowed = [
    "export const a = () => window.navigator.onLine;",
    "export const b = () => window.innerWidth;",
    'export const c = (name: string) => (window as any)[name + "x"];',
  ].join("\n");
  assert.deepEqual(await fired("src/fixture.ts", allowed), []);
  const core = [
    'export const a = () => globalThis.fetch("a");',
    "export const b = () => window.document.title;",
    "export const c = () => self.matchMedia;",
  ].join("\n");
  assert.deepEqual(
    await fired("src/store/fixture.ts", core),
    Array(3).fill("faden/core-is-pure"),
    "one each, even where two names are banned",
  );
});

test("imports are found the way the build finds them", async () => {
  assert.deepEqual(
    await fired("src/storage/fixture.ts", 'import { App } from "../App.js";'),
    ["faden/platform-not-ui"],
  );
  assert.deepEqual(
    await fired(
      "src/settings/Fixture.tsx",
      'import { load } from "/src/store/saved";',
    ),
    ["faden/ui-not-storage"],
  );
  assert.deepEqual(
    await fired("src/store/fixture.ts", 'import { uid } from "../id.js";'),
    [],
  );
  assert.deepEqual(
    await fired("src/store/fixture.ts", 'import "../../server";'),
    ["faden/core-is-pure"],
    "a folder, by the index.js in it",
  );
  assert.deepEqual(
    await fired(
      "src/store/fixture.ts",
      'import type { DesktopBridge } from "src/desktop";',
    ),
    ["faden/core-is-pure"],
    "a name from the repository root, as tsconfig.json's baseUrl allows",
  );
  const elsewhere = [
    'import icon from "/favicon.svg?url";',
    'import { x } from "../nowhere";',
    "export const a = () => import(`./\\0`);",
    "export { icon, x };",
  ].join("\n");
  assert.deepEqual(
    await fired("src/store/fixture.ts", elsewhere),
    [],
    "an import that leads to no file here isn't a boundary matter",
  );
  assert.deepEqual(
    await fired(
      "src/store/fixture.ts",
      [
        "const require = (label: string) => label;",
        'export const a = require("../App");',
      ].join("\n"),
    ),
    [],
    "a require the file declares itself loads nothing",
  );
});

test("TypeScript's wrappers don't hide a global", async () => {
  const code = [
    "export const a = () => navigator!.storage;",
    'export const b = () => (window satisfies Window)["localStorage"];',
    "export const c = () => (window as Window).fadenDesktop;",
    "export const d = () => (<Window>window).indexedDB;",
    "export const e = () => window?.navigator!.serviceWorker;",
    "export const f = () => (globalThis.window as Window).localStorage;",
    "export const g = () => (window as Window).navigator.storage;",
  ].join("\n");
  assert.deepEqual(
    await fired("src/fixture.ts", code),
    Array(7).fill("faden/one-place-for-platform"),
  );
});

test("imports written in other fixed forms are checked too", async () => {
  const screen = [
    "export const a = () => import(`../historyStorage`);",
    'export { SAVED_ELSEWHERE } from "../historyStorage";',
    'export { type Commit } from "../historyStorage";',
    'export type { HistoryRecord } from "../historyStorage";',
  ].join("\n");
  assert.deepEqual(
    await fired("src/settings/Fixture.tsx", screen),
    Array(2).fill("faden/ui-not-storage"),
  );
  const core = [
    'export type Bridge = import("../desktop").DesktopBridge;',
    'import desktop = require("../desktop");',
    "export const b = desktop;",
  ].join("\n");
  assert.deepEqual(await fired("src/store/fixture.ts", core), [
    "faden/core-is-pure",
    "faden/core-is-pure",
    "faden/one-place-for-platform",
  ]);
  const computed = [
    "declare const name: string;",
    "export const a = () => import(name);",
    "export const b = () => require(1);",
    "export const c = () => import(`../${name}`);",
  ].join("\n");
  assert.deepEqual(await fired("src/store/fixture.ts", computed), []);
});

test("every kind of desktop script, and every screen file, is covered", async () => {
  assert.deepEqual(
    await fired("desktop/fixture.mjs", 'import { uid } from "../src/id.ts";'),
    ["faden/desktop-apart"],
  );
  assert.deepEqual(
    await fired(
      "desktop/fixture.cjs",
      'const { uid } = require("../src/id.ts");',
    ),
    ["faden/desktop-apart"],
  );
  assert.deepEqual(
    await fired("src/core/Fixture.tsx", "export const A = () => <div />;"),
    ["faden/core-is-pure"],
  );
  assert.deepEqual(
    await fired(
      "src/storage/fixture.ts",
      'import { useLeaving } from "../useLeaving";',
    ),
    ["faden/platform-not-ui"],
    "a hook on the screen list counts as screen code",
  );
});

test("a comment in the code can't turn a rule off", async () => {
  const code = [
    "// eslint-disable-next-line",
    "export const width = () => window.innerWidth;",
  ].join("\n");
  const rules = await fired("src/store/fixture.ts", code);
  assert.ok(rules.includes("faden/core-is-pure"));
});

test("every old exception names a file that still exists", () => {
  // The linter flags an exception that no longer occurs, but not one for a
  // file that was deleted or renamed: its entry would wait for a new file of
  // the same name.
  const file = new URL("../eslint-suppressions.json", import.meta.url);
  for (const path of Object.keys(JSON.parse(readFileSync(file, "utf8"))))
    assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), path);
});
