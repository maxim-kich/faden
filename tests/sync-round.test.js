// A whole round of sync (src/sync/round.ts, progress.ts), as a writer meets it:
// what goes where, what comes back, and what a stop in the middle leaves.
import test from "node:test";
import assert from "node:assert/strict";
import { loadChanged, loadTs } from "./load-ts.js";
import { RULES, simulation } from "./sync-sim.js";
globalThis.window ??= {};
const plain = {
  ...(await loadTs("sync/round.ts")),
  ...(await loadTs("sync/progress.ts")),
  ...(await loadTs("sync/files.ts")),
  ...(await loadTs("welcome.ts")),
};

const DAY = 24 * 60;
const at = (minute) =>
  new Date(Date.parse("2026-12-28T14:00:00Z") + minute * 60_000).toISOString();
const file = (id, markdown, extra = {}) => ({
  id,
  title: `Title of ${id}`,
  folder: "",
  markdown,
  updated: at(0),
  comments: [],
  proposals: [],
  translations: {},
  chat: [],
  ...extra,
});
const named = (id, markdown, name = "Draft", minute = 0) => ({
  id,
  markdown,
  at: at(minute),
  captured: at(minute),
  name,
});

function makeServer(rules) {
  const rows = new Map();
  let seq = 0;
  const put = (key, unit, rev) => rows.set(key, { unit, rev, seq: ++seq });
  return {
    rows,
    took: [],
    read: (keys) => keys.map((key) => ({ ...rows.get(key), seq: undefined })),
    after: (from) =>
      [...rows.values()]
        .filter((r) => r.seq > from)
        .sort((a, b) => a.seq - b.seq),
    take({ unit, base }) {
      const key = rules.unitKey(unit);
      if (rows.has(key) && rows.get(key).rev !== base) return false;
      put(key, unit, base + 1);
      this.took.push(
        unit.kind === "file" ? `file ${unit.file.title}` : unit.kind,
      );
      return true;
    },
    /** The texts of a deleted file's versions go after 30 days. */
    clean(id) {
      for (const [key, { unit, rev }] of [...rows])
        if (unit.kind === "version" && unit.file === id) {
          const version = unit.revision.id;
          put(key, { kind: "emptied", file: id, version }, rev);
        }
    },
  };
}

/** A device with its three stores. `stop` names a step to stop at: what comes
 *  after it doesn't happen. */
function makeDevice(name, server, docs, rules = plain) {
  let sends = 0;
  const w = { docs, folders: [], activeId: docs[0]?.id };
  const d = {
    w,
    s: rules.noProgress(),
    t: [],
    minute: 1,
    /** How many changes it reads at once. */
    page: Infinity,
    get docs() {
      return Object.fromEntries(d.w.docs.map((x) => [x.id, x]));
    },
    named: (id) =>
      (d.docs[id].revisions ?? []).filter((v) => v.name).map((v) => v.name),
    change(id, extra) {
      const docs = d.w.docs.map((x) => (x.id === id ? { ...x, ...extra } : x));
      d.w = { ...d.w, docs };
    },
    write: (id, markdown, minute = 1) =>
      d.change(id, { markdown, updated: at(minute) }),
    clearName(id, version) {
      d.s = rules.noteCleared(d.s, id, version);
      const revisions = d.docs[id].revisions.map((v) =>
        v.id === version ? { ...v, name: undefined } : v,
      );
      d.change(id, { revisions });
    },
    delete(id) {
      d.t.push({ id: `trash ${d.t.length}`, deletedAt: 0, doc: d.docs[id] });
      d.s = rules.noteDeletion(d.s, id);
      d.lose(id);
    },
    /** Without the writer having done anything. */
    lose(id) {
      d.w = { ...d.w, docs: d.w.docs.filter((x) => x.id !== id) };
    },
    bringBack(id) {
      const entry = d.t.findLast((x) => x.doc.id === id);
      d.w = { ...d.w, docs: [...d.w.docs, entry.doc] };
      d.t = d.t.filter((x) => x !== entry);
    },
    sync(stop) {
      if (d.round(stop) === "stopped") return;
      assert.deepEqual(d.s.expecting, undefined);
    },
    round(stop) {
      d.s = rules.settle(d.s, d.w.docs);
      const batch = (incoming) => {
        const plan = rules.planBatch({
          workspace: d.w,
          progress: d.s,
          incoming,
          trashed: (id) => d.t.findLast((x) => x.doc.id === id)?.doc,
          device: name,
          now: at(d.minute),
          nameOf: (kept) =>
            kept.why === "original text" ? "Original" : `From ${kept.device}`,
          blank: () => file("blank", "", { title: "Untitled" }),
        });
        for (const entry of plan.trash)
          if (!d.t.some((x) => x.id === entry.id)) d.t.push(entry);
        d.s = plan.progress;
        if (stop === "before the writing is saved") return "stopped";
        d.w = plan.workspace;
        if (stop === "after the writing is saved") return "stopped";
        // The writer does something right then.
        d.onSaved?.();
        d.onSaved = undefined;
        d.s = rules.finish(d.s, d.w.docs);
      };
      for (let i = 0; i < 9; i++) {
        const asked = rules.missing(d.w.docs, d.s);
        if (asked.length && batch(server.read(asked))) return "stopped";
        const news = server.after(d.s.cursor).slice(0, d.page);
        if (news.length && batch(news)) return "stopped";
        const plan = rules.planSends(
          d.w.docs,
          d.s,
          name,
          () => `${name} ${++sends}`,
        );
        d.s = plan.progress;
        for (const out of plan.sends)
          if (server.take(out) && stop !== "before the answers")
            d.s = rules.accepted(d.s, out);
        if (stop === "before the answers") return "stopped";
        if (
          !plan.sends.length &&
          !server.after(d.s.cursor).length &&
          !rules.missing(d.w.docs, d.s).length
        )
          return;
      }
      assert.fail("a round without an end");
    },
  };
  return d;
}
/** A Mac and an iPhone that both have `docs`, and the server. */
function both(docs, rules = plain) {
  const server = makeServer(rules);
  const mac = makeDevice("Mac", server, docs, rules);
  const iPhone = makeDevice("iPhone", server, [], rules);
  mac.sync();
  iPhone.sync();
  return { server, mac, iPhone };
}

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
  assert.deepEqual(server.took, ["version", "file Title of a"]);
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
  assert.deepEqual(server.took, ["file Ideas"]);
  mac.write("w", `${welcome.markdown}\nMine.`);
  mac.write("u", "Mine too.");
  mac.sync();
  assert.deepEqual(server.took.slice(1).sort(), [
    "file Untitled 2",
    `file ${plain.WELCOME_TITLE}`,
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
  assert.deepEqual(mac.named("a"), ["From Mac"]);
});

test("a clash saved just before a stop makes one copy, also if one of two names was cleared since", () => {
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
  assert.deepEqual(mac.named("a"), ["From Mac"]);
  // Cleared, and thinned out: the copy in the other file still proves it.
  mac.clearName("a", mac.docs.a.revisions.find((v) => v.name).id);
  mac.change("a", { revisions: [] });
  mac.sync();
  assert.deepEqual(mac.named("a"), []);
  assert.deepEqual(mac.named("b"), ["From Mac"]);
  iPhone.sync();
  assert.equal(iPhone.docs.a.markdown, "One, 2.");
  assert.deepEqual(iPhone.named("b"), ["From Mac"]);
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
  assert.deepEqual(mac.named("a"), ["From Mac"]);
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
    from: "!(p.clearing.has(key) && noted?.print === print)",
    to: "true",
  };
  const without = {
    ...plain,
    ...(await loadChanged("sync/round.ts", [change, again])),
  };
  assert.deepEqual(clearAndSync(without).mac.named("a"), ["Draft"]);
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

test("a deletion that was only noted never happened", () => {
  const { mac, iPhone } = both([
    file("a", "One.", { revisions: [named("v1", "Old.")] }),
    file("b", "Other."),
  ]);
  // The app was closed before the file, or the name, was gone.
  mac.s = plain.noteDeletion(mac.s, "a");
  mac.s = plain.noteCleared(mac.s, "a", "v1");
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
  assert.deepEqual(mac.named("a"), ["From Mac"]);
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
