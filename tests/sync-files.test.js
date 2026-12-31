// Sync's rules for one file on two devices (src/sync/): what it becomes
// when both have it, and that nothing written is lost.
import test from "node:test";
import assert from "node:assert/strict";
import { loadChanged } from "./load-ts.js";
// The words of comments are followed by a mark, `by`: here it travels as well.
const marked = [
  {
    path: "sync/format.ts",
    from: "    Object.keys(fields).flatMap(",
    to: '    [...Object.keys(fields), "by"].flatMap(',
  },
];
const cache = new Map();
const loadTs = (path) => loadChanged(path, marked, cache);
const { meet, meetVersion, versionFingerprint, sameFile } =
  await loadTs("sync/files.ts");
const { commonFile, fileUnit, fingerprint } = await loadTs("sync/units.ts");
const { joinComments } = await loadTs("sync/comments.ts");

const at = (minute) =>
  new Date(Date.parse("2026-12-28T14:00:00Z") + minute * 60_000).toISOString();
const file = (extra = {}) => ({
  id: "chapter",
  title: "Chapter 1",
  folder: "Novel",
  markdown: "It was raining.",
  originalMarkdown: "It was raining.",
  updated: at(0),
  comments: [],
  proposals: [],
  translations: {},
  chat: [],
  ...extra,
});
const comment = (id, text, extra = {}) => ({
  id,
  quote: "raining",
  text,
  author: "You",
  resolved: false,
  replies: [],
  created: at(0),
  updated: at(0),
  anchor: { text: "raining", prefix: "It was ", suffix: ".", offset: 7 },
  ...extra,
});
const reply = (id, text, minute = 1) => ({
  id,
  author: "You",
  text,
  created: at(minute),
});
const nameOf = (kept) =>
  kept.why === "original text"
    ? { name: "Original" }
    : {
        name: `From ${kept.device}, ${kept.at}`,
        description: "Changed on both devices",
      };

/** The Mac's file and the iPhone's meet on the Mac, after both had `before`. */
function meetOnMac(before, mac, iPhone, extra = {}) {
  const common = before && commonFile(fileUnit(before, null, "Mac"), 1);
  const input = {
    common,
    there: fileUnit(iPhone, common, "iPhone"),
    rev: 2,
    device: "Mac",
    now: at(60),
    nameOf,
    isKept: () => true,
    ...extra,
  };
  const met = meet({ ...input, doc: mac });
  // Stopped before it noted how far it was, the Mac does it again, later.
  const again = meet({ ...input, doc: met.doc, now: at(90) });
  assert.equal(again.doc, met.doc, "doing it again changes nothing");
  assert.ok(sameFile(again.unit, met.unit));
  assert.equal(again.send, met.send);
  return met;
}
const names = (doc) => (doc.revisions ?? []).map((v) => v.name);
const texts = (doc) => (doc.revisions ?? []).map((v) => v.markdown);

test("new text from the iPhone comes in, and the text from before is a version", () => {
  const before = file();
  const { doc, send } = meetOnMac(
    before,
    before,
    file({ markdown: "It was snowing.", updated: at(5) }),
  );
  assert.equal(doc.markdown, "It was snowing.");
  assert.equal(doc.updated, at(5));
  assert.deepEqual(texts(doc), ["It was raining."]);
  assert.deepEqual(names(doc), [undefined]);
  assert.equal(doc.revisions[0].captured, at(60));
  assert.equal(send, false);
});

test("an empty file that gets its text leaves no empty version", () => {
  const before = file({ markdown: "", originalMarkdown: undefined });
  const { doc } = meetOnMac(before, before, file({ updated: at(5) }));
  assert.equal(doc.revisions, undefined);
});

test("text written only here stays and is sent", () => {
  const before = file();
  const mac = file({ markdown: "It was snowing.", updated: at(5) });
  const { doc, unit, send } = meetOnMac(before, mac, before);
  assert.equal(doc, mac);
  assert.equal(unit.editedOn, "Mac");
  assert.equal(send, true);
});

test("the same change on both is no conflict", () => {
  const mac = file({ markdown: "It was snowing.", updated: at(5) });
  const met = meetOnMac(file(), mac, { ...mac, updated: at(6) });
  assert.equal(met.doc.markdown, "It was snowing.");
  assert.equal(met.doc.revisions, undefined);
  assert.equal(met.textChangedOnBoth, undefined);
  assert.equal(met.send, false);
});

for (const [who, minute] of [
  ["Mac", 9],
  ["iPhone", 1],
])
  test(`both changed the text: the later one, from the ${who}, stands and both are named versions`, () => {
    const met = meetOnMac(
      file(),
      file({ markdown: "Mac text", updated: at(minute) }),
      file({ markdown: "iPhone text", updated: at(5) }),
    );
    const other = who === "Mac" ? "iPhone" : "Mac";
    assert.equal(met.doc.markdown, `${who} text`);
    const both = [`${other} text`, `${who} text`];
    assert.deepEqual(texts(met.doc).sort(), both.toSorted());
    for (const { name, markdown } of met.doc.revisions)
      assert.ok(name.startsWith(`From ${markdown.split(" ")[0]}, `));
    assert.equal(met.textChangedOnBoth, who === "Mac" ? "here" : "there");
    assert.equal(met.send, who === "Mac");
    assert.equal(met.unit.editedOn, who);
  });

test("a text that gives way is kept even if a named version has it: that name may be cleared elsewhere", () => {
  const named = { id: "v1", markdown: "Mac text", at: at(1), name: "Storm" };
  const { doc } = meetOnMac(
    file(),
    file({ markdown: "Mac text", updated: at(1), revisions: [named] }),
    file({ markdown: "iPhone text", updated: at(5) }),
  );
  assert.deepEqual(names(doc), [
    "Storm",
    `From Mac, ${at(1)}`,
    `From iPhone, ${at(5)}`,
  ]);
});

test("two devices that keep the same text from elsewhere make a copy each, a repeat makes none", () => {
  const copyOn = (markdown) =>
    meetOnMac(
      file(),
      file({ markdown, updated: at(1) }),
      file({ markdown: "iPhone text", updated: at(5) }),
    ).doc.revisions.find((v) => v.markdown === "iPhone text").id;
  assert.notEqual(copyOn("Mac text"), copyOn("iPad text"));
  assert.equal(copyOn("Mac text"), copyOn("Mac text"));
});

test("an automatic version with that text isn't enough: it may be thinned", () => {
  const auto = { id: "v1", markdown: "Mac text", at: at(1) };
  const { doc } = meetOnMac(
    file(),
    file({ markdown: "Mac text", updated: at(1), revisions: [auto] }),
    file({ markdown: "iPhone text", updated: at(5) }),
  );
  assert.equal(names(doc).filter(Boolean).length, 2);
});

test("the same file on both with nothing in common follows the rule for both changed", () => {
  const { doc } = meetOnMac(
    null,
    file({ markdown: "Mac text", updated: at(1) }),
    file({ markdown: "iPhone text", updated: at(5) }),
  );
  assert.equal(doc.markdown, "iPhone text");
  assert.deepEqual(texts(doc), ["Mac text", "iPhone text"]);
});

test("a new title here and new text there is no conflict", () => {
  const met = meetOnMac(
    file(),
    file({ title: "The storm" }),
    file({ markdown: "It was snowing.", updated: at(5) }),
  );
  assert.equal(met.doc.title, "The storm");
  assert.equal(met.doc.markdown, "It was snowing.");
  assert.equal(met.unit.editedOn, "iPhone");
  assert.equal(met.titleGaveWay, undefined);
  assert.equal(met.send, true);
});

test("both changed the title: the server's stands, and the other is told", () => {
  const met = meetOnMac(
    file(),
    file({ title: "The storm" }),
    file({ title: "The rain" }),
  );
  assert.equal(met.doc.title, "The rain");
  assert.equal(met.titleGaveWay, "The storm");
});

test("two different original texts: the server's stays, the other is a named version", () => {
  const { doc } = meetOnMac(
    null,
    file({
      originalMarkdown: "Mac draft",
      revisions: [{ id: "v1", markdown: "Second draft", at: at(-60) }],
    }),
    file({ originalMarkdown: "iPhone draft" }),
  );
  assert.equal(doc.originalMarkdown, "iPhone draft");
  const kept = doc.revisions.find((v) => v.name === "Original");
  assert.equal(kept.markdown, "Mac draft");
  assert.equal(kept.at, at(-60));
  assert.ok(!("description" in kept));
});

test("an original text only one of them has stays", () => {
  const { doc, send } = meetOnMac(
    null,
    file(),
    file({ originalMarkdown: undefined }),
  );
  assert.equal(doc.originalMarkdown, "It was raining.");
  assert.equal(send, true);
});

test("what belongs to the device stays, and the visual form goes with its text", () => {
  const content = { type: "doc", content: [] };
  const before = file({
    fileHandle: "/novel/1.md",
    fileHash: "abc",
    content: { type: "doc" },
    sourceAnchors: [],
    chat: [{ role: "user", content: "hi" }],
  });
  const { doc } = meetOnMac(
    before,
    before,
    file({ markdown: "New", updated: at(5), content }),
  );
  assert.equal(doc.fileHandle, "/novel/1.md");
  assert.equal(doc.folder, "Novel");
  assert.equal(doc.chat.length, 1);
  assert.equal(doc.content, content);
  assert.equal(doc.sourceAnchors, undefined);
});

test("text that needs the Markdown view opens there", () => {
  const { doc } = meetOnMac(
    file(),
    file({ content: { type: "doc" } }),
    file({ markdown: "A note[^1]", updated: at(5) }),
  );
  assert.match(doc.sourceOnlyReason, /Footnotes/);
  assert.equal(doc.content, undefined);
});

// Comments.
const both = (comments) => file({ comments });
const said = (doc) =>
  doc.comments.map((c) => [c.text, ...c.replies.map((r) => r.text)]);

test("a comment here and new text there: both stay", () => {
  const met = meetOnMac(
    file(),
    both([comment("a", "Too wet?")]),
    file({ markdown: "It was snowing.", updated: at(5) }),
  );
  assert.equal(met.doc.markdown, "It was snowing.");
  assert.deepEqual(said(met.doc), [["Too wet?"]]);
  assert.equal(met.send, true);
});

test("new comments and new replies from both sides stay", () => {
  const { doc } = meetOnMac(
    both([comment("a", "Too wet?")]),
    both([
      comment("a", "Too wet?", { replies: [reply("m", "No", 3)] }),
      comment("b", "From the Mac"),
    ]),
    both([
      comment("a", "Too wet?", { replies: [reply("i", "Yes", 2)] }),
      comment("c", "From the iPhone"),
    ]),
  );
  assert.deepEqual(said(doc), [
    ["Too wet?", "Yes", "No"],
    ["From the iPhone"],
    ["From the Mac"],
  ]);
});

for (const minute of [1, 9])
  test(`a comment worded differently on both keeps the later text, the earlier as a reply (${minute})`, () => {
    const { doc } = meetOnMac(
      both([comment("a", "Too wet?")]),
      both([comment("a", "Mac words", { updated: at(minute) })]),
      both([comment("a", "iPhone words", { updated: at(5) })]),
    );
    assert.deepEqual(said(doc), [
      minute === 9
        ? ["Mac words", "iPhone words"]
        : ["iPhone words", "Mac words"],
    ]);
  });

test("a reply worded differently on both stays twice", () => {
  const { doc } = meetOnMac(
    both([
      comment("a", "Too wet?", {
        replies: [
          { id: "r", author: "You", text: "No" },
          { id: "s", author: "You", text: "Why?" },
        ],
      }),
    ]),
    both([
      comment("a", "Too wet?", {
        replies: [
          { id: "r", author: "You", text: "No, dry" },
          { id: "s", author: "You", text: "Why?" },
        ],
      }),
    ]),
    both([
      comment("a", "Too wet?", {
        replies: [
          { id: "r", author: "You", text: "No, damp" },
          { id: "s", author: "You", text: "Why?" },
        ],
      }),
    ]),
  );
  assert.deepEqual(said(doc), [["Too wet?", "No, damp", "Why?", "No, dry"]]);
});

test("a deleted comment or reply goes, unless something was written in it since", () => {
  const before = both([
    comment("a", "Gone"),
    comment("b", "Reworded"),
    comment("c", "Answered"),
    comment("d", "Resolved"),
    comment("e", "Stays", { replies: [reply("x", "Out"), reply("y", "Old")] }),
  ]);
  const deletedMost = both([comment("e", "Stays")]);
  const wrote = both([
    comment("a", "Gone"),
    comment("b", "Reworded well", { updated: at(5) }),
    comment("c", "Answered", { replies: [reply("n", "Yes")] }),
    comment("d", "Resolved", { resolved: true, updated: at(5) }),
    comment("e", "Stays", { replies: [reply("x", "Out"), reply("y", "New")] }),
  ]);
  const left = [["Reworded well"], ["Answered", "Yes"], ["Stays", "New"]];
  const sorted = (doc) => said(doc).sort();
  assert.deepEqual(
    sorted(meetOnMac(before, deletedMost, wrote).doc),
    [...left].sort(),
  );
  assert.deepEqual(
    sorted(meetOnMac(before, wrote, deletedMost).doc),
    [...left].sort(),
  );
});

test("a comment resolved on one device is resolved on both, unless the other answered", () => {
  const open = both([comment("a", "Too wet?")]);
  const resolved = both([
    comment("a", "Too wet?", { resolved: true, updated: at(5) }),
  ]);
  const answered = both([
    comment("a", "Too wet?", { replies: [reply("n", "No")], updated: at(4) }),
  ]);
  const isResolved = (...files) => meetOnMac(...files).doc.comments[0].resolved;
  assert.equal(isResolved(open, resolved, open), true);
  assert.equal(isResolved(open, open, resolved), true);
  assert.equal(isResolved(open, resolved, answered), false);
  assert.equal(isResolved(open, answered, resolved), false);
  assert.equal(isResolved(resolved, open, resolved), false);
});

test("where a comment stands follows the text that stands, and is no change of its own", () => {
  const place = (offset) => ({
    anchor: { text: "raining", prefix: "", suffix: "", offset },
  });
  const moved = both([comment("a", "Too wet?", place(90))]);
  const here = both([comment("a", "Too wet?")]);
  const met = meetOnMac(here, here, moved);
  assert.equal(met.doc, here);
  assert.equal(met.send, false);
  const { doc } = meetOnMac(here, here, {
    ...moved,
    markdown: "New text",
    updated: at(5),
  });
  assert.equal(doc.comments[0].anchor.offset, 90);
  // The text is the same on both: the comment stays where it is here.
  const answered = both([
    comment("a", "Too wet?", { ...place(90), replies: [reply("n", "No")] }),
  ]);
  assert.equal(
    meetOnMac(here, here, answered).doc.comments[0].anchor.offset,
    7,
  );
});

test("with nothing in common, comments and replies from both stay", () => {
  const joined = joinComments(
    undefined,
    [comment("a", "Same", { replies: [reply("m", "Mac")] }), comment("b", "B")],
    [comment("a", "Same", { replies: [reply("i", "iPhone", 2)] })],
    "there",
    2,
  );
  assert.deepEqual(said({ comments: joined }), [
    ["Same", "Mac", "iPhone"],
    ["B"],
  ]);
});

// Versions.
const version = (extra = {}) => ({
  file: "chapter",
  revision: { id: "v", markdown: "Draft", at: at(0), name: "Draft", ...extra },
});
const meetNames = (before, here, there) => {
  const common = versionFingerprint(before.revision);
  const kept = meetVersion(common, here, there, [here.revision], 2);
  assert.equal(new Set(kept.map((v) => v.revision.id)).size, kept.length);
  // Again, with what is kept under the id they share.
  const mine = kept.find((v) => v.revision.id === "v");
  const stored = kept.map((v) => v.revision);
  for (const v of meetVersion(common, mine, there, stored, 2))
    assert.ok(
      kept.some((k) => k.revision.id === v.revision.id),
      "doing it again adds nothing",
    );
  return kept.map((v) => v.revision.name);
};

test("a version renamed on one device has the new name on both", () => {
  const a = version();
  const b = version({ name: "First draft" });
  assert.deepEqual(meetNames(a, b, a), ["First draft"]);
  assert.deepEqual(meetNames(a, a, b), ["First draft"]);
});

test("a version named differently on both is kept twice", () => {
  assert.deepEqual(
    meetNames(version(), version({ name: "Mac" }), version({ name: "iPhone" })),
    ["iPhone", "Mac"],
  );
});

test("a version whose name was cleared on one and changed on the other keeps the name", () => {
  const cleared = version({ name: undefined });
  const renamed = version({ name: "iPhone" });
  assert.deepEqual(meetNames(version(), cleared, renamed), ["iPhone"]);
  assert.deepEqual(meetNames(version(), renamed, cleared), ["iPhone"]);
});

test("a copy of a version the writer renamed since isn't replaced", () => {
  const common = versionFingerprint(version().revision);
  const [mac, iPhone] = [version({ name: "Mac" }), version({ name: "iPhone" })];
  const [, copy] = meetVersion(common, mac, iPhone, [mac.revision], 2);
  const renamed = { ...copy.revision, name: "Mine" };
  const stored = [mac.revision, renamed];
  // The same again: it is there, under the writer's name.
  assert.deepEqual(meetVersion(common, mac, iPhone, stored, 2), [iPhone]);
  // Another clash later.
  const [, later] = meetVersion(common, mac, iPhone, stored, 5);
  assert.notEqual(later.revision.id, renamed.id);
  assert.equal(later.revision.name, "Mac");
});

const thread = (...replies) =>
  both([
    comment("a", "Too wet?", {
      replies: replies.map(([id, text]) => reply(id, text)),
    }),
  ]);
const copyOf = (met, text) =>
  met.doc.comments[0].replies.find((r) => r.text === text).id;

test("a copy of a reply the writer edited since isn't replaced", () => {
  const before = thread(["r", "No"]);
  const met = meetOnMac(before, thread(["r", "A"]), thread(["r", "B"]));
  // A third device still has the old state in common.
  const { doc } = meetOnMac(
    before,
    thread(["r", "A"]),
    thread(["r", "B"], [copyOf(met, "A"), "C"]),
    { rev: 3 },
  );
  assert.deepEqual(said(doc)[0].sort(), ["A", "B", "C", "Too wet?"]);
});

test("words written again after their copy was deleted stay in the next clash", () => {
  const before = thread(["r", "No"]);
  const met = meetOnMac(before, thread(["r", "A"]), thread(["r", "B"]));
  const common = thread(["r", "B"], [copyOf(met, "A"), "A"]);
  // Deleted on both, or only on one: the reply is A here and C there now.
  for (const [mac, iPhone] of [
    [thread(["r", "A"]), thread(["r", "C"])],
    [thread(["r", "A"], [copyOf(met, "A"), "A"]), thread(["r", "C"])],
    [thread(["r", "A"]), thread(["r", "C"], [copyOf(met, "A"), "A"])],
  ])
    assert.deepEqual(said(meetOnMac(common, mac, iPhone, { rev: 4 }).doc), [
      ["Too wet?", "C", "A"],
    ]);
});

test("the earlier words of a comment, edited or deleted as a reply since, stay in the next clash", () => {
  const words = (text, minute, replies = []) =>
    both([comment("a", text, { updated: at(minute), replies })]);
  const before = words("Too wet?", 0);
  const mac = words("Mac words", 1);
  const { doc } = meetOnMac(before, mac, words("iPhone words", 5));
  const [copy] = doc.comments[0].replies;
  const edited = [{ ...copy, text: "Edited since" }];
  const next = meetOnMac(before, mac, words("iPhone words", 5, edited), {
    rev: 3,
  });
  assert.deepEqual(said(next.doc)[0].sort(), [
    "Edited since",
    "Mac words",
    "iPhone words",
  ]);
  // Both deleted it, and the comment has those words again here.
  const last = meetOnMac(
    words("iPhone words", 5, [copy]),
    words("Mac words", 6),
    words("Other words", 7),
    { rev: 4 },
  );
  assert.deepEqual(said(last.doc), [["Other words", "Mac words"]]);
});

// Many small changes on several devices, in random order. The writer also
// changes and deletes what the rules made (copies of replies, earlier words,
// kept versions), and uses the same few words again and again. So each text
// written in a comment has a mark of its own, `by`, which goes with it.
test("whatever is written on two or three devices, all end the same and nothing written is lost", () => {
  for (let run = 0; run < 200; run++) {
    let seed = run * 7919 + 1;
    const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const pick = (list) => list[Math.floor(random() * list.length)];
    let n = 0;
    // What must be on the page or in a version with a name, and which words
    // must be in the comments, each with the comment or reply they were
    // written in.
    const texts = new Set(["It was raining."]);
    const notes = new Map();
    const sameAs = new Map();
    const wrote = (id, text) => {
      notes.set(++n, { id, text });
      return { text, by: n };
    };
    const word = () => pick(["yes", "no", "why", `word ${n}`]);
    /** The writer replaced or deleted these words. */
    const gone = (by) => {
      if (!notes.delete(by)) return;
      for (const [other, same] of sameAs) if (same === by) gone(other);
    };
    const start = file({
      comments: [
        comment("a", "", {
          ...wrote("a", "yes"),
          replies: [{ ...reply("r", ""), ...wrote("r", "no") }],
        }),
      ],
    });
    const server = {
      rev: 1,
      unit: fileUnit(start, null, "Mac"),
      versions: new Map(),
    };
    const devices = ["Mac", "iPhone", "iPad"]
      .slice(0, 2 + (run % 2))
      .map((name) => ({
        name,
        skew: Math.floor(random() * 7) - 3,
        doc: start,
        common: commonFile(server.unit, 1),
        versions: new Map(),
      }));
    const current = (text) =>
      server.unit.markdown === text ||
      devices.some(
        (d) => d.doc.markdown === text && d.common.markdown !== text,
      );
    const syncVersions = (d) => {
      const mine = new Map((d.doc.revisions ?? []).map((v) => [v.id, v]));
      for (const [id, there] of server.versions) {
        const here = mine.get(id);
        const kept = here
          ? meetVersion(
              d.versions.get(id),
              { file: "chapter", revision: here },
              { file: "chapter", revision: there.revision },
              [...mine.values()],
              there.rev,
            )
          : [there];
        for (const { revision } of kept) mine.set(revision.id, revision);
      }
      for (const [id, revision] of mine) {
        const there = server.versions.get(id);
        const print = versionFingerprint(revision);
        if (!there || versionFingerprint(there.revision) !== print)
          server.versions.set(id, { revision, rev: (there?.rev ?? 0) + 1 });
        d.versions.set(id, print);
      }
      if (mine.size) d.doc = { ...d.doc, revisions: [...mine.values()] };
    };
    /** Every text in the comments, by the id of its comment and reply. */
    const allNotes = (comments) =>
      new Map(
        comments.flatMap((c) => [
          [c.id, c],
          ...c.replies.map((r) => [`${c.id} ${r.id}`, r]),
        ]),
      );
    /** What of `there` the writer decided on this device. */
    const beforeMeeting = (d, there) => {
      const here = allNotes(d.doc.comments);
      const had = allNotes(d.common.comments);
      for (const [place, t] of allNotes(there)) {
        const h = here.get(place);
        const print = fingerprint(t.text);
        // The same words in the same place: one is enough.
        if (h && h.text === t.text && h.by !== t.by) {
          sameAs.set(h.by, t.by);
          // Another device has replaced them already.
          if (!notes.has(t.by)) gone(h.by);
        }
        // The writer deleted or replaced these words here, in this place.
        if (
          h?.text !== t.text &&
          had.get(place)?.text === print &&
          notes.get(t.by)?.id === t.id
        )
          gone(t.by);
      }
      for (const [place, h] of here)
        if (
          !allNotes(there).has(place) &&
          had.get(place)?.text === fingerprint(h.text) &&
          notes.get(h.by)?.id === h.id
        )
          gone(h.by);
    };
    const sync = (d) => {
      syncVersions(d);
      const input = {
        common: d.common,
        there: server.unit,
        rev: server.rev,
        device: d.name,
        now: at(n),
        nameOf,
      };
      beforeMeeting(d, server.unit.comments);
      const from = [...d.doc.comments, ...server.unit.comments];
      const met = meet({ ...input, doc: d.doc });
      // Stopped before noting it, and done again.
      const again = meet({ ...input, doc: met.doc, now: at(n + 5) });
      assert.equal(again.doc, met.doc, `run ${run}: again`);
      assert.equal(again.send, met.send);
      // The earlier words of a comment are a new reply: it takes their mark.
      for (const c of met.doc.comments)
        for (const r of c.replies)
          r.by ??= from.find((x) => x.id === c.id && x.text === r.text)?.by;
      d.doc = met.doc;
      if (met.send) {
        server.unit = met.unit;
        server.rev++;
      }
      d.common = commonFile(server.unit, server.rev);
    };
    for (let step = 1; step < 50; step++) {
      const d = pick(devices);
      const r = random();
      const updated = at(step + d.skew);
      const text = `${d.name} ${step}`;
      const change = (update) => {
        const chosen = pick(d.doc.comments);
        d.doc = {
          ...d.doc,
          comments: d.doc.comments.flatMap((c) => {
            if (c !== chosen) return [c];
            const next = update(c);
            return next ? [{ ...c, ...next, updated }] : [];
          }),
        };
      };
      const changeVersion = (update) => {
        const chosen = pick(d.doc.revisions?.filter((v) => v.name) ?? []);
        if (chosen)
          d.doc = {
            ...d.doc,
            revisions: d.doc.revisions.map((v) =>
              v === chosen ? { ...v, name: update(v) } : v,
            ),
          };
      };
      /** New words for `x`; back to what is in common is no change. */
      const reword = (x, common) => {
        const words = word();
        if (words === x.text) return x;
        gone(x.by);
        const next = { ...x, ...wrote(x.id, words) };
        if (common?.text === fingerprint(words)) notes.delete(next.by);
        return next;
      };
      const commonOf = (c) => d.common.comments.find((x) => x.id === c.id);
      if (r < 0.15) {
        // The writer replaces a text; the app would keep it as a version.
        texts.delete(d.doc.markdown);
        texts.add(text);
        d.doc = { ...d.doc, markdown: text, updated };
      } else if (r < 0.18) {
        const id = `c${step}`;
        d.doc = {
          ...d.doc,
          comments: [
            ...d.doc.comments,
            comment(id, "", { ...wrote(id, word()), updated }),
          ],
        };
      } else if (r < 0.23) {
        const id = `r${step}`;
        change((c) => ({
          replies: [
            ...c.replies,
            { ...reply(id, "", step), ...wrote(id, word()) },
          ],
        }));
      } else if (r < 0.31) {
        change((c) => reword(c, commonOf(c)));
      } else if (r < 0.48) {
        change((c) => {
          const chosen = pick(c.replies);
          const common = commonOf(c)?.replies.find((x) => x.id === chosen?.id);
          return {
            replies: c.replies.map((x) =>
              x === chosen ? reword(x, common) : x,
            ),
          };
        });
      } else if (r < 0.54) {
        change((c) => {
          const chosen = pick(c.replies);
          if (chosen) gone(chosen.by);
          return { replies: c.replies.filter((x) => x !== chosen) };
        });
      } else if (r < 0.55) {
        change((c) => {
          for (const x of [c, ...c.replies]) gone(x.by);
          return null;
        });
      } else if (r < 0.58) change((c) => ({ resolved: !c.resolved }));
      else if (r < 0.62)
        // "Save version…" of the text on the page.
        d.doc = {
          ...d.doc,
          revisions: [
            ...(d.doc.revisions ?? []),
            {
              id: `v${step}`,
              markdown: d.doc.markdown,
              at: updated,
              name: text,
            },
          ],
        };
      else if (r < 0.67) changeVersion(() => pick(["One", "Two", text]));
      else if (r < 0.7)
        // Clearing a name lets a text go that has given way, not one that is
        // the file's text still, or written and not sent.
        changeVersion((v) => {
          if (!current(v.markdown)) texts.delete(v.markdown);
          return undefined;
        });
      else sync(d);
    }
    for (let i = 0; i < 4; i++) devices.forEach(sync);
    const versions = (d) =>
      d.doc.revisions?.map(versionFingerprint).sort() ?? [];
    const [first, ...others] = devices;
    for (const d of others) {
      assert.ok(
        sameFile(
          fileUnit(first.doc, first.common, ""),
          fileUnit(d.doc, d.common, ""),
        ),
        `run ${run}: the same file`,
      );
      assert.deepEqual(versions(d), versions(first), `run ${run}: versions`);
    }
    const have = new Set([
      first.doc.markdown,
      ...(first.doc.revisions ?? [])
        .filter((v) => v.name)
        .map((v) => v.markdown),
    ]);
    for (const text of texts) assert.ok(have.has(text), `run ${run}: ${text}`);
    // Of the same words, each device may hold the ones it wrote.
    const marks = new Set(
      devices.flatMap((d) =>
        [...allNotes(d.doc.comments).values()].map((x) => x.by),
      ),
    );
    const stays = (by, seen = []) =>
      marks.has(by) ||
      (sameAs.has(by) &&
        !seen.includes(by) &&
        stays(sameAs.get(by), [...seen, by]));
    for (const [by, { text }] of notes)
      assert.ok(stays(by), `run ${run}: ${by} ${text}`);
  }
});
