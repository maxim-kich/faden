// What a device sends: how much at once, that a lost answer costs nothing, and
// the form of what travels.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTs } from "./load-ts.js";
import {
  at,
  both,
  file,
  makeDevice,
  makeServer,
  named,
  plain,
} from "./sync-devices.js";

const { setDailyGoal } = await loadTs("goals.ts");

let n = 0;
const newId = () => `s${++n}`;
const plan = (d, options) => {
  const planned = plain.planSends(d.w, d.s, "Mac", newId, {
    hasSettings: true,
    ...options,
  });
  d.s = planned.progress;
  return planned;
};
const alone = (docs) => makeDevice("Mac", makeServer(plain), docs);
const kinds = ({ sends }) => sends.map(({ unit }) => unit.kind);
const noted = (d) =>
  JSON.stringify(d.s, (_, v) => (v instanceof Map ? [...v] : v));

test("twenty tries without an answer leave one copy of the text, one list and one id", () => {
  const d = alone([
    file("a", "A long text.", { revisions: [named("v", "Before.")] }),
  ]);
  const first = plan(d).sends;
  for (let i = 0; i < 20; i++) assert.deepEqual(plan(d).sends, first);
  assert.equal(noted(d).split("A long text.").length, 2);
  assert.equal(d.s.sent.get("a").length, 1);
  assert.equal(d.s.sentLists.length, 1);
  assert.equal(d.s.sentSettings.length, 1);
  assert.equal(d.s.sentVersions.size, 1);
});

test("what was sent without an answer and then taken back is sent again", () => {
  const started = (docs) => {
    const d = alone(docs);
    d.addFolder("Part 1");
    d.sync();
    assert.deepEqual(plan(d).sends, []);
    return d;
  };
  const docs = () => [
    file("a", "It rained.", { revisions: [named("v", "Before.")] }),
  ];
  const version = (name) => ({
    revisions: [{ ...named("v", "Before."), name }],
  });
  for (const [kind, change, back] of [
    ["file", { markdown: "" }, { markdown: "It rained." }],
    ["file", { title: "New" }, { title: "Title of a" }],
    ["version", version("New"), version("Draft")],
    ["version", version(undefined), version("Draft")],
    ["list", { folder: "Part 1" }, { folder: "" }],
  ]) {
    const d = started(docs());
    d.change("a", change);
    assert.deepEqual(kinds(plan(d)), [kind]);
    d.change("a", back);
    const again = plan(d);
    assert.deepEqual(kinds(again), [kind]);
    // Also for as long as nobody answers, and under one id.
    assert.deepEqual(plan(d).sends, again.sends);
    d.sync();
    assert.deepEqual(plan(d).sends, []);
  }
  // A setting: chosen, and then as it was.
  const goal = started(docs());
  const { goals } = goal.w;
  goal.w = { ...goal.w, goals: setDailyGoal({}, 500, new Date(at(0))) };
  assert.deepEqual(kinds(plan(goal)), ["settings"]);
  goal.w = { ...goal.w, goals };
  const again = plan(goal);
  assert.deepEqual(kinds(again), ["settings"]);
  assert.deepEqual(plan(goal).sends, again.sends);
  assert.deepEqual(plan(goal, { hasSettings: false }).sends, []);
  goal.sync();
  assert.deepEqual(plan(goal).sends, []);
  // A new file that is empty again: the server may have its words.
  const d = started(docs());
  d.make(file("b", "Words.", { title: "Untitled" }));
  assert.deepEqual(kinds(plan(d)), ["file", "list"]);
  d.write("b", "");
  assert.deepEqual(kinds(plan(d)), ["file", "list"]);
  d.sync();
  assert.equal(d.docs.b.markdown, "");
});

test("only the newest text sent stays in the notes, and an earlier one keeps its id", () => {
  const d = alone([file("a", "First text.")]);
  const [{ unit: first }] = plan(d).sends;
  d.write("a", "Second text.", 2);
  const [{ unit: second }] = plan(d).sends;
  assert.notDeepEqual(first.file.sends, second.file.sends);
  assert.ok(!noted(d).includes("First text."));
  assert.ok(noted(d).includes("Second text."));
  d.write("a", "First text.", 3);
  const [{ unit: again }] = plan(d).sends;
  assert.deepEqual(again.file.sends, first.file.sends);
  assert.ok(!noted(d).includes("Second text."));
  // Another title is another send.
  d.change("a", { title: "New" });
  assert.notDeepEqual(plan(d).sends[0].unit.file.sends, first.file.sends);
});

test("a plan covers so many files, the newest first, and the list comes once none is left", () => {
  const docs = [1, 2, 3, 4, 5].map((i) =>
    file(`f${i}`, `Text ${i}.`, {
      updated: at(i),
      revisions: [named(`v${i}`, `Before ${i}.`)],
    }),
  );
  const d = alone(docs);
  const seen = [];
  for (const [files, more] of [
    [["f5", "f4"], true],
    [["f3", "f2"], true],
    [["f1"], false],
  ]) {
    const planned = plan(d, { limit: 2 });
    assert.equal(planned.more, more);
    assert.deepEqual([...d.s.sent.keys()], files);
    assert.deepEqual(
      kinds(planned),
      files
        .flatMap(() => ["version", "file"])
        .concat(more ? [] : ["list", "settings"]),
    );
    for (const out of planned.sends) d.s = plain.accepted(d.s, out, 1);
    seen.push(...files);
  }
  assert.equal(seen.length, 5);
  assert.deepEqual(plan(d, { limit: 2 }), {
    sends: [],
    progress: d.s,
    more: false,
  });
});

test("what can't be sent is left out: the other files, the list and the rest go", () => {
  const docs = [1, 2, 3, 4].map((i) =>
    file(`f${i}`, `Text ${i}.`, { updated: at(i) }),
  );
  docs[0].revisions = [named("v", "Too long."), named("w", "Short.")];
  const server = makeServer(plain);
  const mac = makeDevice("Mac", server, docs);
  const iPhone = makeDevice("iPhone", server, []);
  const out = [plain.fileKey("f4"), plain.fileKey("f3")];
  const tooLarge = new Set([...out, plain.versionKey("f1", "v")]);
  mac.leaveOut = (key) => tooLarge.has(key);
  mac.limit = 1;
  assert.equal(plan(mac, { limit: 1, leaveOut: mac.leaveOut }).more, true);
  mac.sync();
  assert.deepEqual(server.took, [
    "file Title of f2",
    "version",
    "file Title of f1",
    "list",
    "settings",
  ]);
  assert.ok(!mac.s.sent.has("f4"));
  iPhone.sync();
  assert.deepEqual(Object.keys(iPhone.docs).sort(), ["f1", "f2"]);
  // Once they can be sent, they are.
  mac.leaveOut = undefined;
  mac.sync();
  iPhone.sync();
  assert.deepEqual(Object.keys(iPhone.docs).sort(), ["f1", "f2", "f3", "f4"]);
  assert.deepEqual(iPhone.named("f1").length, 2);
});

test("with a limit, two devices end the same", () => {
  const docs = Array.from({ length: 7 }, (_, i) => file(`f${i}`, `Text ${i}.`));
  const server = makeServer(plain);
  const mac = makeDevice("Mac", server, docs);
  const iPhone = makeDevice("iPhone", server, []);
  mac.limit = 2;
  mac.sync();
  iPhone.sync();
  assert.equal(iPhone.w.docs.length, 7);
  assert.deepEqual(server.took.slice(-2), ["list", "settings"]);
});

/** All answers get lost. Then `change`, and what the server refuses is asked
 *  for: is each of them this device's own? */
const afterLostAnswers = (change) => {
  const server = makeServer(plain);
  const d = makeDevice("Mac", server, [
    file("a", "One.", { revisions: [named("v", "Zero.")] }),
    file("b", "Two."),
  ]);
  for (const out of plan(d).sends) server.take(out);
  change(d);
  // Where there was no room, only ids and fingerprints are left.
  for (const list of d.s.sent.values())
    for (const sent of list) delete sent.markdown;
  const { w } = d;
  for (let i = 0; i < 4; i++)
    for (const out of plan(d).sends) {
      const { rev, newer } = server.take(out);
      if (!newer) {
        d.s = plain.accepted(d.s, out, rev);
        continue;
      }
      const { unit } = server.read(plain.unitKey(out.unit));
      assert.ok(plain.isOwnSend(d.s, unit), `${unit.kind} is from here`);
      d.s = plain.accepted(d.s, { unit, base: 0 }, newer);
    }
  assert.equal(d.w, w);
  assert.deepEqual(plan(d).sends, []);
  const has = (key) => server.read(key).unit;
  for (const doc of d.w.docs) {
    assert.equal(has(plain.fileKey(doc.id)).file.markdown, doc.markdown);
    for (const v of doc.revisions ?? [])
      assert.equal(has(plain.versionKey(doc.id, v.id)).revision.name, v.name);
  }
};
for (const [what, change] of Object.entries({
  "nothing changed": () => {},
  "the text changed": (d) => d.write("a", "One more.", 3),
  "the title changed": (d) => d.rename("a", "New"),
  "the version got another name": (d) =>
    d.change("a", { revisions: [named("v", "Zero.", "Best")] }),
  "the version lost its name": (d) =>
    d.change("a", { revisions: [{ ...named("v", "Zero."), name: undefined }] }),
  "the file was moved": (d) => {
    d.addFolder("Notes");
    d.rename("a", "Title of a", "Notes");
  },
  "a goal was set": (d) => {
    d.w = { ...d.w, goals: { daily: 500 } };
  },
}))
  test(`answers got lost, then ${what}: what is on the server is known as this device's own`, () =>
    afterLostAnswers(change));

test("what another device sent isn't taken for this one's own", () => {
  const { server, mac, iPhone } = both([
    file("a", "One.", { revisions: [named("v", "Zero.")] }),
  ]);
  for (const d of [mac, iPhone]) {
    d.write("a", `From ${d.name}.`, 2);
    d.change("a", { revisions: [named("v", "Zero.", d.name)] });
    d.addFolder(d.name);
    d.w = { ...d.w, goals: { daily: d.name.length } };
  }
  iPhone.sync();
  const { sends } = plan(mac);
  assert.deepEqual(
    sends.map(({ unit }) => unit.kind),
    ["version", "file", "list", "settings"],
  );
  for (const { unit } of sends)
    assert.ok(!plain.isOwnSend(mac.s, server.read(plain.unitKey(unit)).unit));
});

test("the answer got lost and another device wrote on: that isn't this one's own", () => {
  const { server, mac, iPhone } = both([file("a", "One.")]);
  mac.write("a", "Two.", 2);
  mac.addFolder("Notes");
  mac.sync("before the answers");
  const keys = [plain.fileKey("a"), plain.unitKey({ kind: "list" })];
  const isOwn = () =>
    keys.map((key) => plain.isOwnSend(mac.s, server.read(key).unit));
  assert.deepEqual(isOwn(), [true, true]);
  iPhone.sync();
  iPhone.write("a", "Two and three.", 3);
  iPhone.addFolder("Ideas");
  iPhone.sync();
  assert.deepEqual(isOwn(), [false, false]);
});

test("this device's own version comes in: the writing stays the same object", () => {
  const { mac } = both([file("a", "One.")]);
  mac.change("a", { revisions: [named("v", "Zero.")] });
  mac.sync("before the answers");
  const { w } = mac;
  mac.sync();
  assert.equal(mac.w, w);
  assert.ok(mac.s.versions.has(plain.versionKey("a", "v")));
});

test("a version renamed after a lost answer is there once, under its new name", () => {
  const { mac, iPhone } = both([file("a", "One.")]);
  mac.change("a", { revisions: [named("v", "Zero.")] });
  mac.sync("before the answers");
  mac.change("a", { revisions: [named("v", "Zero.", "Best")] });
  mac.sync();
  iPhone.sync();
  assert.deepEqual(mac.named("a"), ["Best"]);
  assert.deepEqual(iPhone.named("a"), ["Best"]);
});

test("a name cleared after a lost answer stays cleared", () => {
  const { mac, iPhone } = both([file("a", "One.")]);
  mac.change("a", { revisions: [named("v", "Zero.")] });
  mac.sync("before the answers");
  mac.clearName("a", "v");
  mac.sync();
  iPhone.sync();
  assert.deepEqual([mac.named("a"), iPhone.named("a")], [[], []]);
});

test("a file deleted after the answers for it and its version got lost stays deleted", () => {
  const { mac, iPhone } = both([file("a", "One."), file("b", "Two.")]);
  mac.write("a", "One more.", 2);
  mac.change("a", { revisions: [named("v", "Zero.")] });
  mac.sync("before the answers");
  mac.delete("a");
  mac.sync();
  iPhone.sync();
  assert.deepEqual([mac.docs.a, iPhone.docs.a], [undefined, undefined]);
});

test("a name sent long ago says nothing about a new clash", () => {
  const { mac, iPhone } = both([file("a", "One.")]);
  const name = (d, x) => d.change("a", { revisions: [named("v", "Zero.", x)] });
  name(mac, "Draft");
  mac.sync("before the answers");
  mac.sync();
  iPhone.sync();
  name(iPhone, "Best");
  iPhone.sync();
  mac.sync();
  name(iPhone, "Draft");
  iPhone.sync();
  name(mac, "Last");
  mac.sync();
  iPhone.sync();
  for (const d of [mac, iPhone])
    assert.deepEqual(d.named("a").sort(), ["Draft", "Last"]);
});

test("a text sent before its file was deleted and brought back goes under a new id", () => {
  const { mac } = both([file("a", "One.")]);
  mac.write("a", "Two.", 2);
  const [{ unit: before }] = plan(mac).sends;
  mac.delete("a");
  mac.bringBack("a");
  mac.s = plain.settle(mac.s, mac.w.docs);
  const [{ unit: after }] = plan(mac).sends;
  assert.equal(after.file.back, 1);
  assert.notEqual(after.file.sends.at(-1), before.file.sends.at(-1));
});

test("the answer got lost and another device wrote on: put together, if the text is still known", () => {
  const paragraphs = (...list) => list.join("\n\n");
  for (const isFreed of [false, true]) {
    const { mac, iPhone } = both([file("a", "One.\n\nTwo.\n\nThree.")]);
    mac.write("a", paragraphs("One, new.", "Two.", "Three."), 1);
    mac.sync("before the answers");
    iPhone.sync();
    iPhone.write("a", paragraphs("One, new.", "Two.", "Three, new."), 2);
    iPhone.sync();
    mac.write("a", paragraphs("One, new.", "Two, new.", "Three."), 3);
    if (isFreed) delete mac.s.sent.get("a")[0].markdown;
    mac.sync();
    const [clash] = plain.openClashes(mac.s, mac.docs.a);
    if (isFreed) {
      assert.equal(clash.choices, undefined);
      assert.deepEqual(mac.named("a"), ["From iPhone", "From Mac"]);
    } else {
      assert.equal(clash, undefined);
      assert.equal(
        mac.docs.a.markdown,
        paragraphs("One, new.", "Two, new.", "Three, new."),
      );
    }
  }
});

test("the answer got lost and another device deleted the file: it stays deleted, unless it was written in", () => {
  for (const isFreed of [false, true])
    for (const goesOn of [false, true]) {
      const { mac, iPhone } = both([file("a", "One."), file("b", "Two.")]);
      mac.write("a", "One, new.", 1);
      mac.sync("before the answers");
      iPhone.sync();
      iPhone.delete("a");
      iPhone.sync();
      if (isFreed) delete mac.s.sent.get("a")[0].markdown;
      if (goesOn) mac.write("a", "One, new, and more.", 3);
      for (const d of [mac, iPhone, mac]) d.sync();
      for (const d of [mac, iPhone])
        assert.equal(
          d.docs.a?.markdown,
          goesOn ? "One, new, and more." : undefined,
        );
    }
});

test("only fields with a name of their own travel", () => {
  const extra = { secret: "stays here" };
  const comment = {
    ...{ id: "c", quote: "q", text: "t", author: "You", resolved: false },
    ...{ created: at(0), updated: at(0), ...extra },
    replies: [{ id: "r", author: "You", text: "r", ...extra }],
    anchor: { text: "q", prefix: "", suffix: "", offset: 0, ...extra },
  };
  const d = alone([
    file("a", "One.", {
      comments: [comment],
      revisions: [{ ...named("v", "Zero."), ...extra }],
      ...extra,
    }),
  ]);
  const { sends } = plan(d);
  assert.equal(sends.length, 4);
  for (const { unit } of sends) {
    const content = plain.contentOf(unit);
    assert.equal(content.format, 1);
    assert.ok(!JSON.stringify(content).includes("stays here"));
    const read = plain.unitOf(unit.kind, JSON.parse(JSON.stringify(content)));
    assert.deepEqual(read, JSON.parse(JSON.stringify(unit)));
  }
});

test("a unit from a newer app is refused, and one that no app makes", () => {
  const d = alone([
    file("a", "One.", { revisions: [named("v", "Zero.")], folder: "Notes" }),
  ]);
  const refused = (code) => (error) =>
    error instanceof plain.UnitError && error.code === code;
  for (const { unit } of plan(d).sends) {
    const { kind } = unit;
    const change = (extra) => () =>
      plain.unitOf(kind, {
        ...structuredClone(plain.contentOf(unit)),
        ...extra,
      });
    assert.throws(change({ format: 2 }), refused("newer-format"));
    assert.throws(change({ format: 2, sends: 3 }), refused("newer-format"));
    assert.throws(change({ colour: "red" }), refused("newer-format"));
    for (const format of [undefined, 0, "1", 1.5])
      assert.throws(change({ format }), refused("damaged"));
    const [field] = Object.keys(plain.contentOf(unit)).slice(-1);
    assert.throws(change({ [field]: undefined }), refused("damaged"));
    assert.throws(() => plain.unitOf(kind, null), refused("damaged"));
  }
  const inside = [
    [
      "version",
      { format: 1, file: "a", revision: { ...named("v", "x"), pinned: true } },
    ],
    [
      "list",
      {
        format: 1,
        folders: [
          {
            id: "x",
            name: "N",
            parent: "",
            order: [],
            scroll: false,
            icon: "y",
          },
        ],
        places: [],
        sends: [],
      },
    ],
  ];
  for (const [kind, content] of inside)
    assert.throws(() => plain.unitOf(kind, content), refused("newer-format"));
  // A setting it doesn't know is kept (tests/sync-settings.test.js).
  plain.unitOf("settings", { format: 1, entries: { rhythm: [1] } });
});

test("what would keep the app from opening its writing at the next start isn't taken in", async () => {
  const comment = {
    ...{ id: "c", quote: "q", text: "t", author: "You", resolved: false },
    ...{ created: at(0), updated: at(0), replies: [] },
    anchor: { text: "q", prefix: "", suffix: "", offset: 0 },
  };
  const content = { type: "doc", content: [{ type: "paragraph" }] };
  const good = file("a", "One.", {
    ...{ comments: [comment], content, folder: "Notes" },
    revisions: [named("v", "Zero.")],
  });
  const { sends } = plan(alone([good]));
  const contentOf = (kind) =>
    plain.contentOf(sends.map((x) => x.unit).find((x) => x.kind === kind));
  const { initialWorkspace, validateWorkspace } = await loadTs("workspace.ts");
  const opens = (doc) =>
    validateWorkspace({
      ...initialWorkspace(false),
      docs: [{ ...structuredClone(good), ...doc }],
    });
  opens({});
  for (const bad of [
    { id: "" },
    { updated: "yesterday" },
    { comments: [comment, comment] },
    ...[
      { id: "" },
      { author: "Someone" },
      { created: "" },
      { updated: "soon" },
      { anchor: { ...comment.anchor, offset: -1 } },
    ].map((change) => ({ comments: [{ ...comment, ...change }] })),
    { content: { type: "paragraph" } },
    { content: { type: "doc", content: [{ type: "video" }] } },
  ]) {
    assert.throws(() => opens(bad), JSON.stringify(bad));
    const unit = { ...contentOf("file"), ...bad };
    assert.throws(() => plain.unitOf("file", unit), { code: "damaged" });
  }
  const version = contentOf("version");
  for (const bad of [{ id: "" }, { at: "then" }, { captured: "x" }]) {
    const revision = { ...version.revision, ...bad };
    assert.throws(() => plain.unitOf("version", { ...version, revision }), {
      code: "damaged",
    });
  }
  assert.throws(() => plain.unitOf("version", { ...version, file: "" }), {
    code: "damaged",
  });
  const list = contentOf("list");
  const own = list.folders.find((x) => x.id).id;
  for (const bad of [
    ...["", ".", "..", "a/b"].map((name) => ({ name })),
    // In a folder that isn't there, and in itself.
    { parent: "elsewhere" },
    { parent: own },
  ]) {
    const folders = list.folders.map((x) => (x.id ? { ...x, ...bad } : x));
    assert.throws(() => plain.unitOf("list", { ...list, folders }), {
      code: "damaged",
    });
  }
});

test("a text with quotes nested deeper than the app opens again is sent as Markdown", async () => {
  const { sourceOnlyReason } = await loadTs("markdownPolicy.ts");
  const markdown = `${"> ".repeat(450)}One.`;
  let node = { type: "paragraph", content: [{ type: "text", text: "One." }] };
  for (let i = 0; i < 450; i++) node = { type: "blockquote", content: [node] };
  const mac = file("a", markdown, {
    content: { type: "doc", content: [node] },
  });
  const { sends } = plan(alone([mac]));
  const { unit } = sends.find((x) => x.unit.kind === "file");
  const { file: read } = plain.unitOf("file", plain.contentOf(unit));
  assert.equal(read.markdown, markdown);
  assert.equal(read.content, undefined);
  assert.equal(plain.newDoc(read).sourceOnlyReason, sourceOnlyReason(markdown));
});
