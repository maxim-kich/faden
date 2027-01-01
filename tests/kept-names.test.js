// Names that must never change, in one place. Faden was called Margin while
// it was built, and many of these still say so on purpose:
//
// - Stored writing and settings: the browser finds what a writer saved by
//   these keys. A renamed key opens the app without it.
// - Hooks for a writer's custom CSS: the classes and element ids saved style
//   sheets can target. We can't see or change those style sheets.
// - Installed copies: the offline worker's cache prefix and the message open
//   tabs of an older version send it to update.
// - Names shared with checkouts of other ages and with the Mac: the check
//   queue's folder, the names crash clean-up looks for, and the Mac's folder
//   with its lock, PAUSE and MAX_WORKERS.
//
// Each is defined with a comment pointing here. Never change one to make
// this test pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./load-ts.js";

globalThis.window ??= {};
const H = await loadTs("historyStorage.ts");
const R = await loadTs("store/records.ts");
const S = await loadTs("store/saved.ts");
const F = await loadTs("flags.ts");
const A = await loadTs("platform/ai.ts");
const AS = await loadTs("platform/aiSecrets.ts");
const AO = await loadTs("platform/aiSwitch.ts");
const DS = await loadTs("platform/dictationSettings.ts");
const DO = await loadTs("platform/dictationSwitch.ts");
const K = await loadTs("core/account/kept.ts");
const N = await loadTs("core/sync/notes.ts");
const P = await loadTs("sync/progress.ts");
const SK = await loadTs("platform/speech/kept.ts");
const { BUILT_IN_THEMES, DEFAULT_THEME_ID } = await loadTs("appearance.ts");

test("stored writing keeps its keys", () => {
  assert.equal(H.WORKSPACE_KEY, "margin.workspace.v1");
  assert.equal(H.HISTORY_PREFIX, "margin.history.v1.");
  assert.equal(H.SAVE_ID_KEY, "margin.saveId.v1");
  assert.equal(H.RESTORE_COPY_PREFIX, "margin.beforeRestore.v1.");
  assert.equal(H.RESTORE_PENDING_PREFIX, "margin.beforeRestorePending.v1.");
  assert.equal(S.MOVED_KEY, "margin.workspace.v1.beforeRecords");
  assert.equal(S.RECORDS_PREFIX, "faden.");
  assert.equal(S.BATCH_KEY, "faden-batch");
  assert.equal(R.FORMAT_KEY, "faden.format");
  assert.equal(F.FLAGS_KEY, "faden.flags");
});

test("Settings → AI keeps its keys on this device", () => {
  assert.equal(A.AI_KEY_KEY, "faden.ai.key");
  assert.equal(A.AI_SETTINGS_KEY, "faden.ai.settings");
  assert.equal(A.AI_CONNECTION_KEY, "faden.ai.provider");
  assert.equal(A.AI_CUSTOM_KEY_KEY, "faden.ai.customKey");
  assert.equal(A.AI_PROVIDERS_KEY, "faden.ai.providers");
  assert.equal(A.AI_KEY_PREFIX, "faden.ai.key.");
  assert.equal(A.AI_SECRET_PREFIX, "faden.ai.secret.");
  assert.equal(AS.SECRETS_DB, "faden-ai");
  assert.equal(AO.AI_ON_KEY, "faden.ai.on");
});

test("dictation's choices keep their key on this device", () => {
  assert.equal(DS.DICTATION_KEY, "faden.dictation");
  assert.equal(DO.DICTATION_ON_KEY, "faden.dictation.on");
});

test("downloaded languages keep their cache and their names in it", () => {
  // Another name would leave 30 MB and more behind, and download them again.
  assert.equal(SK.SPEECH_CACHE, "faden-speech");
  assert.equal(SK.keyOf({ sum: "abc" }), "https://speech.invalid/abc");
});

test("kept proofreads keep their names on this device", async () => {
  // The store's module opens its database as it loads: read its names.
  const text = readFileSync(
    new URL("../src/platform/proofreadStore.ts", import.meta.url),
    "utf8",
  );
  assert.match(text, /PROOFREADS_DATABASE = "faden-proofreads";/);
  assert.match(text, /PROOFREADS_STORE = "proofreads";/);
});

test("the trash keeps its names on this device", () => {
  // Under another name, what a writer deleted by mistake would be out of
  // reach, and stay in the browser for good.
  const text = readFileSync(
    new URL("../src/platform/trash.ts", import.meta.url),
    "utf8",
  );
  assert.match(text, /TRASH_DATABASE = "faden-trash";/);
  assert.match(text, /TRASH_STORE = "files";/);
});

test("an account's sign-in and keys keep their names on this device", () => {
  // Under other names a device would be signed out, and without the keys that
  // open what it synced.
  const text = readFileSync(
    new URL("../src/platform/account/store.ts", import.meta.url),
    "utf8",
  );
  assert.match(text, /ACCOUNT_DATABASE = "faden-account";/);
  assert.match(text, /ACCOUNT_STORE = "kept";/);
  const start = readFileSync(
    new URL("../src/platform/account/start.ts", import.meta.url),
    "utf8",
  );
  assert.match(start, /ACCOUNT_KEY = "faden.account";/);
  const set = "ab".repeat(16);
  const names = K.recordsOf({
    session: {},
    keys: new Map([[set, {}]]),
    asked: {},
  });
  assert.deepEqual([...names.keys()], ["session", `key.${set}`, "asked"]);
});

test("sync's notes keep their names on this device", () => {
  // Under other names a device wouldn't know what it sent itself.
  const text = readFileSync(
    new URL("../src/platform/sync/notes.ts", import.meta.url),
    "utf8",
  );
  assert.match(text, /SYNC_DATABASE = "faden-sync";/);
  assert.match(text, /SYNC_STORE = "notes";/);
  const set = "ab".repeat(16);
  const one = new Map([["x", {}]]);
  const progress = {
    ...P.noProgress(),
    files: one,
    versions: one,
    sentVersions: new Map([["x", []]]),
    sent: new Map([["x", [{ print: "p", markdown: "" }]]]),
  };
  const names = N.changesOf(null, {
    set,
    progress,
    keys: new Map([["x", "k"]]),
    unread: one,
    joined: {},
  });
  assert.equal(N.aboutName(set), `${set}.about`);
  assert.equal(N.joinedName(set), `${set}.joined`);
  assert.equal(N.laterName(set), `${set}.later`);
  assert.deepEqual([N.SPARED, N.RESTORED], ["spared", "restored"]);
  assert.deepEqual(
    [...names.keys()],
    [
      "file.x",
      "version.x",
      "prints.x",
      "sent.x",
      "text.x",
      "key.x",
      "unread",
      "list",
      "settings",
      "joined",
      "rest",
    ].map((name) => `${set}.${name}`),
  );
});

test("each file's view keeps its key on this device", () => {
  const text = readFileSync(
    new URL("../src/platform/sourceViews.ts", import.meta.url),
    "utf8",
  );
  assert.match(text, /SOURCE_VIEWS_KEY = "faden.sourceViews";/);
});

test("the open Scroll keeps its key on this device", () => {
  const text = readFileSync(
    new URL("../src/platform/openScroll.ts", import.meta.url),
    "utf8",
  );
  assert.match(text, /OPEN_SCROLL_KEY = "faden.openScroll";/);
});

test("who joined the waitlist keeps its key on this device", () => {
  const text = readFileSync(
    new URL("../src/platform/waitlist.ts", import.meta.url),
    "utf8",
  );
  assert.match(text, /WAITLIST_KEY = "faden.waitlist";/);
});

test("each Scroll's view keeps its key on this device", () => {
  const text = readFileSync(
    new URL("../src/platform/scrollSourceViews.ts", import.meta.url),
    "utf8",
  );
  assert.match(text, /SCROLL_SOURCE_VIEWS_KEY = "faden.scrollSourceViews";/);
});

test("records keep their keys, made and read back by the code's own builders", () => {
  const s = { workspace: "w1", person: "p1", device: "d1" };
  const expected = {
    workspace: [[], "faden.w.w1.workspace"],
    settings: [[], "faden.w.w1.settings"],
    node: [["n"], "faden.w.w1.node.n"],
    folder: [["f"], "faden.w.w1.folder.f"],
    body: [["n"], "faden.w.w1.body.n"],
    version: [["n", "v"], "faden.w.w1.version.n.v"],
    source: [["x"], "faden.w.w1.source.x"],
    targets: [[], "faden.w.w1.u.p1.targets"],
    assistant: [[], "faden.w.w1.u.p1.assistant"],
    mine: [["n"], "faden.w.w1.u.p1.doc.n"],
    prefs: [[], "faden.u.p1.prefs"],
    goals: [[], "faden.u.p1.goals"],
    day: [["2026-12-04", "t"], "faden.u.p1.day.2026-12-04.t"],
    goal: [["2026-12-04"], "faden.u.p1.goal.2026-12-04"],
    open: [[], "faden.w.w1.d.d1.open"],
    file: [["n"], "faden.w.w1.d.d1.file.n"],
  };
  assert.deepEqual(Object.keys(R.keys).sort(), Object.keys(expected).sort());
  for (const [kind, [ids, key]] of Object.entries(expected)) {
    assert.equal(R.keys[kind](s, ...ids), key, kind);
    assert.equal(R.parseKey(key)?.kind, kind, `${key} reads back`);
  }
  assert.equal(R.keys.node(s, "a.b"), "faden.w.w1.node.a~002eb");
});

test("saved appearance keeps its theme id", () => {
  assert.equal(DEFAULT_THEME_ID, "margin");
  assert.equal(BUILT_IN_THEMES[0].id, "margin");
});

// Not exported, or not code the tests can load: their definitions.
const DEFINED = {
  "src/storage/storageStatus.ts": [
    'const BACKUP_KEY = "margin.lastBackup";',
    'const DECLINED_KEY = "margin.storageDeclined";',
    'createStore("keyval-store", "keyval")',
    'name.startsWith("margin-")',
  ],
  "src/historyStorage.ts": ['createStore("keyval-store", "keyval")'],
  "src/ExportDialog.tsx": ['const KEY = "margin.export";'],
  "src/applyAppearance.ts": [
    'const BOOT_KEY = "margin.appearance.v1";',
    'const THEME_STYLE_ID = "margin-theme";',
    'const CUSTOM_CSS_ID = "margin-custom-css";',
  ],
  "public/first-paint.js": ['localStorage.getItem("margin.appearance.v1")'],
  "src/typewriter.ts": ['TYPEWRITER_CLASS = "margin-typewriter";'],
  "src/useWritingFocus.tsx": ['classList.toggle("margin-fullscreen"'],
  "desktop/backups.js": [
    "const NAME = /^faden-workspace-\\d{8}-\\d{6}-\\d{3}\\.json$/;",
  ],
  "pwa/service-worker.js": [
    'const PREFIX = "margin-";',
    'event.data === "margin:activate"',
  ],
  "src/offline/offline.ts": ['waiting.postMessage("margin:activate");'],
  "scripts/check-queue.mjs": [
    'path.join(os.userInfo().homedir, ".cache", "margin-check")',
    "`--unit=margin-check-${id}-${++scopes}`",
    "cgroup.includes(`/margin-check-${id}-`)",
    "env.includes(`MARGIN_CHECK_RUN=${id}`)",
  ],
  "scripts/check-supervisor.mjs": ["MARGIN_CHECK_RUN: turn.id,"],
  "scripts/mac-share.mjs": [
    '"~/margin-check"',
    'export const attemptVar = "MARGIN_CHECK_ATTEMPT";',
  ],
};
for (const [file, names] of Object.entries(DEFINED))
  test(`${file} keeps the names it shares`, () => {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    for (const name of names)
      assert.ok(source.includes(name), `${file} no longer has ${name}`);
  });
