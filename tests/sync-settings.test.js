import assert from "node:assert/strict";
import { test } from "node:test";
import {
  at,
  both,
  file,
  makeDevice,
  makeServer,
  plain,
} from "./sync-devices.js";
import { loadTs } from "./load-ts.js";

const { setDailyGoal, setTarget, removeTarget } = await loadTs("goals.ts");
const { assignBinding } = await loadTs("keybindings.ts");

/** What the writer changes in Settings and under a file. */
const set = (d, settings) =>
  (d.w = { ...d.w, settings: { ...d.w.settings, ...settings } });
const shortcut = (d, command, keys) =>
  set(d, {
    keybindings: assignBinding(d.w.settings.keybindings, command, keys, true),
  });
const setGoals = (d, change) =>
  (d.w = { ...d.w, goals: change(d.w.goals ?? {}) });
const daily = (d, words) =>
  setGoals(d, (g) => setDailyGoal(g, words, new Date(at(0))));
const target = (d, id, words, deadline) =>
  setGoals(d, (g) =>
    setTarget(g, { scope: "doc", id, words, ...(deadline && { deadline }) }),
  );
const noTarget = (d, id) =>
  setGoals(d, (g) => removeTarget(g, { scope: "doc", id }));
const goalOf = (d) => d.w.goals?.daily;
const targetsOf = (d) =>
  Object.fromEntries((d.w.goals?.targets ?? []).map((t) => [t.id, t.words]));
const keysOf = (d) => d.w.settings.keybindings ?? {};
const automatic = (id) => ({ id, markdown: "Before", at: at(0) });

test("a goal, a target and a shortcut from the Mac are on the iPhone too", () => {
  const { mac, iPhone } = both([file("a", "One")]);
  daily(mac, 500);
  target(mac, "a", 80_000, "2027-03-01");
  shortcut(mac, "focusMode", "mod+shift+y");
  mac.sync();
  iPhone.sync();
  assert.equal(goalOf(iPhone), 500);
  assert.deepEqual(iPhone.w.goals.targets, [
    { scope: "doc", id: "a", words: 80_000, deadline: "2027-03-01" },
  ]);
  assert.deepEqual(keysOf(iPhone), { focusMode: "mod+shift+y" });
});

test("different settings changed on two devices are both there, also what was taken away", () => {
  const { mac, iPhone } = both([file("a", "One"), file("b", "Two")]);
  daily(mac, 500);
  target(mac, "a", 1000);
  shortcut(mac, "focusMode", "mod+shift+y");
  mac.sync();
  iPhone.sync();
  daily(iPhone, 700);
  shortcut(iPhone, "history", null);
  noTarget(mac, "a");
  target(mac, "b", 2000);
  shortcut(mac, "focusMode", "mod+shift+f");
  mac.sync();
  iPhone.sync();
  mac.sync();
  for (const d of [mac, iPhone]) {
    assert.equal(goalOf(d), 700);
    assert.deepEqual(targetsOf(d), { b: 2000 });
    assert.equal(keysOf(d).history, null);
  }
  assert.deepEqual(keysOf(mac), keysOf(iPhone));
});

test("if both devices changed the same setting, the one that synced first stands on both", () => {
  const { mac, iPhone } = both([file("a", "One")]);
  daily(mac, 500);
  daily(iPhone, 800);
  mac.sync();
  iPhone.sync();
  mac.sync();
  assert.deepEqual([goalOf(mac), goalOf(iPhone)], [500, 500]);
});

test("looks, dictation and folder targets stay on their device", () => {
  const { mac, iPhone } = both([file("a", "One")]);
  const folder = { scope: "folder", id: "Notes", words: 5 };
  set(mac, { fontSize: 22 });
  setGoals(mac, () => ({
    targets: [folder],
    days: { "2026-12-28": { words: 9 } },
  }));
  daily(iPhone, 300);
  iPhone.sync();
  mac.sync();
  iPhone.sync();
  assert.equal(iPhone.w.settings.fontSize, undefined);
  assert.equal(iPhone.w.goals.targets, undefined);
  assert.equal(iPhone.w.goals.days, undefined);
  assert.equal(mac.w.settings.fontSize, 22);
  assert.deepEqual(mac.w.goals, {
    targets: [folder],
    days: { "2026-12-28": { words: 9 } },
    daily: 300,
  });
});

test("nothing changed: the writing stays the same object, and nothing is sent", () => {
  const { mac, server } = both([file("a", "One")]);
  target(mac, "a", 10);
  mac.sync();
  const [{ w }, took] = [mac, server.took.length];
  mac.sync();
  assert.equal(mac.w, w);
  assert.equal(server.took.length, took);
});

test("versions are kept for the longer time, if both devices chose one", () => {
  for (const [first, second] of [
    [7, 365],
    [365, 7],
  ]) {
    const { mac, iPhone } = both([file("a", "One")]);
    set(mac, { keepVersionsDays: first });
    set(iPhone, { keepVersionsDays: second });
    mac.sync();
    iPhone.sync();
    mac.sync();
    for (const d of [mac, iPhone])
      assert.equal(d.w.settings.keepVersionsDays, 365);
  }
});

test("a shorter time chosen on one device counts, the other one chose nothing", () => {
  const { mac, iPhone } = both([file("a", "One")]);
  set(mac, { keepVersionsDays: 7 });
  mac.sync();
  iPhone.sync();
  assert.equal(iPhone.w.settings.keepVersionsDays, 7);
});

test("a device that joins takes the account's settings, and adds its own", () => {
  const { mac, server } = both([file("a", "One")]);
  daily(mac, 500);
  mac.sync();
  const iPad = makeDevice("iPad", server, [file("c", "Three")]);
  daily(iPad, 100);
  target(iPad, "c", 900);
  iPad.sync();
  mac.sync();
  for (const d of [mac, iPad]) {
    assert.equal(goalOf(d), 500);
    assert.deepEqual(targetsOf(d), { c: 900 });
  }
});

test("a device that joins never makes versions go earlier, on it or on the others", () => {
  const joined = (theirs, own, revisions) => {
    const { mac, server } = both([file("a", "One")]);
    set(mac, { keepVersionsDays: theirs });
    mac.sync();
    const iPad = makeDevice("iPad", server, [
      file("c", "Three", { revisions }),
    ]);
    set(iPad, { keepVersionsDays: own });
    iPad.sync();
    mac.sync();
    const [a, b] = [mac, iPad].map((d) => d.w.settings.keepVersionsDays);
    assert.equal(a, b);
    return a;
  };
  assert.equal(joined(7, 90), 90);
  assert.equal(joined(90, 7), 90);
  // Nothing chosen is 30 days, for whoever has such versions.
  assert.equal(joined(undefined, 7), 30);
  assert.equal(joined(7, undefined, [automatic("v")]), 30);
  assert.equal(joined(7, undefined), 7);
  assert.equal(joined(undefined, undefined, [automatic("v")]), undefined);
});

test("what a newer app set is kept as it came, and sent on", () => {
  const { mac, iPhone, server } = both([file("a", "One")]);
  const key = plain.unitKey({ kind: "settings" });
  const newer = {
    kind: "settings",
    format: 1,
    entries: {
      "shortcut fly": "mod+9",
      dailyGoal: { words: 500, days: [1, 2] },
      keepVersionsDays: 180,
      "target file a": { words: 100, unit: "pages" },
      rhythm: [1, { a: null }],
    },
  };
  server.take({ unit: newer, base: server.rows.get(key).rev });
  mac.sync();
  assert.deepEqual(targetsOf(mac), { a: 100 });
  assert.equal(goalOf(mac), undefined);
  assert.equal(mac.w.settings.keepVersionsDays, undefined);
  shortcut(mac, "history", null);
  mac.sync();
  iPhone.sync();
  assert.deepEqual(server.rows.get(key).unit, {
    ...newer,
    entries: { ...newer.entries, "shortcut history": null },
  });
  // Until the writer changes it here.
  daily(iPhone, 400);
  iPhone.sync();
  assert.deepEqual(server.rows.get(key).unit.entries, {
    ...newer.entries,
    dailyGoal: 400,
    "shortcut history": null,
  });
});

test("the answer got lost: what the writer changed since stands", () => {
  const { mac, iPhone } = both([file("a", "One")]);
  daily(mac, 500);
  mac.sync("before the answers");
  daily(mac, 600);
  target(mac, "a", 50);
  mac.sync();
  iPhone.sync();
  assert.deepEqual([goalOf(mac), goalOf(iPhone)], [600, 600]);
  assert.deepEqual(targetsOf(iPhone), { a: 50 });
  assert.deepEqual(mac.s.sentSettings, []);
});

test("the answer got lost and the other device changed something else: what was changed here since stands", () => {
  const { mac, iPhone } = both([file("a", "One")]);
  daily(mac, 500);
  mac.sync("before the answers");
  iPhone.sync();
  target(iPhone, "a", 50);
  iPhone.sync();
  daily(mac, 600);
  mac.sync();
  iPhone.sync();
  for (const d of [mac, iPhone]) {
    assert.equal(goalOf(d), 600);
    assert.deepEqual(targetsOf(d), { a: 50 });
  }
});

test("the first answer got lost: a shorter time chosen since stands", () => {
  const server = makeServer(plain);
  const mac = makeDevice("Mac", server, [file("a", "One")]);
  set(mac, { keepVersionsDays: 365 });
  mac.sync("before the answers");
  set(mac, { keepVersionsDays: 7 });
  mac.sync();
  assert.equal(mac.w.settings.keepVersionsDays, 7);
});

test("targets of hundreds of files: a device that joins keeps its own, and none is lost", () => {
  const server = makeServer(plain);
  const mac = makeDevice("Mac", server, [file("a", "One")]);
  for (let i = 0; i < 300; i++) target(mac, `f${i}`, 100 + i);
  mac.sync();
  const iPad = makeDevice("iPad", server, [file("b", "Two")]);
  target(iPad, "b", 555);
  iPad.sync();
  mac.sync();
  for (const d of [mac, iPad]) {
    assert.equal(Object.keys(targetsOf(d)).length, 301);
    assert.equal(targetsOf(d).b, 555);
  }
  const { w } = mac;
  mac.sync();
  assert.equal(mac.w, w);
});

test("stopping while settings are saved changes nothing about the result", () => {
  for (const stop of [
    "before the writing is saved",
    "after the writing is saved",
  ]) {
    const { mac, iPhone } = both([file("a", "One")]);
    daily(mac, 500);
    set(mac, { keepVersionsDays: 90 });
    mac.sync();
    target(iPhone, "a", 70);
    iPhone.sync(stop);
    iPhone.sync();
    mac.sync();
    for (const d of [mac, iPhone]) {
      assert.equal(goalOf(d), 500);
      assert.equal(d.w.settings.keepVersionsDays, 90);
      assert.deepEqual(targetsOf(d), { a: 70 });
    }
  }
});

test("a goal changed while another one is being saved goes to the other device", () => {
  const { mac, iPhone } = both([file("a", "One")]);
  daily(mac, 500);
  mac.sync();
  iPhone.onSaved = () => daily(iPhone, 900);
  iPhone.sync();
  mac.sync();
  assert.deepEqual([goalOf(mac), goalOf(iPhone)], [900, 900]);
});

test("after a restore of the server, what only one device has is still there", () => {
  const { mac, iPhone, server } = both([file("a", "One")]);
  daily(mac, 500);
  mac.sync();
  const key = plain.unitKey({ kind: "settings" });
  const backup = server.rows.get(key);
  target(mac, "a", 60);
  mac.sync();
  iPhone.sync();
  server.rows.set(key, backup);
  for (const d of [mac, iPhone, mac]) {
    if (!d.s.restored) d.s = plain.afterRestore(d.s, 1, at(5));
    d.sync();
  }
  for (const d of [mac, iPhone]) {
    assert.equal(goalOf(d), 500);
    assert.deepEqual(targetsOf(d), { a: 60 });
  }
});

/** As the first version: settings stay on each device. */
const withoutSettings = (...devices) => {
  for (const d of devices) d.hasSettings = false;
};
const settingsKey = plain.unitKey({ kind: "settings" });

test("until settings travel, nothing of them is sent, nor taken in", () => {
  const server = makeServer(plain);
  const mac = makeDevice("Mac", server, [file("a", "One")]);
  const iPhone = makeDevice("iPhone", server, []);
  withoutSettings(mac, iPhone);
  daily(mac, 500);
  target(mac, "a", 1000);
  shortcut(mac, "focusMode", "mod+shift+y");
  set(mac, { keepVersionsDays: 90 });
  mac.sync();
  daily(iPhone, 700);
  iPhone.sync();
  mac.write("a", "One, changed.", 2);
  mac.sync();
  iPhone.sync();
  assert.deepEqual(server.took, ["file Title of a", "list", "file Title of a"]);
  // Not in anything else that was sent either.
  assert.doesNotMatch(
    JSON.stringify([...server.rows]),
    /settings|goal|target|shortcut|keepVersions|focusMode/i,
  );
  assert.equal(iPhone.docs.a.markdown, "One, changed.");
  assert.deepEqual([goalOf(mac), goalOf(iPhone)], [500, 700]);
  assert.deepEqual(targetsOf(iPhone), {});
  for (const d of [mac, iPhone]) {
    assert.equal(d.s.settings, undefined);
    assert.deepEqual(d.s.sentSettings, []);
  }
});

test("a newer app's settings are passed over, stay on the server, and are there once settings travel", () => {
  const { server, mac, iPhone } = both([file("a", "One")]);
  const old = makeDevice("iPad", server, []);
  withoutSettings(old);
  const newer = {
    kind: "settings",
    format: 1,
    entries: { dailyGoal: 500, rhythm: [1, { a: null }] },
  };
  server.take({ unit: newer, base: server.rows.get(settingsKey).rev });
  daily(old, 300);
  target(old, "a", 40);
  const row = () => JSON.stringify(server.rows.get(settingsKey));
  const before = row();
  old.sync();
  old.write("a", "One, from the iPad.", 2);
  old.sync();
  assert.equal(row(), before);
  assert.equal(goalOf(old), 300);
  mac.sync();
  assert.equal(mac.docs.a.markdown, "One, from the iPad.");
  assert.equal(goalOf(mac), 500);
  // The app is updated: as on a device that joins.
  old.hasSettings = true;
  old.sync();
  iPhone.sync();
  mac.sync();
  for (const d of [old, mac, iPhone]) {
    assert.equal(goalOf(d), 500);
    assert.deepEqual(targetsOf(d), { a: 40 });
  }
  assert.deepEqual(server.rows.get(settingsKey).unit.entries.rhythm, [
    1,
    { a: null },
  ]);
});
