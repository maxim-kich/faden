// A whole round of sync (src/sync/round.ts, progress.ts), as a writer meets it:
// what goes where, what comes back, and what a stop in the middle leaves.
import test from "node:test";
import assert from "node:assert/strict";
import { loadChanged } from "./load-ts.js";
import {
  plain,
  at,
  file,
  named,
  makeServer,
  makeDevice,
  both,
} from "./sync-devices.js";
import { RULES, simulation } from "./sync-sim.js";
const DAY = 24 * 60;

test("what is written on one device is on the other after a round", () => {
  const { mac, iPhone, server } = both([
    file("a", "It was raining.", { revisions: [named("v1", "It rained.")] }),
  ]);
  assert.equal(iPhone.docs.a.markdown, "It was raining.");
  assert.deepEqual(iPhone.named("a"), ["Draft"]);
  iPhone.write("a", "It was pouring.");
  iPhone.sync();
  mac.sync();
  assert.equal(mac.docs.a.markdown, "It was pouring.");
  // A round without news sends nothing.
  const { length } = server.took;
  mac.sync();
  iPhone.sync();
  assert.equal(server.took.length, length);
});

test("a named version is on the server before the file that replaces its text", () => {
  const { server } = both([
    file("a", "New.", { revisions: [named("v1", "Old.")] }),
  ]);
  assert.deepEqual(server.took, [
    "version",
    "file Title of a",
    "list",
    "settings",
  ]);
});

test("the file written last is sent first, each right after its named versions", () => {
  const { server } = both([
    file("a", "Old.", { revisions: [named("v1", "Older.")] }),
    file("b", "New.", { updated: at(9), revisions: [named("v2", "Newer.")] }),
  ]);
  assert.deepEqual(server.took, [
    "version",
    "file Title of b",
    "version",
    "file Title of a",
    "list",
    "settings",
  ]);
});

test("nothing is missed when a file changes again while it is being fetched", () => {
  const { mac, iPhone } = both([file("a", "One."), file("b", "Other.")]);
  iPhone.write("a", "Two.", 2);
  iPhone.sync();
  mac.page = 1;
  mac.onListed = () => {
    iPhone.write("b", "Other, changed.", 3);
    iPhone.sync();
    iPhone.write("a", "Three.", 4);
    iPhone.sync();
  };
  mac.sync("after the writing is saved");
  // The Mac has the newest text already, and has read no further than before.
  assert.equal(mac.docs.a.markdown, "Three.");
  assert.equal(mac.docs.b.markdown, "Other.");
  mac.sync();
  assert.equal(mac.docs.b.markdown, "Other, changed.");
  assert.deepEqual(mac.named("a"), []);
});

test("version numbers of the server may jump, also while an answer is lost", () => {
  const { server, mac, iPhone } = both([
    file("a", "One.", { revisions: [named("v1", "Zero.")] }),
    file("b", "Other."),
  ]);
  server.from = 2 ** 32;
  mac.write("a", "Two.", 2);
  mac.change("a", { revisions: [named("v1", "Zero.", "Anew")] });
  mac.sync("before the answers");
  mac.write("a", "Three.", 3);
  for (const d of [mac, iPhone]) d.sync();
  assert.equal(iPhone.docs.a.markdown, "Three.");
  assert.deepEqual(iPhone.named("a"), ["Anew"]);
  // What was taken is noted by its number: the next send builds on it at once.
  const { length } = server.took;
  mac.write("a", "Four.", 4);
  mac.round("before the answers");
  assert.equal(server.took.length, length + 1);
  server.from = 2 ** 33;
  iPhone.sync();
  iPhone.delete("a");
  for (const d of [iPhone, mac]) d.sync();
  mac.bringBack("a");
  for (const d of [mac, iPhone]) d.sync();
  assert.equal(iPhone.docs.a.markdown, "Four.");
});

test("a version the server took after the deletion keeps its file", () => {
  const { mac, iPhone, server } = both([
    file("a", "One."),
    file("b", "Other."),
  ]);
  mac.change("a", { revisions: [named("v1", "Zero.")] });
  const { sends, progress } = plain.planSends(mac.w, mac.s, "Mac", () => "x");
  iPhone.delete("a");
  iPhone.sync();
  const [out] = sends;
  mac.s = plain.accepted(progress, out, server.take(out).rev);
  for (const d of [mac, iPhone]) d.sync();
  for (const d of [mac, iPhone]) {
    assert.equal(d.docs.a?.markdown, "One.");
    assert.deepEqual(d.named("a"), ["Draft"]);
  }
  // Once the list has told of it, a deletion takes it along.
  iPhone.delete("a");
  for (const d of [iPhone, mac]) d.sync();
  assert.equal(mac.docs.a, undefined);
});

test("a device fetches nothing of what it sent itself, and a later deletion takes that along", () => {
  for (const page of [1, 2, Infinity])
    for (const isSynced of [true, false]) {
      const server = makeServer(plain);
      const docs = ["a", "b"].map((id) =>
        file(id, "One.", { revisions: [named("v1", "Zero.")] }),
      );
      const mac = makeDevice("Mac", server, docs);
      Object.assign(mac, { skips: true, page });
      const { sends, progress } = plain.planSends(
        mac.w,
        mac.s,
        "Mac",
        () => "x",
      );
      mac.s = progress;
      for (const out of sends)
        mac.s = plain.accepted(mac.s, out, server.take(out).rev);
      if (isSynced) mac.sync();
      assert.equal(mac.fetched, 0);
      // Else the deletion is in the same list as what was sent.
      const iPhone = makeDevice("iPhone", server, []);
      iPhone.sync();
      iPhone.delete("a");
      iPhone.sync();
      mac.sync();
      assert.equal(mac.docs.a, undefined);
      assert.deepEqual(mac.named("b"), ["Draft"]);
    }
});

test("what is missing or newer is fetched, also if this device sent it", () => {
  const { mac, iPhone } = both([
    file("a", "One.", {
      revisions: [named("v1", "Zero."), named("v2", "Half.")],
    }),
    file("b", "Other."),
  ]);
  mac.skips = true;
  mac.s = { ...mac.s, cursor: 0 };
  mac.lose("b");
  mac.change("a", { revisions: [named("v2", "Half.")] });
  iPhone.write("a", "Two.");
  iPhone.change("a", {
    revisions: [named("v1", "Zero."), named("v2", "Half.", "Second")],
  });
  iPhone.sync();
  mac.sync();
  assert.equal(mac.docs.a.markdown, "Two.");
  assert.deepEqual(mac.named("a").sort(), ["Draft", "Second"]);
  assert.equal(mac.docs.b.markdown, "Other.");
});

test("only versions that whoever deleted the file knew lose their text", () => {
  const { mac, iPhone, server } = both([
    file("a", "One.", { revisions: [named("v1", "Zero.")] }),
    file("b", "Other."),
  ]);
  mac.change("a", {
    revisions: [...mac.docs.a.revisions, named("v2", "Late.", "Late")],
  });
  const { sends } = plain.planSends(mac.w, mac.s, "Mac", () => "x");
  iPhone.delete("a");
  iPhone.sync();
  server.take(sends[0]);
  server.clean("a");
  const kindOf = (id) => server.rows.get(plain.versionKey("a", id)).unit.kind;
  assert.equal(kindOf("v1"), "emptied");
  assert.equal(kindOf("v2"), "version");
});

test("a version this device had no use for when its text was thrown away is sent all the same", async () => {
  const play = (rules) => {
    const { mac, iPhone, server } = both(
      [file("a", "One."), file("b", "Other.")],
      rules,
    );
    mac.change("a", { revisions: [named("v1", "Zero.")] });
    mac.sync("before the answers");
    iPhone.sync();
    // The Mac deletes the file as well, and hears of the rest much later.
    mac.delete("a");
    iPhone.delete("a");
    iPhone.sync();
    server.clean("a");
    mac.sync();
    assert.equal(mac.s.versions.has(rules.versionKey("a", "v1")), false);
    mac.bringBack("a");
    for (const d of [mac, iPhone]) d.sync();
    return iPhone.named("a");
  };
  assert.deepEqual(play(plain), ["Draft"]);
  // Without asking for what the server refused, it is refused again and again.
  const change = {
    path: "sync/round.ts",
    from: "rev > (revOf(key) ?? 0)",
    to: "false",
  };
  const without = {
    ...plain,
    ...(await loadChanged("sync/round.ts", [change])),
  };
  assert.throws(() => play(without), /a round without an end/);
});

test("each version of a deleted file is named to the server once", () => {
  const { mac, iPhone } = both([
    file("a", "One.", {
      revisions: [named("v1", "Zero."), named("v2", "Half.", "Second")],
    }),
    file("b", "Other."),
  ]);
  const names = (d) =>
    plain
      .planSends(d.w, d.s, "Mac", () => "x")
      .sends.find((x) => x.unit.kind === "deleted").versions;
  const keys = ["v1", "v2"].map((id) => plain.versionKey("a", id));
  mac.delete("a");
  assert.deepEqual(names(mac), keys);
  // More than one request can hold: the first went before the deletion.
  mac.s = plain.filed(mac.s, keys.slice(0, 1));
  assert.deepEqual(names(mac), keys.slice(1));
  mac.sync();
  mac.bringBack("a");
  const { revisions } = mac.docs.a;
  mac.change("a", {
    revisions: revisions.map((v) =>
      v.id === "v2" ? { ...v, name: "New" } : v,
    ),
  });
  for (const d of [mac, iPhone]) d.sync();
  // One sent anew since then has to be named anew.
  mac.delete("a");
  assert.deepEqual(names(mac), keys.slice(1));
});

test("after the server was restored, both sides are put together and nothing is deleted", () => {
  const { server, mac, iPhone } = both([
    file("a", "One."),
    file("b", "Other."),
    file("c", "Kept."),
    file("d", "Gone."),
  ]);
  const backup = new Map(server.rows);
  mac.write("a", "Two.", 2);
  mac.write("d", "Gone, and never sent.", 2);
  mac.delete("b");
  mac.delete("d");
  for (const d of [mac, iPhone]) d.sync();
  // Written since, and never sent.
  iPhone.write("a", "Three.", 3);
  // The server is as it was, and goes on with higher numbers.
  server.rows.clear();
  for (const [key, row] of backup) server.rows.set(key, row);
  server.from = 2 ** 32;
  for (const d of [mac, iPhone]) d.s = plain.afterRestore(d.s, 1, at(9));
  for (const d of [mac, iPhone, mac]) d.sync();
  for (const { docs, s } of [mac, iPhone]) {
    assert.equal(s.restored, 1);
    assert.equal(docs.a.markdown, "Three.");
    assert.ok(docs.a.revisions.some((v) => v.name && v.markdown === "Two."));
    assert.equal(docs.b.markdown, "Other.");
    // The same on both sides: no copy.
    assert.deepEqual(docs.c.revisions ?? [], []);
    assert.equal(docs.d.markdown, "Gone, and never sent.");
  }
});

test("what only the old notes can tell of the writer's doings is noted before a restore drops them", () => {
  const { mac } = both([
    file("a", "One.", { revisions: [named("v", "Zero.")] }),
    file("b", "Other."),
    file("c", "Never touched."),
  ]);
  // One file and its name, one that was sent without an answer, and one that
  // is only missing: nobody deleted that.
  const { a, b } = mac.docs;
  mac.s.sent.set("d", []);
  const docs = [
    { ...a, revisions: a.revisions.map((v) => ({ ...v, name: undefined })) },
  ];
  const trash = [
    { deletedAt: Date.parse(at(3)), doc: { ...b, markdown: "Other, more." } },
    { deletedAt: Date.parse(at(3)), doc: file("d", "New.") },
  ];
  const s = plain.notesAfterRestore(mac.s, docs, trash, 1, at(5));
  assert.equal(s.restored, 1);
  assert.deepEqual([...s.deleting.keys()], ["b", "d"]);
  assert.deepEqual([...s.cleared.keys()], [plain.versionKey("a", "v")]);
  assert.deepEqual([s.files.size, s.sent.size, s.cursor], [0, 0, 0]);
});

test("a file deleted again after it was brought back: its last words come back too after a restore", () => {
  const { server, mac } = both([file("a", "Old."), file("b", "Other.")]);
  const old = mac.docs.a;
  const other = [mac.docs.b];
  // Deleted and noted, and brought back in a round that stopped right after.
  mac.s = plain.noteDeletion(mac.s, "a", at(1));
  mac.s = plain.settle(mac.s, mac.w.docs, false);
  assert.equal(mac.s.files.get("a").trashed, false);
  // Written in, and deleted again.
  const doc = { ...old, markdown: "Old. And more.", updated: at(50) };
  const s = plain.settle(mac.s, other, false);
  const trash = [{ deletedAt: Date.parse(at(51)), doc }];
  const progress = plain.notesAfterRestore(s, other, trash, 1, at(52));
  const { workspace } = plain.planBatch({
    batch: "b",
    workspace: { ...mac.w, docs: other },
    progress,
    incoming: [
      { ...server.read(plain.fileKey("a")), listed: { rev: 1, seq: 1 } },
    ],
    keyOf: () => undefined,
    trashed: () => doc,
    device: "Mac",
    now: at(53),
    nameOf: () => ({ name: "Kept" }),
    isKept: () => true,
    blank: () => file("new", ""),
  });
  const back = workspace.docs.find((d) => d.id === "a");
  assert.equal(back.markdown, "Old. And more.");
});

test("the Welcome and an empty Untitled stay on their device until something is written", () => {
  const welcome = file("w", plain.welcomeMarkdown(false), {
    title: plain.WELCOME_TITLE,
  });
  const untitled = file("u", "", { title: "Untitled 2" });
  const { server, mac } = both([
    welcome,
    untitled,
    file("e", "", { title: "Ideas" }),
  ]);
  assert.deepEqual(server.took, ["file Ideas", "list", "settings"]);
  mac.write("w", `${welcome.markdown}\nMine.`);
  mac.write("u", "Mine too.");
  mac.sync();
  assert.deepEqual(server.took.slice(3).sort(), [
    "file Untitled 2",
    `file ${plain.WELCOME_TITLE}`,
    "list",
  ]);
});

test("typing on while sync saves is neither lost nor taken for a clash", () => {
  const { mac, iPhone } = both([file("a", "One.")]);
  iPhone.write("a", "Two.");
  iPhone.sync();
  // The Mac stored the new text, the writer typed on, and the app was closed
  // before the notes were.
  mac.sync("after the writing is saved");
  assert.equal(mac.docs.a.markdown, "Two.");
  mac.write("a", "Two. Three.", 5);
  mac.sync();
  assert.equal(mac.docs.a.markdown, "Two. Three.");
  assert.deepEqual(mac.named("a"), []);
  iPhone.sync();
  assert.equal(iPhone.docs.a.markdown, "Two. Three.");
  assert.deepEqual(iPhone.named("a"), []);
});

test("a stop before the writing is saved: the same is done again", () => {
  const { mac, iPhone } = both([file("a", "One.")]);
  iPhone.write("a", "Two.", 2);
  iPhone.sync();
  mac.write("a", "Mine.", 1);
  mac.sync("before the writing is saved");
  assert.equal(mac.docs.a.markdown, "Mine.");
  mac.sync();
  assert.equal(mac.docs.a.markdown, "Two.");
  assert.deepEqual(mac.named("a"), ["From Mac", "From iPhone"]);
});

test("a file never in common and in Trash, brought back after a stop: the text written in it since doesn't pass for the account's", () => {
  const server = makeServer(plain);
  const mac = makeDevice("Mac", server, [file("a", "On the Mac.")]);
  const own = [file("a", "On the iPhone."), file("b", "Other.")];
  const iPhone = makeDevice("iPhone", server, own);
  mac.sync();
  // Nobody has to be told: it was only here.
  iPhone.t.push({ id: "trash", deletedAt: 0, doc: iPhone.docs.a });
  iPhone.lose("a");
  iPhone.sync("before the writing is saved");
  iPhone.bringBack("a");
  iPhone.write("a", "On the iPhone, and more.", 5);
  for (const d of [iPhone, mac, iPhone]) d.sync();
  for (const { docs } of [mac, iPhone]) {
    const kept = docs.a.revisions.filter((v) => v.name);
    assert.deepEqual(
      [docs.a.markdown, ...kept.map((v) => v.markdown)],
      ["On the iPhone, and more.", "On the Mac.", "On the iPhone, and more."],
    );
  }
});

test("both devices say the same of the texts kept because both changed one", () => {
  const { mac, iPhone } = both([file("a", "One.")]);
  mac.write("a", "Mine.", 1);
  iPhone.write("a", "Two.", 2);
  for (const d of [iPhone, mac, iPhone, mac]) d.sync();
  for (const d of [mac, iPhone])
    assert.deepEqual(
      d.docs.a.revisions
        .filter((v) => v.name)
        .map((v) => [v.name, v.description, v.markdown]),
      [
        ["From Mac", "Changed on both devices", "Mine."],
        ["From iPhone", "Changed on both devices", "Two."],
      ],
      d.name,
    );
  // Nothing is left to send, and no copy was made of a copy.
  const { a } = mac.docs;
  mac.sync();
  assert.equal(mac.docs.a, a);
});

test("a clash saved just before a stop makes one pair of copies, also if one of two names was cleared since", () => {
  const { mac, iPhone } = both([file("a", "One."), file("b", "Uno.")]);
  for (const [d, minute] of [
    [mac, 1],
    [iPhone, 2],
  ]) {
    d.write("a", `One, ${minute}.`, minute);
    d.write("b", `Uno, ${minute}.`, minute);
  }
  iPhone.sync();
  mac.sync("after the writing is saved");
  assert.deepEqual(mac.named("a"), ["From Mac", "From iPhone"]);
  // Cleared, and thinned out: the copies in the other file still prove it.
  for (const { id } of mac.docs.a.revisions) mac.clearName("a", id);
  mac.change("a", { revisions: [] });
  mac.sync();
  assert.deepEqual(mac.named("a"), []);
  assert.deepEqual(mac.named("b"), ["From Mac", "From iPhone"]);
  iPhone.sync();
  assert.equal(iPhone.docs.a.markdown, "One, 2.");
  assert.deepEqual(iPhone.named("b"), ["From Mac", "From iPhone"]);
});

test("a copy's name cleared on one device leaves the copy that another device needs", () => {
  const { server, mac, iPhone } = both([file("a", "One.")]);
  const iPad = makeDevice("iPad", server, []);
  iPad.sync();
  mac.write("a", "Mac.", 1);
  iPhone.write("a", "Phone.", 2);
  iPad.write("a", "Pad.", 3);
  iPhone.sync();
  mac.sync();
  // It is on the page there, so its copy isn't needed.
  assert.equal(mac.docs.a.markdown, "Phone.");
  const copy = mac.docs.a.revisions.find((v) => v.name === "From iPhone");
  mac.clearName("a", copy.id);
  // The iPad meets the same text of the iPhone, and puts its own on the page.
  for (const d of [iPad, mac, iPhone, iPad, mac]) d.sync();
  for (const d of [mac, iPhone, iPad]) {
    assert.equal(d.docs.a.markdown, "Pad.");
    const kept = d.docs.a.revisions.filter((v) => v.name);
    assert.ok(
      kept.some((v) => v.markdown === "Phone."),
      d.name,
    );
  }
});

/** The file's versions without a name, by their text. */
const unnamed = (d) =>
  d.docs.a.revisions.filter((v) => !v.name).map((v) => v.markdown);
/** The file "X.", and a version "Draft" that says the same. */
const withDraft = () =>
  both([file("a", "X.", { revisions: [named("v", "X.")] })]);
test("a name cleared while the text is on the page, and that page gives way 40 days later: the text is there for 30 more days", () => {
  const { mac, iPhone } = withDraft();
  iPhone.write("a", "Y.", 2);
  mac.clearName("a", "v");
  mac.sync();
  mac.thin(29 * DAY);
  assert.deepEqual(unnamed(mac), ["X."]);
  mac.thin(31 * DAY);
  assert.deepEqual(unnamed(mac), []);
  assert.equal(mac.docs.a.markdown, "X.");
  // The iPhone was offline until now. It hears of it only today.
  for (const d of [mac, iPhone]) d.minute = 40 * DAY;
  for (const d of [iPhone, mac, iPhone]) d.sync();
  for (const d of [mac, iPhone]) {
    assert.equal(d.docs.a.markdown, "Y.");
    assert.deepEqual(d.named("a"), []);
  }
  // Also if there is no room.
  iPhone.thin(69 * DAY, { room: 1 });
  assert.deepEqual(unnamed(iPhone), ["X."]);
  iPhone.thin(71 * DAY);
  assert.deepEqual(unnamed(iPhone), []);
});
test("who keeps versions for longer keeps one whose name was cleared for as long", () => {
  const { mac } = withDraft();
  mac.clearName("a", "v");
  mac.thin(89 * DAY, { days: 90, room: 1 });
  assert.deepEqual(unnamed(mac), ["X."]);
  mac.thin(91 * DAY, { days: 90 });
  assert.deepEqual(unnamed(mac), []);
});
test("the server is restored: a version whose name was cleared stays for as long as before, and the notes forget it after a year", () => {
  const { mac, iPhone } = withDraft();
  mac.clearName("a", "v");
  mac.s = plain.afterRestore(mac.s, 1, at(2));
  mac.thin(29 * DAY);
  assert.deepEqual(unnamed(mac), ["X."]);
  for (const day of [364, 366]) {
    mac.minute = day * DAY;
    iPhone.write("a", `Y ${day}.`, mac.minute);
    for (const d of [iPhone, mac]) d.sync();
    assert.equal(mac.s.cleared.size, day < 365 ? 1 : 0);
  }
});
test("a stop just after another device's clearing was stored: the version is still kept", () => {
  for (const settles of [false, true]) {
    const { mac, iPhone } = withDraft();
    iPhone.write("a", "Y.", 2);
    mac.clearName("a", "v");
    mac.sync();
    iPhone.minute = 40 * DAY;
    iPhone.sync("after the writing is saved");
    assert.deepEqual(unnamed(iPhone), ["X."]);
    if (settles) iPhone.settle();
    iPhone.thin(41 * DAY);
    assert.deepEqual(unnamed(iPhone), ["X."]);
    iPhone.sync();
    iPhone.thin(69 * DAY);
    assert.deepEqual(unnamed(iPhone), ["X."]);
  }
});

test("a name cleared on another device and, after a long stop, here as well: the version stays for 30 days from then", () => {
  const { mac, iPhone } = withDraft();
  iPhone.write("a", "Y.", 2);
  mac.clearName("a", "v");
  mac.sync();
  iPhone.sync("before the writing is saved");
  iPhone.minute = 40 * DAY;
  iPhone.clearName("a", "v");
  // It stays offline.
  iPhone.settle();
  iPhone.thin(69 * DAY);
  assert.deepEqual(unnamed(iPhone), ["X."]);
});
test("a version restored over by its own text, deleted and brought back, and its name cleared elsewhere meanwhile: the text is still there", () => {
  for (const first of ["mac", "iPhone"]) {
    const { mac, iPhone } = both([
      file("a", "New.", {
        revisions: [named("o", "Old.", "First"), named("v", "New.")],
      }),
    ]);
    // What was on the page is in "Draft", so no copy is made.
    const restored = plain.restoreVersion(mac.docs.a, "Old.", "First");
    assert.equal(restored.savedAs, "Draft");
    mac.write("a", restored.markdown, 3);
    mac.delete("a");
    mac.bringBack("a");
    iPhone.clearName("a", "v");
    const order = first === "mac" ? [mac, iPhone] : [iPhone, mac];
    for (const d of [...order, ...order]) d.sync();
    for (const d of [mac, iPhone]) {
      d.thin(29 * DAY);
      assert.equal(d.docs.a.markdown, "Old.");
      assert.ok(d.docs.a.revisions.some((v) => v.id === "v" && !v.name));
    }
  }
});
test("a cleared name stays cleared, and there are as many versions as if it had never been, also as the other device writes on", () => {
  const cases = {
    "not cleared": () => {},
    "never sent": ({ mac }) => {
      mac.change("a", { revisions: [named("v", "X.")] });
      mac.clearName("a", "v");
    },
    "the answer gets lost": ({ mac }) => {
      mac.clearName("a", "v");
      mac.sync("before the answers");
    },
    "cleared on both": ({ mac, iPhone }) => {
      mac.clearName("a", "v");
      iPhone.clearName("a", "v");
      iPhone.sync();
    },
  };
  const counts = Object.entries(cases).map(([name, clear]) => {
    const all = name === "never sent" ? both([file("a", "X.")]) : withDraft();
    const { mac, iPhone } = all;
    clear(all);
    mac.sync();
    for (let i = 1; i < 6; i++) {
      iPhone.write("a", `X. And ${i}.`, 10 + i);
      for (const d of [iPhone, mac]) d.sync();
    }
    for (const d of [mac, iPhone]) {
      assert.equal(d.docs.a.markdown, "X. And 5.");
      assert.deepEqual(d.named("a"), name === "not cleared" ? ["Draft"] : []);
    }
    return mac.docs.a.revisions.length;
  });
  assert.deepEqual(new Set(counts).size, 1, String(counts));
});
test("a file deleted elsewhere, brought back and deleted again is in Trash twice, as it was each time", () => {
  const { mac, iPhone } = both([file("a", "One.")]);
  iPhone.delete("a");
  for (const d of [iPhone, mac]) d.sync();
  iPhone.bringBack("a");
  iPhone.write("a", "Two.", 9);
  for (const d of [iPhone, mac]) d.sync();
  iPhone.delete("a");
  for (const d of [iPhone, mac]) d.sync();
  assert.deepEqual(
    mac.t.map((x) => x.doc.markdown),
    ["One.", "Two."],
  );
});

test("a copy's name cleared on another device, and an older state brought back from Trash: the text is still in Trash", () => {
  const { mac, iPhone } = both([
    file("a", "Old.", { revisions: [named("v", "New.", "Copy")] }),
  ]);
  mac.delete("a");
  // Changed there meanwhile: it comes back.
  iPhone.write("a", "New.", 2);
  iPhone.sync();
  mac.sync();
  assert.equal(mac.docs.a.markdown, "New.");
  const older = mac.t.shift();
  mac.delete("a");
  // On the page of the iPhone, so the version isn't needed there.
  iPhone.clearName("a", "v");
  mac.sync();
  mac.t.push(older);
  mac.bringBack("a");
  for (const d of [mac, iPhone, mac, iPhone]) d.sync();
  for (const d of [mac, iPhone]) {
    assert.equal(d.docs.a.markdown, "Old.");
    assert.deepEqual(d.named("a"), []);
    // Without a name, the version is still there for a while.
    assert.ok(d.docs.a.revisions.some((v) => v.markdown === "New."));
  }
  assert.deepEqual(
    mac.t.map((x) => x.doc.markdown),
    ["New."],
  );
});

test("a deletion nobody was told of, taken back in two steps: what the writer chose elsewhere meanwhile stands", () => {
  const { mac, iPhone } = both([file("a", "Old.")]);
  iPhone.delete("a");
  mac.write("a", "New.", 1);
  mac.sync();
  iPhone.sync();
  // It came back; the older state is still in Trash.
  iPhone.write("a", "Phone.", 2);
  mac.write("a", "Mac.", 3);
  iPhone.sync();
  mac.sync();
  assert.deepEqual(mac.named("a"), ["From iPhone", "From Mac"]);
  mac.clearName("a", mac.docs.a.revisions.find((v) => v.name).id);
  mac.sync();
  const older = iPhone.t.shift();
  iPhone.delete("a");
  iPhone.t.push(older);
  iPhone.bringBack("a");
  iPhone.settle();
  const last = iPhone.t.shift();
  iPhone.delete("a");
  iPhone.t.push(last);
  iPhone.bringBack("a");
  assert.equal(iPhone.docs.a.markdown, "Phone.");
  for (const d of [iPhone, mac, iPhone]) d.sync();
  for (const d of [iPhone, mac]) {
    assert.equal(d.docs.a.markdown, "Mac.");
    // Its name was cleared: the text is there for as long as others without.
    assert.ok(d.docs.a.revisions.some((v) => v.markdown === "Phone."));
  }
});

const text = (...paragraphs) => paragraphs.join("\n\n");
const [ONE, TWO, THREE] = [
  "Anna opened the old door.",
  "It rained for three days.",
  "Nobody knew the way home.",
];

test("different paragraphs changed on two devices are put together on both, and both texts are kept", () => {
  const { mac, iPhone } = both([file("a", text(ONE, TWO, THREE))]);
  mac.write("a", text("Anna shut the old door.", TWO, THREE), 1);
  iPhone.write("a", text(ONE, TWO, "Everybody knew the way home."), 2);
  for (const d of [iPhone, mac, iPhone]) d.sync();
  for (const d of [mac, iPhone]) {
    assert.equal(
      d.docs.a.markdown,
      text("Anna shut the old door.", TWO, "Everybody knew the way home."),
    );
    assert.equal(d.docs.a.updated, at(2));
    assert.deepEqual(d.named("a"), ["From Mac", "From iPhone"]);
    assert.deepEqual(plain.openClashes(d.s, d.docs.a), []);
  }
});

test("a stop right after two texts were put together doesn't do it twice", () => {
  const { mac, iPhone } = both([file("a", text(ONE, TWO, THREE))]);
  mac.write("a", text(ONE, "It rained for four days.", THREE), 1);
  iPhone.write("a", text(ONE, "It rained for five days.", THREE, "New."), 2);
  iPhone.sync();
  mac.sync("after the writing is saved");
  const { markdown, revisions } = mac.docs.a;
  assert.equal(markdown, text(ONE, "It rained for five days.", THREE, "New."));
  // The writer goes on before the next round.
  mac.settle();
  const more = markdown.replace("five", "six");
  mac.write("a", more, 3);
  for (const d of [mac, iPhone]) d.sync();
  for (const d of [mac, iPhone]) {
    assert.equal(d.docs.a.markdown, more);
    assert.equal(d.named("a").length, revisions.filter((v) => v.name).length);
  }
  assert.deepEqual(plain.openClashes(mac.s, mac.docs.a), []);
});

test("the same paragraph changed on both is to choose on the device where they met, until it is answered", () => {
  const { mac, iPhone } = both([file("a", text(ONE, TWO, THREE))]);
  mac.write("a", text(ONE, "It rained for four days.", THREE), 1);
  iPhone.write("a", text(ONE, "It rained for five days.", THREE), 2);
  for (const d of [iPhone, mac, iPhone]) d.sync();
  assert.deepEqual(plain.openClashes(iPhone.s, iPhone.docs.a), []);
  assert.deepEqual(iPhone.named("a"), ["From Mac", "From iPhone"]);
  const [clash] = plain.openClashes(mac.s, mac.docs.a);
  assert.equal(clash.stands.editedOn, "iPhone");
  assert.equal(clash.other.editedOn, "Mac");
  const versionOf = ({ version }) =>
    mac.docs.a.revisions.find((v) => v.id === version).markdown;
  assert.equal(versionOf(clash.stands), mac.docs.a.markdown);
  assert.equal(
    versionOf(clash.other),
    text(ONE, "It rained for four days.", THREE),
  );
  // Something else comes in: it is still open.
  iPhone.write("a", iPhone.docs.a.markdown.replace("Anna", "Eva"), 3);
  iPhone.sync();
  mac.sync();
  assert.equal(plain.openClashes(mac.s, mac.docs.a).length, 1);
  const { markdown, choices } = plain.choose(
    mac.docs.a.markdown,
    clash.choices,
    clash.choices[0],
    "both",
  );
  mac.write("a", markdown, 4);
  mac.s = plain.noteChoice(mac.s, mac.docs.a, clash, choices);
  mac.sync();
  iPhone.sync();
  assert.equal(
    iPhone.docs.a.markdown,
    text(
      ONE.replace("Anna", "Eva"),
      "It rained for five days.",
      "It rained for four days.",
      THREE,
    ),
  );
  assert.deepEqual(plain.openClashes(mac.s, mac.docs.a), []);
});

test("as long as nobody can choose, a text with a passage changed on both stands whole, and the other is a version", () => {
  const { mac, iPhone } = both([file("a", text(ONE, TWO, THREE))]);
  mac.hasChoices = false;
  const earlier = text("Eva shut it.", "It rained for four days.", THREE);
  const later = text(ONE, "It rained for five days.", "They knew the way.");
  mac.write("a", earlier, 1);
  iPhone.write("a", later, 2);
  for (const d of [iPhone, mac, iPhone]) d.sync();
  for (const d of [mac, iPhone]) {
    // The first paragraph was changed only on the Mac. It is in the version.
    assert.equal(d.docs.a.markdown, later);
    assert.deepEqual(
      d.docs.a.revisions.map((v) => [v.name, v.markdown]),
      [
        ["From Mac", earlier],
        ["From iPhone", later],
      ],
    );
  }
  // It can still be chosen later, between the whole texts.
  const [clash] = plain.openClashes(mac.s, mac.docs.a);
  assert.equal(clash.choices, undefined);
  assert.equal(clash.other.editedOn, "Mac");
  // Changes in different paragraphs are put together all the same.
  mac.write("a", text("Eva shut it.", ...later.split("\n\n").slice(1)), 60);
  iPhone.write("a", `${later}\n\nThe end.`, 61);
  for (const d of [iPhone, mac, iPhone]) d.sync();
  for (const d of [mac, iPhone])
    assert.equal(
      d.docs.a.markdown,
      `${later.replace(ONE, "Eva shut it.")}\n\nThe end.`,
    );
});

test("a choice answered while another text is being saved stays answered", () => {
  const { mac, iPhone } = both([file("a", text(ONE, TWO, THREE))]);
  mac.write("a", text(ONE, "It rained for four days.", THREE), 1);
  iPhone.write("a", text(ONE, "It rained for five days.", THREE), 2);
  for (const d of [iPhone, mac, iPhone]) d.sync();
  const [clash] = plain.openClashes(mac.s, mac.docs.a);
  const change = (d, words, minute) =>
    d.write("a", d.docs.a.markdown.replace(THREE, words), minute);
  change(mac, "The boat was red.", 3);
  change(iPhone, "The boat was green.", 4);
  iPhone.sync();
  mac.onSaved = () => {
    mac.s = plain.noteChoice(mac.s, mac.docs.a, clash);
  };
  mac.sync();
  const [open, ...others] = plain.openClashes(mac.s, mac.docs.a);
  assert.deepEqual(others, []);
  assert.notEqual(open.stands.version, clash.stands.version);
});

test("a page cleared on one device and changed on the other: the empty side of the choice has no version", () => {
  const { mac, iPhone } = both([file("a", text(ONE, TWO, THREE))]);
  mac.write("a", "", 1);
  iPhone.write("a", text(ONE, "It rained for five days.", THREE), 2);
  iPhone.sync();
  mac.sync();
  const [{ stands, other }] = plain.openClashes(mac.s, mac.docs.a);
  const versions = mac.docs.a.revisions.map((v) => v.id);
  for (const { version, editedOn } of [stands, other])
    assert.equal(versions.includes(version), editedOn === "iPhone");
  assert.equal([stands, other].filter((x) => x.version).length, 1);
});

test("with nothing in common the later text stands whole, and the choice is between the two", () => {
  const server = makeServer(plain);
  const mac = makeDevice("Mac", server, [file("a", text(ONE, TWO, THREE))]);
  const other = text(ONE, "It rained for four days.", THREE);
  const iPhone = makeDevice("iPhone", server, [
    file("a", other, { updated: at(1) }),
  ]);
  mac.sync();
  iPhone.sync();
  assert.equal(iPhone.docs.a.markdown, other);
  const [clash] = plain.openClashes(iPhone.s, iPhone.docs.a);
  assert.equal(clash.choices, undefined);
  // It stays open while the writer goes on, until it is answered.
  iPhone.write("a", `${other} More.`, 2);
  assert.equal(plain.openClashes(iPhone.s, iPhone.docs.a).length, 1);
  iPhone.s = plain.noteChoice(iPhone.s, iPhone.docs.a, clash);
  assert.deepEqual(plain.openClashes(iPhone.s, iPhone.docs.a), []);
  // Of a deleted file nothing is left in the notes.
  iPhone.s.clashes.set("a", [clash]);
  iPhone.make(file("b", "Other."));
  iPhone.sync();
  mac.sync();
  mac.s.clashes.set("a", [clash]);
  mac.delete("a");
  mac.sync();
  iPhone.sync();
  assert.equal(iPhone.docs.a, undefined);
  for (const { s } of [mac, iPhone])
    assert.equal(s.clashes.size + s.keptAt.size, 0);
});

test("two devices writing in one file at once don't make two versions a minute", () => {
  const { mac, iPhone } = both([file("a", text(ONE, TWO, THREE))]);
  const pairs = () => mac.named("a").length / 2;
  let [here, there] = [ONE, THREE];
  const round = (minute) => {
    here += ` Mac ${minute}.`;
    there += ` iPhone ${minute}.`;
    const [, middle] = mac.docs.a.markdown.split("\n\n");
    mac.write(
      "a",
      text(here, middle, mac.docs.a.markdown.split("\n\n")[2]),
      minute,
    );
    iPhone.write(
      "a",
      text(iPhone.docs.a.markdown.split("\n\n")[0], middle, there),
      minute,
    );
    for (const d of [iPhone, mac, iPhone]) d.sync();
    assert.equal(iPhone.docs.a.markdown, text(here, middle, there));
    assert.equal(mac.docs.a.markdown, iPhone.docs.a.markdown);
  };
  for (let minute = 1; minute < 30; minute++) round(minute);
  assert.equal(pairs(), 1);
  round(31);
  assert.equal(pairs(), 2);
  // A stop doesn't put them together twice then either.
  mac.write("a", `${mac.docs.a.markdown} End.`, 32);
  iPhone.write("a", `Start.\n\n${iPhone.docs.a.markdown}`, 32);
  iPhone.sync();
  mac.sync("after the writing is saved");
  assert.equal(pairs(), 2);
  const { markdown } = mac.docs.a;
  mac.settle();
  assert.equal(mac.s.files.get("a").markdown, iPhone.docs.a.markdown);
  mac.sync();
  assert.equal(mac.docs.a.markdown, markdown);
});

test("while two devices write at once, what goes from the page is still in a version", () => {
  const late = "This one came a little later on.";
  const add = (words) => (markdown) => `${markdown} ${words}`;
  const put = (now) => (markdown) => markdown.replace(`${late}\n\n`, now);
  for (const [here, there] of [
    [put(""), add("No.")],
    [put("This one came much later on.\n\n"), add("No.")],
    // Moved here, and something else in its place there.
    [(x) => `${put("")(x)}\n\n${late}`, put("Snow.\n\n")],
  ]) {
    const { mac, iPhone } = both([file("a", text(ONE, TWO, THREE))]);
    const meetAt = (minute, here, there) => {
      mac.write("a", here(mac.docs.a.markdown), minute);
      iPhone.write("a", there(iPhone.docs.a.markdown), minute);
      for (const d of [iPhone, mac, iPhone]) d.sync();
    };
    meetAt(1, (x) => x.replace("Anna", "Eva"), add("Yes."));
    iPhone.write("a", text(late, iPhone.docs.a.markdown), 2);
    iPhone.sync();
    mac.sync();
    const before = mac.named("a").length;
    meetAt(3, here, there);
    assert.ok(!mac.docs.a.markdown.includes(late));
    assert.equal(mac.named("a").length, before + 2);
    assert.ok(iPhone.docs.a.revisions.some((v) => v.markdown.includes(late)));
  }
});

test("a text the visual editor would write in another way isn't put together", () => {
  const { mac, iPhone } = both([file("a", text(ONE, TWO, THREE))]);
  mac.isKept = () => false;
  mac.write("a", text("Anna shut the old door.", TWO, THREE), 1);
  iPhone.write("a", text(ONE, TWO, "Everybody knew the way home."), 2);
  iPhone.sync();
  mac.sync();
  assert.equal(
    mac.docs.a.markdown,
    text(ONE, TWO, "Everybody knew the way home."),
  );
  assert.equal(plain.openClashes(mac.s, mac.docs.a).length, 1);
});

test("the notice that a title gave way outlives a stop, and is there once", () => {
  for (const stop of [
    undefined,
    "before the writing is saved",
    "after the writing is saved",
  ]) {
    const { mac, iPhone } = both([file("a", "One.")]);
    iPhone.change("a", { title: "Rain" });
    iPhone.sync();
    mac.change("a", { title: "Storm" });
    mac.sync(stop);
    mac.sync();
    assert.equal(mac.docs.a.title, "Rain");
    assert.deepEqual(mac.s.titles, [
      { file: "a", gaveWay: "Storm", stands: "Rain" },
    ]);
  }
});

test("a text whose answer got lost isn't taken for someone else's", () => {
  const { mac, iPhone } = both([file("a", "One.")]);
  mac.write("a", "Two.", 2);
  mac.sync("before the answers");
  mac.write("a", "Two. Three.", 3);
  mac.sync();
  assert.equal(mac.docs.a.markdown, "Two. Three.");
  assert.deepEqual(mac.named("a"), []);

  // Nor if another device went on from it meanwhile.
  mac.write("a", "Four.", 4);
  mac.sync("before the answers");
  iPhone.sync();
  iPhone.write("a", "Four. Five.", 5);
  iPhone.sync();
  mac.sync();
  assert.equal(mac.docs.a.markdown, "Four. Five.");
  assert.deepEqual(mac.named("a"), []);
});

test("a deleted file goes to Trash on every device, with its versions", () => {
  const { mac, iPhone } = both([
    file("a", "One.", { revisions: [named("v1", "Old.")] }),
    file("b", "Other."),
  ]);
  mac.delete("a");
  mac.sync();
  iPhone.sync();
  assert.deepEqual(Object.keys(iPhone.docs), ["b"]);
  assert.equal(iPhone.t.length, 1);
  assert.equal(iPhone.t[0].doc.markdown, "One.");
  assert.equal(iPhone.t[0].doc.revisions[0].markdown, "Old.");
  // Also where it was the last one.
  mac.delete("b");
  mac.sync();
  iPhone.sync();
  assert.deepEqual(Object.keys(iPhone.docs), ["blank"]);
  assert.equal(iPhone.w.activeId, "blank");
});

test("a stop between Trash and the writing leaves one entry in Trash", () => {
  const { mac, iPhone } = both([file("a", "One."), file("b", "Other.")]);
  mac.delete("a");
  mac.sync();
  iPhone.sync("before the writing is saved");
  assert.equal(iPhone.docs.a.markdown, "One.");
  iPhone.sync();
  assert.equal(iPhone.docs.a, undefined);
  assert.equal(iPhone.t.length, 1);
});

test("a file deleted on one device and changed on the other stays, on both", () => {
  const changes = {
    text: (d) => d.write("a", "One. Two."),
    title: (d) => d.change("a", { title: "Rain" }),
    version: (d) => d.change("a", { revisions: [named("v1", "One.")] }),
  };
  for (const change of Object.values(changes))
    for (const deletionFirst of [true, false]) {
      // One that was sent already goes to Trash with its file.
      if (change === changes.version && !deletionFirst) continue;
      const { mac, iPhone } = both([file("a", "One."), file("b", "Other.")]);
      mac.delete("a");
      change(iPhone);
      const wanted = iPhone.docs.a;
      for (const d of deletionFirst
        ? [mac, iPhone, mac]
        : [iPhone, mac, iPhone])
        d.sync();
      for (const d of [mac, iPhone]) {
        assert.equal(d.docs.a?.markdown, wanted.markdown);
        assert.equal(d.docs.a.title, wanted.title);
        assert.deepEqual(
          d.named("a"),
          (wanted.revisions ?? []).map((v) => v.name),
        );
      }
    }
});

test("a file that comes back brings what was written in it here and never sent", () => {
  const { mac, iPhone } = both([file("a", "One."), file("b", "Other.")]);
  mac.write("a", "Mine.", 1);
  mac.delete("a");
  iPhone.write("a", "Theirs.", 2);
  iPhone.sync();
  mac.sync();
  assert.equal(mac.docs.a.markdown, "Theirs.");
  assert.deepEqual(mac.named("a"), ["From Mac", "From iPhone"]);
});

test("a comment and a title never sent come back with the file, each by itself", () => {
  const comment = (id, text) => ({
    id,
    quote: "",
    text,
    author: "You",
    resolved: false,
    replies: [],
    created: at(0),
    updated: at(0),
    anchor: { text: "", prefix: "", suffix: "", offset: 0 },
  });
  const { mac, iPhone } = both([
    file("a", "One.", { comments: [comment("c", "Old.")] }),
    file("b", "Other."),
  ]);
  mac.change("a", {
    title: "Rain",
    comments: [comment("c", "Old."), comment("d", "New.")],
  });
  mac.delete("a");
  mac.sync();
  // The deletion is on the server, and the iPhone hasn't heard of it.
  iPhone.write("a", "Two.", 2);
  iPhone.change("a", { comments: [] });
  for (const d of [iPhone, mac, iPhone]) d.sync();
  for (const d of [mac, iPhone]) {
    assert.equal(d.docs.a.markdown, "Two.");
    assert.equal(d.docs.a.title, "Rain");
    // The old one was deleted on the iPhone.
    assert.deepEqual(
      d.docs.a.comments.map((c) => c.text),
      ["New."],
    );
    assert.deepEqual(d.named("a"), []);
  }
});

test("a file brought back stays, also if its deletion reached the server unnoticed", () => {
  const { mac, iPhone } = both([file("a", "One."), file("b", "Other.")]);
  mac.delete("a");
  mac.sync("before the answers");
  mac.bringBack("a");
  for (const d of [mac, iPhone, mac]) d.sync();
  assert.equal(mac.docs.a.markdown, "One.");
  assert.equal(iPhone.docs.a.markdown, "One.");
});

test("a file brought back a second time stays, also if the answer to the first time got lost", () => {
  for (const isTold of [false, true]) {
    const { mac, iPhone } = both([file("a", "One."), file("b", "Other.")]);
    mac.delete("a");
    if (isTold) for (const d of [mac, iPhone]) d.sync();
    mac.bringBack("a");
    mac.sync("before the answers");
    iPhone.sync();
    assert.equal(iPhone.docs.a.markdown, "One.");
    iPhone.delete("a");
    iPhone.sync();
    mac.delete("a");
    mac.bringBack("a");
    for (const d of [mac, iPhone]) d.sync();
    for (const { docs } of [mac, iPhone])
      assert.equal(docs.a?.markdown, "One.", String(isTold));
  }
  // Likewise one whose very first answer got lost.
  const { mac, iPhone } = both([file("b", "Other.")]);
  mac.make(file("a", "One."));
  mac.sync("before the answers");
  iPhone.sync();
  iPhone.delete("a");
  iPhone.sync();
  mac.delete("a");
  mac.bringBack("a");
  for (const d of [mac, iPhone]) d.sync();
  assert.equal(iPhone.docs.a?.markdown, "One.");
});

test("a version whose answer got lost keeps its file only if whoever deleted it didn't know it", () => {
  const start = () => {
    const devices = both([file("a", "One."), file("b", "Other.")]);
    devices.mac.change("a", { revisions: [named("v1", "Zero.")] });
    return devices;
  };
  // The iPhone had it.
  const known = start();
  known.mac.sync("before the answers");
  known.iPhone.sync();
  known.iPhone.delete("a");
  known.iPhone.sync();
  known.mac.sync();
  assert.equal(known.mac.docs.a, undefined);
  // It reached the server only after the deletion.
  const late = start();
  const { sends } = plain.planSends(late.mac.w, late.mac.s, "Mac", () => "x");
  late.iPhone.delete("a");
  late.iPhone.sync();
  assert.deepEqual(sends.map(late.server.take, late.server), [{ rev: 1 }]);
  // It has another name here by now.
  const renamed = start();
  renamed.mac.sync("before the answers");
  renamed.iPhone.sync();
  renamed.iPhone.delete("a");
  renamed.iPhone.sync();
  renamed.mac.change("a", { revisions: [named("v1", "Zero.", "Anew")] });
  for (const { mac, iPhone } of [late, renamed]) {
    const [name] = mac.named("a");
    for (const d of [mac, iPhone]) d.sync();
    assert.equal(iPhone.docs.a?.markdown, "One.");
    assert.ok(iPhone.named("a").includes(name));
  }
});

test("a name given just before the file was deleted elsewhere keeps it, if it got there later: fetched for an older entry", () => {
  const server = makeServer(plain);
  const mac = makeDevice("Mac", server, [
    file("a", "One.", { revisions: [named("v1", "Zero.")] }),
    file("b", "Other."),
  ]);
  const plan = () => {
    const { sends, progress } = plain.planSends(mac.w, mac.s, "Mac", () => "x");
    mac.s = progress;
    return sends;
  };
  for (const out of plan())
    mac.s = plain.accepted(mac.s, out, server.take(out).rev);
  mac.change("a", { revisions: [named("v1", "Zero.", "Second")] });
  const [late] = plan();
  // The Mac reads that there is a version. Before it fetches it, the iPhone
  // deletes the file, and then the new name arrives.
  mac.page = 1;
  mac.onListed = () => {
    const iPhone = makeDevice("iPhone", server, []);
    iPhone.sync();
    iPhone.delete("a");
    iPhone.sync();
    assert.deepEqual(server.take(late), { rev: 2 });
  };
  mac.sync();
  assert.deepEqual(mac.named("a"), ["Second"]);
});

test("a name given just before the file was deleted elsewhere keeps it, if it got there later: fetched by itself", () => {
  const { server, mac, iPhone } = both(
    ["a", "b", "c"].map((id) => file(id, "One.")),
  );
  mac.change("a", { revisions: [named("v1", "Zero.")] });
  iPhone.write("b", "Two.");
  iPhone.sync();
  iPhone.write("c", "Two.");
  iPhone.sync();
  iPhone.delete("a");
  iPhone.sync();
  // It arrives, and the answer gets lost. The Mac sends it again and is told
  // that it is there, before it has read of the deletion.
  const { sends } = plain.planSends(mac.w, mac.s, "Mac", () => "x");
  assert.deepEqual(sends.map(server.take, server), [{ rev: 1 }]);
  mac.page = 1;
  mac.sync();
  assert.deepEqual(mac.named("a"), ["Draft"]);
});

test("a name given just before the file was deleted elsewhere keeps it, if its answer comes between the list and what is in it", () => {
  const { server, mac, iPhone } = both([
    file("a", "One.", { revisions: [named("v1", "Zero.")] }),
    file("b", "Other."),
  ]);
  // The Mac reads everything from the start once more.
  mac.s = { ...mac.s, cursor: 0 };
  mac.change("a", { revisions: [named("v1", "Zero.", "Second")] });
  const { sends } = plain.planSends(mac.w, mac.s, "Mac", () => "x");
  iPhone.delete("a");
  iPhone.sync();
  mac.onListed = () => {
    for (const out of sends)
      mac.s = plain.accepted(mac.s, out, server.take(out).rev);
  };
  mac.sync();
  assert.deepEqual(mac.named("a"), ["Second"]);
});

test("a deletion takes along what its device had seen, also if the answer here got lost", () => {
  const { server, mac, iPhone } = both([
    file("a", "One.", { revisions: [named("v1", "Zero.")] }),
    file("b", "Other."),
  ]);
  mac.change("a", {
    markdown: "Two.",
    updated: at(2),
    revisions: [...mac.docs.a.revisions, named("v2", "One.", "Second")],
  });
  mac.sync("before the answers");
  iPhone.sync();
  assert.equal(iPhone.docs.a.markdown, "Two.");
  iPhone.minute = 5;
  iPhone.delete("a");
  iPhone.sync();
  const { unit } = server.rows.get(plain.fileKey("a"));
  assert.deepEqual(Object.keys(unit.deletion).sort(), [
    "at",
    "device",
    "sends",
  ]);
  assert.equal(unit.deletion.at, at(5));
  assert.equal(unit.deletion.device, "iPhone");
  mac.sync();
  assert.equal(mac.docs.a, undefined);
  assert.equal(mac.t.at(-1).doc.markdown, "Two.");
  // Written in since, it stays.
  const again = both([file("a", "One."), file("b", "Other.")]);
  again.mac.write("a", "Two.", 2);
  again.mac.sync("before the answers");
  again.iPhone.sync();
  again.iPhone.delete("a");
  again.iPhone.sync();
  again.mac.write("a", "Three.", 3);
  for (const d of [again.mac, again.iPhone]) d.sync();
  assert.equal(again.iPhone.docs.a.markdown, "Three.");
});

test("a text the server had taken and then left out isn't lost", () => {
  for (const what of ["a text", "a deletion"]) {
    const { server, mac, iPhone } = both([
      file("a", "One."),
      file("b", "Other."),
    ]);
    // Both go on from "One."; the server takes the Mac's.
    mac.write("a", "Mine.", 2);
    mac.sync();
    if (what === "a text") iPhone.write("a", "Theirs.", 3);
    else iPhone.delete("a");
    const { sends } = plain.planSends(iPhone.w, iPhone.s, "iPhone", () => "x");
    // It shows the Mac the other one as what came after.
    const { unit } = sends.find((x) => /file|deleted/.test(x.unit.kind));
    const key = plain.fileKey("a");
    const { rev } = server.rows.get(key);
    server.take({ unit, base: rev });
    mac.sync();
    const { a } = mac.docs;
    assert.ok(
      [
        a.markdown,
        ...(a.revisions ?? []).map((v) => v.name && v.markdown),
      ].includes("Mine."),
      what,
    );
  }
});

test("a file changed on others more than 20 times is no clash for who stayed away", () => {
  const { mac, iPhone } = both([file("a", "0")]);
  for (let i = 1; i < 30; i++) {
    iPhone.write("a", String(i), i);
    iPhone.sync();
  }
  mac.sync();
  assert.equal(mac.docs.a.markdown, "29");
  assert.deepEqual(mac.named("a"), []);
});

test("an older entry in Trash isn't taken for what was deleted last", () => {
  const { mac, iPhone } = both([file("a", "One."), file("b", "Other.")]);
  mac.delete("a");
  iPhone.write("a", "Two.", 2);
  iPhone.sync();
  mac.sync(); // It comes back here, and "One." is still in Trash.
  mac.lose("a");
  iPhone.delete("a");
  iPhone.sync();
  mac.sync();
  iPhone.bringBack("a");
  iPhone.sync();
  mac.sync();
  assert.equal(mac.docs.a.markdown, "Two.");
  assert.deepEqual(mac.named("a"), []);
});

test("an older entry brought back over newer words: those are a version, and in Trash", () => {
  const { mac, iPhone } = both([file("a", "One."), file("b", "Other.")]);
  mac.delete("a");
  iPhone.write("a", "Two.", 2);
  iPhone.sync();
  mac.sync(); // It comes back here, and "One." is still in Trash.
  mac.lose("a");
  iPhone.delete("a");
  iPhone.sync();
  mac.sync();
  mac.bringBack("a");
  mac.sync();
  iPhone.sync();
  mac.sync();
  assert.equal(mac.docs.a.markdown, "One.");
  assert.equal(iPhone.docs.a.markdown, "One.");
  // The writer deleted "Two." and chose "One.", so it takes no name.
  assert.deepEqual(iPhone.named("a"), []);
  assert.deepEqual(
    iPhone.docs.a.revisions?.map((v) => v.markdown),
    ["Two."],
  );
  assert.equal(iPhone.t.at(-1).doc.markdown, "Two.");
});

test("a file both devices bring back from Trash keeps what each brought", () => {
  const { mac, iPhone } = both([file("a", "One."), file("b", "Other.")]);
  mac.delete("a");
  iPhone.write("a", "Two.", 2);
  iPhone.sync();
  mac.sync();
  iPhone.delete("a");
  iPhone.sync();
  mac.lose("a"); // So that "One." is the newest here.
  mac.sync();
  mac.bringBack("a");
  iPhone.bringBack("a");
  for (const d of [mac, iPhone, mac]) d.sync();
  for (const { docs } of [mac, iPhone]) {
    const kept = docs.a.revisions.filter((v) => v.name);
    assert.deepEqual(
      [docs.a.markdown, ...kept.map((v) => v.markdown)],
      ["Two.", "One.", "Two."],
    );
  }
});

test("an older entry brought back and deleted again doesn't replace what another device brings back", () => {
  for (const isSent of [false, true]) {
    const { mac, iPhone } = both([file("a", "One."), file("b", "Other.")]);
    iPhone.write("a", "Two.", 2);
    mac.delete("a");
    for (const d of [mac, iPhone, mac]) d.sync();
    assert.equal(mac.docs.a.markdown, "Two.");
    mac.delete("a");
    for (const d of [mac, iPhone]) d.sync();
    mac.t.reverse(); // The writer picks the older one.
    mac.bringBack("a");
    assert.equal(mac.docs.a.markdown, "One.");
    mac.delete("a");
    if (isSent) mac.sync();
    iPhone.bringBack("a");
    for (const d of [iPhone, mac, iPhone, mac]) d.sync();
    for (const { docs } of [mac, iPhone])
      assert.equal(docs.a.markdown, "Two.", String(isSent));
  }
});

test("a stop after a file went to Trash: it still comes back whole", () => {
  const { server, mac, iPhone } = both([
    file("a", "One.", { revisions: [named("v1", "Old.")] }),
    file("b", "Other."),
  ]);
  const iPad = makeDevice("iPad", server, [file("a", "One.")]);
  mac.delete("a");
  mac.sync();
  iPhone.sync("after the writing is saved");
  mac.t = [];
  server.clean("a");
  iPhone.sync();
  // One that never had the version brings the file back.
  iPad.write("a", "Two.", 3);
  for (const d of [iPad, iPhone, mac, iPad]) d.sync();
  for (const d of [mac, iPhone, iPad])
    assert.ok(d.named("a").includes("Draft"), JSON.stringify(d.named("a")));
});

test("a name that just came in and is cleared before the notes are saved stays cleared", () => {
  const { mac, iPhone } = both([
    file("a", "One.", { revisions: [named("v1", "Old.")] }),
  ]);
  // Cleared once already, never sent, and the version is still there.
  mac.clearName("a", "v1");
  iPhone.change("a", { revisions: [named("v1", "Old.", "Best so far")] });
  iPhone.sync();
  mac.onSaved = () => {
    assert.deepEqual(mac.named("a"), ["Best so far"]);
    mac.clearName("a", "v1");
    mac.change("a", { revisions: [] });
  };
  mac.sync();
  iPhone.sync();
  assert.deepEqual(mac.named("a"), []);
  assert.deepEqual(iPhone.named("a"), []);
});

test("a file or a version that went by itself is fetched, not deleted elsewhere", () => {
  const { mac, iPhone } = both([
    file("a", "One.", { revisions: [named("v1", "Old.")] }),
    file("b", "Other."),
  ]);
  mac.lose("a");
  mac.sync();
  assert.equal(mac.docs.a.markdown, "One.");
  assert.deepEqual(mac.named("a"), ["Draft"]);
  mac.change("a", { revisions: [] });
  mac.sync();
  assert.deepEqual(mac.named("a"), ["Draft"]);
  iPhone.sync();
  assert.deepEqual(iPhone.named("a"), ["Draft"]);
});

test("stopped before the notes are stored, with no room for versions: a text brought back elsewhere isn't replaced", () => {
  const { mac, iPhone } = both([file("a", "First.")]);
  iPhone.write("a", "Second.", 2);
  iPhone.sync();
  mac.sync("after the writing is saved");
  assert.equal(mac.docs.a.markdown, "Second.");
  // The writer edits something right then, and the history is full.
  mac.thin(3, { room: 0 });
  assert.deepEqual(mac.docs.a.revisions, []);
  iPhone.write("a", "First.", 4);
  iPhone.sync();
  for (const d of [mac, iPhone, mac]) d.sync();
  for (const d of [mac, iPhone]) assert.equal(d.docs.a.markdown, "First.");
});

// Each is saved just before a stop, and the writer goes on before the next round.
test("a text that was put together, and the file deleted right then: what was changed elsewhere comes back with each passage once", () => {
  const { mac, iPhone } = both([file("a", "One.\n\nTwo.")]);
  mac.write("a", "One, here.\n\nTwo.", 1);
  iPhone.write("a", "One.\n\nTwo, there.", 2);
  iPhone.sync();
  mac.sync("after the writing is saved");
  const joined = "One, here.\n\nTwo, there.";
  assert.equal(mac.docs.a.markdown, joined);
  mac.delete("a");
  iPhone.write("a", "One.\n\nTwo, there.\n\nThree.", 3);
  for (const d of [iPhone, mac, iPhone, mac]) d.sync();
  for (const { docs } of [mac, iPhone])
    assert.equal(docs.a.markdown, `${joined}\n\nThree.`);
});

test("a text that only came in, and the file deleted right then: the text from before, brought back elsewhere, stands", () => {
  const { mac, iPhone } = both([file("a", "First.")]);
  iPhone.write("a", "Second.", 2);
  iPhone.sync();
  mac.sync("after the writing is saved");
  mac.delete("a");
  iPhone.write("a", "First.", 4);
  for (const d of [iPhone, mac, iPhone, mac]) d.sync();
  for (const { docs } of [mac, iPhone]) assert.equal(docs.a.markdown, "First.");
});

test("a comment that only went, and is brought back elsewhere before the next round: it stays", () => {
  const comment = {
    ...{ id: "c", quote: "", text: "Why?", author: "You", resolved: false },
    ...{ replies: [], created: at(0), updated: at(0) },
    anchor: { text: "", prefix: "", suffix: "", offset: 0 },
  };
  const comments = [comment];
  const { mac, iPhone } = both([file("a", "One.", { comments })]);
  iPhone.change("a", { comments: [] });
  iPhone.sync();
  mac.sync("after the writing is saved");
  assert.deepEqual(mac.docs.a.comments, []);
  // As with an older copy from Trash.
  iPhone.change("a", { comments });
  for (const d of [iPhone, mac, iPhone, mac]) d.sync();
  for (const { docs } of [mac, iPhone])
    assert.deepEqual(
      docs.a.comments.map((c) => c.text),
      ["Why?"],
    );
});

/** The writer clears a name; the text is thinned out before the next round. */
function clearAndSync(rules) {
  const { mac, iPhone } = both(
    [file("a", "One.", { revisions: [named("v1", "Old.")] })],
    rules,
  );
  mac.clearName("a", "v1");
  mac.change("a", { revisions: [] });
  mac.sync();
  iPhone.sync();
  mac.sync();
  return { mac, iPhone };
}
test("a cleared name stays cleared, on both devices", async () => {
  const { mac, iPhone } = clearAndSync(plain);
  assert.deepEqual(mac.named("a"), []);
  assert.deepEqual(iPhone.named("a"), []);
  // The text may stay there as an automatic version.
  assert.equal(iPhone.docs.a.revisions[0].markdown, "Old.");

  // Without the note of it, it is taken for a missing version. (The
  // simulation can't tell a name that came back.)
  const change = {
    path: "sync/round.ts",
    from: "          !p.clearing.has(key),\n",
    to: "          true,\n",
  };
  const again = {
    path: "sync/round.ts",
    from: "!(p.clearing.has(key) && common === said)",
    to: "true",
  };
  const without = {
    ...plain,
    ...(await loadChanged("sync/round.ts", [change, again])),
  };
  assert.deepEqual(clearAndSync(without).mac.named("a"), ["Draft"]);
});

test("a cleared name is noted only if the server may have it, and this device knows the version as it is there", () => {
  const { mac } = both([
    file("a", "Text.", { revisions: [named("v", "Old.")] }),
  ]);
  const key = plain.versionKey("a", "v");
  const { name: _, ...cleared } = named("v", "Old.");
  const docs = [file("a", "Text.", { revisions: [cleared] })];
  const isNoted = (changes) =>
    plain.withCleared({ ...mac.s, ...changes }, docs, at(1)).clearing.has(key);
  const noted = mac.s.versions.get(key);
  assert.equal(isNoted({}), true);
  // Named elsewhere while the file was deleted here: it is asked for.
  const unseen = new Map([[key, { ...noted, print: "" }]]);
  assert.equal(isNoted({ versions: unseen }), false);
  assert.equal(isNoted({ versions: new Map() }), false);
  // Sent, and no answer.
  const sentVersions = new Map([[key, ["print"]]]);
  assert.equal(isNoted({ versions: new Map(), sentVersions }), true);
});

test("a name cleared here and given anew there stays", () => {
  const { mac, iPhone } = both([
    file("a", "One.", { revisions: [named("v1", "Old.")] }),
  ]);
  mac.clearName("a", "v1");
  mac.change("a", { revisions: [] });
  iPhone.change("a", { revisions: [named("v1", "Old.", "Best so far")] });
  iPhone.sync();
  mac.sync();
  iPhone.sync();
  assert.deepEqual(mac.named("a"), ["Best so far"]);
  assert.deepEqual(iPhone.named("a"), ["Best so far"]);
});

test("a name given anew there stays, also in a file that was deleted here and comes back", () => {
  const { mac, iPhone } = both([
    file("a", "One.", { revisions: [named("v1", "Old.")] }),
    file("b", "Other."),
  ]);
  mac.clearName("a", "v1");
  mac.change("a", { revisions: [] });
  mac.delete("a");
  iPhone.change("a", { revisions: [named("v1", "Old.", "Best so far")] });
  iPhone.write("a", "Two.");
  iPhone.sync();
  // The Mac reads the name first, while it has no such file.
  mac.page = 1;
  mac.sync();
  iPhone.sync();
  for (const d of [mac, iPhone]) {
    assert.equal(d.docs.a.markdown, "Two.");
    assert.deepEqual(d.named("a"), ["Best so far"]);
  }
});

test("of two empty files of one name, one gets another name before something is in both", () => {
  const { mac, iPhone } = both([file("a", "Words.", { title: "Untitled" })]);
  iPhone.write("a", "", 2);
  iPhone.sync();
  mac.delete("a");
  mac.make(file("b", "", { title: "Untitled" }));
  // The first one comes back, as it was changed.
  mac.sync();
  mac.write("b", "New.", 5);
  iPhone.write("a", "Other.", 5);
  for (const d of [mac, iPhone, mac, iPhone]) d.sync();
  for (const d of [mac, iPhone]) {
    const { a, b } = d.docs;
    assert.deepEqual([a.title, a.markdown], ["Untitled", "Other."]);
    assert.deepEqual([b.title, b.markdown], ["Untitled 2", "New."]);
  }
});

test("a file whose first answer got lost, deleted and back again, still gives way to one of its name", () => {
  const { mac, iPhone } = both([file("z", "Other.")]);
  const chapter = (id, markdown, minute) =>
    file(id, markdown, { title: "Chapter", updated: at(minute) });
  mac.make(chapter("b", "From the Mac.", 5));
  mac.sync("before the answers");
  mac.delete("b");
  iPhone.make(chapter("a", "From the iPhone.", 3));
  // Changed there before the iPhone sends its own: so that one comes later.
  iPhone.onSaved = () => iPhone.write("b", "From the Mac. More.", 12);
  iPhone.sync();
  mac.page = 1;
  for (const d of [mac, iPhone, mac]) d.sync();
  for (const d of [mac, iPhone]) {
    const { a, b } = d.docs;
    assert.deepEqual([a.title, a.markdown], ["Chapter", "From the iPhone."]);
    assert.deepEqual(
      [b.title, b.markdown],
      ["Chapter 2", "From the Mac. More."],
    );
  }
});

test("a deletion that was only noted never happened", () => {
  const { mac, iPhone } = both([
    file("a", "One.", { revisions: [named("v1", "Old.")] }),
    file("b", "Other."),
  ]);
  // The app was closed before the file, or the name, was gone.
  mac.s = plain.noteDeletion(mac.s, "a", at(1));
  mac.s = plain.noteCleared(mac.s, "a", "v1", at(1));
  mac.sync();
  // So it doesn't count when they go by themselves later.
  mac.lose("a");
  mac.sync();
  iPhone.sync();
  for (const d of [mac, iPhone]) {
    assert.equal(d.docs.a.markdown, "One.");
    assert.deepEqual(d.named("a"), ["Draft"]);
  }
});

test("a file brought back is on both devices with every version, however late", () => {
  for (const late of [false, true]) {
    const { server, mac, iPhone } = both([
      file("a", "One.", { revisions: [named("v1", "Old.")] }),
      file("b", "Other."),
    ]);
    mac.delete("a");
    mac.sync();
    iPhone.sync();
    if (late) server.clean("a");
    mac.minute = 40 * DAY;
    mac.bringBack("a");
    mac.sync();
    // A device that never had it gets all of it.
    const iPad = makeDevice("iPad", server, []);
    iPad.sync();
    iPhone.sync();
    for (const d of [mac, iPhone, iPad]) {
      assert.equal(d.docs.a.markdown, "One.");
      assert.deepEqual(d.named("a"), ["Draft"]);
    }
  }
});

test("a text from before a deletion isn't replaced without a trace by one that never saw it", () => {
  const { server, mac, iPhone } = both([
    file("a", "One."),
    file("b", "Other."),
  ]);
  const iPad = makeDevice("iPad", server, []);
  iPad.sync();
  mac.write("a", "Two.", 2);
  mac.sync();
  iPhone.sync();
  iPhone.delete("a");
  iPhone.sync();
  // The iPad goes on from "One." and meets only the deletion.
  iPad.write("a", "One and a half.", 3);
  iPad.sync();
  mac.sync();
  assert.equal(mac.docs.a.markdown, "One and a half.");
  assert.deepEqual(mac.named("a"), ["From Mac", "From iPad"]);
  assert.equal(mac.docs.a.revisions.find((v) => v.name).markdown, "Two.");
});

test("the same batch worked out twice gives the same", () => {
  const { mac, iPhone } = both([file("a", "One."), file("b", "Other.")]);
  iPhone.write("a", "Two.", 2);
  iPhone.delete("b");
  iPhone.sync();
  mac.write("a", "Mine.", 1);
  const once = structuredClone({ w: mac.w, s: mac.s, t: mac.t });
  mac.sync("before the writing is saved");
  const first = structuredClone(mac.t);
  Object.assign(mac, once);
  mac.sync("before the writing is saved");
  assert.deepEqual(mac.t, first);
  mac.sync();
  const { docs } = mac.w;
  Object.assign(mac, once);
  mac.sync();
  assert.deepEqual(mac.w.docs, docs);
});

test("what several devices answer about deleted files: one that wants them back brings them back everywhere", () => {
  for (const [first, second] of [
    ["back", "delete"],
    ["delete", "back"],
    ["back", "back"],
    ["delete", "delete"],
  ]) {
    const { server, mac, iPhone } = both([
      file("a", "It was raining.", { revisions: [named("v1", "It rained.")] }),
      file("b", "It was night."),
      file("c", "It snowed."),
    ]);
    const iPad = makeDevice("iPad", server, []);
    iPad.sync();
    mac.delete("a");
    mac.delete("b");
    mac.sync();
    iPhone.answer(first);
    iPad.answer(second);
    for (const d of [iPhone, iPad, mac, iPhone, iPad, mac]) d.sync();
    const isBack = [first, second].includes("back");
    for (const d of [mac, iPhone, iPad]) {
      const says = `${first}, ${second}: ${d.name}`;
      assert.equal(
        d.docs.a?.markdown,
        isBack ? "It was raining." : undefined,
        says,
      );
      assert.equal(!!d.docs.b, isBack, says);
      if (isBack) assert.deepEqual(d.named("a"), ["Draft"], says);
      assert.equal(d.s.answered, undefined, says);
    }
  }
});

test("simulation: two and three devices in random order lose nothing and end the same", async () => {
  const simulate = await simulation();
  for (let run = 0; run < 80; run++)
    assert.deepEqual(simulate(run), [], `run ${run}`);
});

test("simulation: it notices every rule that is switched off", async () => {
  for (const [off, { seenIn }] of Object.entries(RULES)) {
    const simulate = await simulation(off);
    const notices = (run) => {
      try {
        return simulate(run).length > 0;
      } catch {
        return true; // A round without an end.
      }
    };
    // Where it was seen last, or wherever it is after a change.
    let run = 0;
    if (notices(seenIn)) continue;
    while (run < 3000 && !notices(run)) run++;
    assert.ok(run < 3000, off);
  }
});
