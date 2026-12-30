// Folders, places and names of files in a round of sync (src/sync/folders.ts,
// names.ts), as a writer meets them.
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
import { at, both, file, makeDevice, named } from "./sync-devices.js";
const { recordRevision, restoreVersion } = await loadTs("history.ts");

const inFolder = (id, folder, extra) =>
  file(id, `Text of ${id}.`, { title: id, folder, ...extra });
/** All of them until nothing is new for any. */
const all = (...devices) => {
  for (const d of [...devices, ...devices, ...devices]) d.sync();
};
const same = (devices, tree) => {
  for (const d of devices) assert.deepEqual(d.tree(), tree);
};
const scrolls = (d) => d.w.scrollFolders ?? [];

test("folders, their order and Scrolls are the same on a new device", () => {
  const { server, mac, iPhone } = both([
    inFolder("Plan", ""),
    inFolder("One", "Novel"),
    inFolder("Two", "Novel"),
    inFolder("Cut", "Novel/Old"),
  ]);
  mac.addFolder("Ideas");
  mac.w = mac.rules.setScrollFolder(mac.w, "Novel", true);
  mac.reorder("Novel", "Two", 0);
  mac.reorder("", "/Ideas", 0);
  all(mac, iPhone);
  same(
    [mac, iPhone, newDevice(server)],
    [
      "Ideas/",
      "Novel/",
      "Novel/Two",
      "Novel/Old/",
      "Novel/Old/Cut",
      "Novel/One",
      "Plan",
    ],
  );
  assert.deepEqual(scrolls(iPhone), ["Novel"]);
});
const newDevice = (server) => {
  const d = makeDevice("iPad", server, []);
  d.sync();
  return d;
};

test("a renamed folder takes along what another device put into it meanwhile", () => {
  const { mac, iPhone } = both([
    inFolder("One", "Novel"),
    inFolder("Cut", "Novel/Old"),
  ]);
  mac.moveFolder("Novel", "Book");
  iPhone.make(inFolder("Two", "Novel"));
  iPhone.make(inFolder("Scrap", "Novel/Old"));
  all(iPhone, mac);
  same(
    [mac, iPhone],
    [
      "Book/",
      "Book/Old/",
      "Book/Old/Cut",
      "Book/Old/Scrap",
      "Book/One",
      "Book/Two",
    ],
  );
});

test("a folder moved here and renamed there is both", () => {
  const { mac, iPhone } = both([
    inFolder("One", "Novel"),
    inFolder("Plan", "Work"),
  ]);
  mac.moveFolder("Novel", "Work/Novel");
  iPhone.moveFolder("Novel", "Book");
  all(iPhone, mac);
  same([mac, iPhone], ["Work/", "Work/Plan", "Work/Book/", "Work/Book/One"]);
});

test("a folder both rename has the name that reached the server first", () => {
  const { mac, iPhone } = both([inFolder("One", "Novel")]);
  mac.moveFolder("Novel", "Book");
  iPhone.moveFolder("Novel", "Story");
  all(iPhone, mac);
  same([mac, iPhone], ["Story/", "Story/One"]);
});

test("a folder that can't be told for sure is a new one, and moves nothing else", () => {
  const { mac, iPhone } = both([
    inFolder("One", "Novel"),
    inFolder("Two", "Novel"),
  ]);
  // Both files moved out by hand, each to a place of its own.
  mac.addFolder("Book");
  mac.addFolder("Attic");
  mac.rename("One", "One", "Book");
  mac.rename("Two", "Two", "Attic");
  mac.deleteFolder("Novel");
  iPhone.make(inFolder("Three", "Novel"));
  all(iPhone, mac);
  same(
    [mac, iPhone],
    ["Book/", "Book/One", "Attic/", "Attic/Two", "Novel/", "Novel/Three"],
  );
});

test("a folder deleted here stays if a file was put into it there", () => {
  const { mac, iPhone } = both([inFolder("One", ""), inFolder("Two", "Novel")]);
  for (const d of [mac, iPhone]) d.rename("Two", "Two", "");
  all(mac, iPhone);
  mac.deleteFolder("Novel");
  iPhone.rename("One", "One", "Novel");
  all(mac, iPhone);
  same([mac, iPhone], ["Two", "Novel/", "Novel/One"]);
  // An empty one goes.
  mac.rename("One", "One", "");
  mac.deleteFolder("Novel");
  all(mac, iPhone);
  same([mac, iPhone], ["Two", "One"]);
});

test("a folder deleted with its files is gone, unless one of them was changed", () => {
  const { mac, iPhone } = both([
    inFolder("One", "Novel"),
    inFolder("Two", "Novel"),
    inFolder("Plan", ""),
  ]);
  mac.delete("One");
  mac.delete("Two");
  mac.deleteFolder("Novel");
  iPhone.write("Two", "Changed.", 2);
  all(iPhone, mac);
  same([mac, iPhone], ["Novel/", "Novel/Two", "Plan"]);
  mac.delete("Two");
  mac.deleteFolder("Novel");
  all(mac, iPhone);
  same([mac, iPhone], ["Plan"]);
});

test("a folder that only gets a capital is the same one, also an empty one", () => {
  const { mac, iPhone } = both([inFolder("One", "")]);
  mac.addFolder("notes");
  all(mac, iPhone);
  mac.moveFolder("notes", "Notes");
  iPhone.w = iPhone.rules.setScrollFolder(iPhone.w, "notes", true);
  all(iPhone, mac);
  same([mac, iPhone], ["One", "Notes/"]);
  assert.deepEqual(scrolls(mac), ["Notes"]);
});

test("the order of one device stands, with what the other adds in its place", () => {
  const { mac, iPhone } = both(
    ["One", "Two", "Three"].map((id) => inFolder(id, "")),
  );
  for (const [i, id] of ["One", "Two", "Three"].entries())
    mac.reorder("", id, i);
  all(mac, iPhone);
  mac.reorder("", "Three", 0);
  iPhone.make(inFolder("Four", ""));
  all(iPhone, mac);
  same([mac, iPhone], ["Three", "Four", "One", "Two"]);
  // Both changed it: the first to reach the server stands.
  mac.reorder("", "One", 0);
  iPhone.reorder("", "Two", 0);
  all(iPhone, mac);
  same([mac, iPhone], ["Two", "Three", "Four", "One"]);
});

test("two folders put into each other: the second move doesn't count", () => {
  const { mac, iPhone } = both([inFolder("One", "A"), inFolder("Two", "B")]);
  mac.moveFolder("A", "B/A");
  iPhone.moveFolder("B", "A/B");
  all(mac, iPhone);
  same([mac, iPhone], ["B/", "B/Two", "B/A/", "B/A/One"]);
});

test("a folder both make under one name is one, a Scroll as on the server", () => {
  const { mac, iPhone } = both([inFolder("Plan", "")]);
  for (const d of [mac, iPhone]) {
    d.make(inFolder(`By ${d.name}`, "Notes"));
    d.w = d.rules.setScrollFolder(d.w, "Notes", d === mac);
  }
  all(mac, iPhone);
  same([mac, iPhone], ["Plan", "Notes/", "Notes/By iPhone", "Notes/By Mac"]);
  assert.deepEqual([scrolls(mac), scrolls(iPhone)], [["Notes"], ["Notes"]]);
});

test("a folder renamed to the name of another one becomes one with it", () => {
  const { mac, iPhone } = both([
    inFolder("One", "Draft"),
    inFolder("Two", "Old"),
  ]);
  mac.moveFolder("Draft", "Notes");
  iPhone.moveFolder("Old", "notes");
  all(mac, iPhone);
  assert.deepEqual(mac.tree().sort(), ["Notes/", "Notes/One", "Notes/Two"]);
  assert.deepEqual(iPhone.tree(), mac.tree());
});

test("a file from another device is at the top level until its place is told", () => {
  const { mac, iPhone } = both([inFolder("One", "Novel")]);
  mac.make(inFolder("Two", "Novel"));
  mac.sync("before the list");
  iPhone.sync();
  assert.equal(iPhone.docs.Two.folder, "");
  // That isn't its place, and the iPhone doesn't say so.
  iPhone.addFolder("Ideas");
  all(iPhone, mac);
  same([mac, iPhone], ["Novel/", "Novel/One", "Novel/Two", "Ideas/"]);
});

test("a file put somewhere before its place is told stays where the writer put it", () => {
  const { mac, iPhone } = both([inFolder("One", "Novel")]);
  mac.make(inFolder("Two", "Novel"));
  mac.sync("before the list");
  iPhone.sync();
  iPhone.addFolder("Ideas");
  iPhone.rename("Two", "Two", "Ideas");
  all(iPhone, mac);
  assert.equal(mac.docs.Two.folder, "Ideas");
  assert.equal(iPhone.docs.Two.folder, "Ideas");
});

test("two files of one name: one is renamed, and its links still mean it", () => {
  const { mac, iPhone } = both([
    inFolder("Mac plan", ""),
    inFolder("Phone plan", ""),
  ]);
  mac.make(file("a", "The Mac's.", { title: "Chapter" }));
  mac.write("Mac plan", "See [it](Chapter.md).");
  iPhone.make(file("b", "The iPhone's.", { title: "Chapter" }));
  iPhone.write("Phone plan", "See [it](Chapter.md).");
  all(mac, iPhone);
  for (const { docs } of [mac, iPhone]) {
    assert.equal(docs.a.title, "Chapter");
    assert.equal(docs.b.title, "Chapter 2");
    assert.equal(docs["Mac plan"].markdown, "See [it](Chapter.md).");
    assert.match(docs["Phone plan"].markdown, /Chapter(%20| )2\.md/);
  }
});

test("what was written stays on the page, though links in it followed a renamed file later", () => {
  // The iPhone's Chapter is renamed: by the rules, as the Mac has one too, or
  // by the writer.
  for (const isByRules of [true, false]) {
    const { mac, iPhone } = both([inFolder("Plan", "")]);
    iPhone.make(file("b", "The iPhone's.", { title: "Chapter" }));
    iPhone.write("Plan", "See [it](Chapter.md).", 2);
    iPhone.sync();
    if (isByRules) mac.make(file("a", "The Mac's.", { title: "Chapter" }));
    mac.sync();
    const { markdown } = mac.docs.Plan;
    mac.write("Plan", `${markdown} An hour of writing.`, 60);
    mac.sync();
    if (!isByRules) iPhone.rename("b", "Second chapter");
    iPhone.minute = 90;
    all(iPhone, mac);
    for (const { docs } of [mac, iPhone]) {
      assert.match(docs.b.title, isByRules ? /^Chapter 2$/ : /^Second/);
      assert.match(docs.Plan.markdown, /An hour of writing\.$/);
    }
  }
});

test("links that followed a renamed file give way, also long after that", () => {
  const { mac, iPhone } = both([
    file("Plan", "See [it](Chapter.md)."),
    file("b", "Words.", { title: "Chapter" }),
  ]);
  mac.write("Plan", "An hour of writing.", 60);
  iPhone.rename("b", "Second chapter");
  // The version from before was thinned out.
  iPhone.change("Plan", { revisions: [] });
  all(mac, iPhone);
  for (const { docs } of [mac, iPhone])
    assert.equal(docs.Plan.markdown, "An hour of writing.");
});

test("a restored version is as new as its restoring, and so are words typed again", () => {
  const GOOD = "Good words.";
  const BAD = "Bad rewrite, see [it](Chapter.md).";
  const time = (minute) => Date.parse(at(minute));
  for (const isRestored of [true, false])
    for (const what of ["renamed", "written", "never sent"]) {
      const { mac, iPhone } = both([
        file("Plan", what === "never sent" ? "A plan." : GOOD),
        file("b", "Words.", { title: "Chapter" }),
      ]);
      const { Plan } = mac.docs;
      if (what === "never sent") mac.write("Plan", GOOD, 10);
      mac.change("Plan", {
        markdown: BAD,
        updated: at(30),
        revisions: recordRevision(
          Plan.revisions,
          { markdown: GOOD, at: mac.docs.Plan.updated },
          time(30),
        ),
      });
      if (what !== "never sent") for (const d of [mac, iPhone]) d.sync();
      if (what === "renamed") iPhone.rename("b", "Second chapter");
      else iPhone.write("Plan", "Phone words.", 40);
      if (isRestored)
        mac.change("Plan", restoreVersion(mac.docs.Plan, GOOD, "it", time(60)));
      else mac.write("Plan", GOOD, 60);
      all(iPhone, mac);
      for (const { docs } of [mac, iPhone])
        assert.equal(docs.Plan.markdown, GOOD, `${what} ${isRestored}`);
    }
});

test("a link changed by hand may give way like one that followed, and is kept", () => {
  const start = () => {
    const { mac, iPhone } = both([
      file("Plan", "See [it](A.md)."),
      file("b", "Other."),
    ]);
    iPhone.write("Plan", "See [it](B.md).", 3);
    return { mac, iPhone };
  };
  for (const isFirst of [true, false]) {
    const { mac, iPhone } = start();
    mac.write("Plan", "See [it](A.md). Extra.", 2);
    all(...(isFirst ? [mac, iPhone] : [iPhone, mac]));
    for (const { docs } of [mac, iPhone]) {
      assert.equal(docs.Plan.markdown, "See [it](A.md). Extra.");
      const kept = docs.Plan.revisions.filter((v) => v.name || !isFirst);
      assert.ok(kept.some((v) => v.markdown === "See [it](B.md)."));
    }
    // Deleted elsewhere, it is in Trash.
    const gone = start();
    gone.mac.delete("Plan");
    all(...(isFirst ? [gone.mac, gone.iPhone] : [gone.iPhone, gone.mac]));
    assert.equal(gone.iPhone.docs.Plan, undefined);
    assert.equal(gone.iPhone.t.at(-1).doc.markdown, "See [it](B.md).");
  }
});

test("a file with a new named version comes back, though only links changed in it", () => {
  for (const page of [1, Infinity]) {
    const { mac, iPhone } = both([
      file("Plan", "See [it](Chapter.md)."),
      file("b", "Words.", { title: "Chapter" }),
    ]);
    mac.page = page;
    mac.delete("Plan");
    iPhone.change("Plan", { revisions: [named("v1", "See it.")] });
    iPhone.rename("b", "Second chapter");
    all(iPhone, mac);
    for (const d of [mac, iPhone]) assert.deepEqual(d.named("Plan"), ["Draft"]);
  }
});

test("a deleted file stays deleted, though links in it followed a renamed file elsewhere", () => {
  for (const isFirst of [true, false]) {
    const { mac, iPhone } = both([
      file("Plan", "See [it](Chapter.md)."),
      file("b", "Words.", { title: "Chapter" }),
    ]);
    mac.delete("Plan");
    iPhone.rename("b", "Second chapter");
    assert.match(iPhone.docs.Plan.markdown, /Second/);
    all(...(isFirst ? [mac, iPhone] : [iPhone, mac]));
    for (const { docs, t } of [mac, iPhone]) {
      assert.equal(docs.Plan, undefined);
      assert.equal(t.at(-1)?.doc.id, "Plan");
    }
    // A word written there, and it comes back.
    const again = both([
      file("Plan", "See [it](Chapter.md)."),
      file("b", "Words.", { title: "Chapter" }),
    ]);
    again.mac.delete("Plan");
    again.iPhone.rename("b", "Second chapter");
    const { markdown } = again.iPhone.docs.Plan;
    again.iPhone.write("Plan", `${markdown} More.`, 3);
    all(...(isFirst ? [again.mac, again.iPhone] : [again.iPhone, again.mac]));
    assert.match(again.mac.docs.Plan.markdown, /More\.$/);
  }
});

test("a file of the same name in another folder keeps its name", () => {
  const { mac, iPhone } = both([inFolder("One", "Novel")]);
  mac.make(file("a", "A.", { title: "Chapter", folder: "Novel" }));
  iPhone.make(file("b", "B.", { title: "Chapter" }));
  all(mac, iPhone);
  same([mac, iPhone], ["Novel/", "Novel/One", "Novel/Chapter", "Chapter"]);
});

test("an empty Untitled gives way to one with words", () => {
  const { mac, iPhone } = both([file("z", "Other.")]);
  iPhone.make(file("a", "", { title: "Untitled" }));
  mac.make(file("b", "Words.", { title: "Untitled" }));
  all(mac, iPhone);
  assert.equal(iPhone.docs.b.title, "Untitled");
  assert.equal(iPhone.docs.a.title, "Untitled 2");
  assert.equal(mac.docs.b.title, "Untitled");
});

test("a stop while two files of one name meet renames one of them, once", () => {
  for (const stop of [
    "before the writing is saved",
    "after the writing is saved",
    "before the answers",
  ]) {
    const { mac, iPhone } = both([inFolder("Plan", "")]);
    mac.make(file("a", "The Mac's.", { title: "Chapter" }));
    iPhone.make(file("b", "The iPhone's.", { title: "Chapter" }));
    iPhone.write("Plan", "See [it](Chapter.md).");
    mac.sync();
    iPhone.sync(stop);
    all(iPhone, mac);
    assert.deepEqual(
      [mac.docs.a.title, mac.docs.b.title],
      ["Chapter", "Chapter 2"],
      stop,
    );
    assert.match(mac.docs.Plan.markdown, /Chapter(%20| )2\.md/);
    same([iPhone], mac.tree());
    assert.equal(iPhone.docs.Plan.markdown, mac.docs.Plan.markdown);
  }
});

test("a stop while a renamed folder comes in: it is still that folder", () => {
  for (const stop of [
    "before the writing is saved",
    "after the writing is saved",
  ]) {
    const { mac, iPhone } = both([inFolder("One", "Novel")]);
    mac.moveFolder("Novel", "Book");
    mac.sync();
    iPhone.sync(stop);
    iPhone.write("One", "Changed.", 2);
    all(iPhone, mac);
    same([mac, iPhone], ["Book/", "Book/One"]);
    assert.equal(mac.docs.One.markdown, "Changed.");
  }
});

test("a new folder name whose answer got lost doesn't undo what was done to it since", () => {
  const { mac, iPhone } = both([inFolder("One", "Novel")]);
  mac.moveFolder("Novel", "Book");
  mac.sync("before the answers");
  iPhone.sync();
  iPhone.moveFolder("Book", "Novel");
  all(iPhone, mac);
  same([mac, iPhone], ["Novel/", "Novel/One"]);
});

test("a file only this device still has is the one to give way, if it is the later one", () => {
  const { mac, iPhone } = both([
    file("b", "Old.", { title: "Chapter" }),
    file("c", "Other."),
  ]);
  mac.delete("b");
  mac.make(file("a", "New.", { title: "Chapter" }));
  iPhone.write("b", "Changed.", 2);
  all(mac, iPhone);
  for (const { docs } of [mac, iPhone])
    assert.deepEqual([docs.a.title, docs.b.title], ["Chapter", "Chapter 2"]);
});

test("a round without news leaves the writing as it is", () => {
  const { mac, server } = both([inFolder("One", "Novel")]);
  const { w } = mac;
  const { length } = server.took;
  mac.sync();
  assert.equal(mac.w, w);
  assert.equal(server.took.length, length);
  assert.equal(mac.docs.One.updated, at(0));
});
