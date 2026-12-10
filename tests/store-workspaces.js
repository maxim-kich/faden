// Workspaces for the records tests: the broadest the app accepts at its
// edges (`hostile`), and the forms to compare them in.
import { loadTs } from "./load-ts.js";

globalThis.window ??= {};
const { prepare } = await loadTs("store/prepare.ts");
const { validateWorkspace, initialWorkspace, makeDoc } =
  await loadTs("workspace.ts");
const { treeChildren, allFolders, hasManualOrder } =
  await loadTs("treeOrder.ts");
const { groupVersions } = await loadTs("history.ts");

/** One text for a value, whatever order its keys were set in. */
export const asValue = (value) =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
/**
 * A workspace as records keep it, all that differs being what the app
 * never shows: a field set to undefined, this session's running count,
 * goals, days or versions with nothing in them, the folder list once each
 * without "", and the folder ids a backup carries.
 */
export function normalV1(input) {
  const w = JSON.parse(JSON.stringify(input));
  delete w.folderIds;
  if (w.goals) {
    delete w.goals.session;
    if (w.goals.days && !Object.keys(w.goals.days).length) delete w.goals.days;
    if (!Object.keys(w.goals).length) delete w.goals;
  }
  w.folders = [...new Set(w.folders.filter(Boolean))];
  for (const d of w.docs)
    if (d.revisions && !d.revisions.length) delete d.revisions;
  return w;
}
export function random(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (n) => Math.floor(next() * n),
    pick: (list) => list[Math.floor(next() * list.length)],
    chance: (p) => next() < p,
  };
}

export const scopeOf = (w) => ({
  workspace: w.id,
  person: "me",
  device: "here",
});
export const at = (day) => new Date(Date.UTC(2026, 10, day)).toISOString();

// Names that sort the same but are different, and names the app's own
// dialogs refuse but an import or an older version let in.
export const NAMES = [
  "Notes",
  "notes",
  "été",
  "été",
  "  ",
  "a/b",
  "__proto__",
  "Plan",
  "Draft",
];
export const IDS = [
  "__proto__",
  "a|b",
  "x.y",
  "\ud800lone",
  "émoji 🙂",
  "constructor",
];

/** A workspace with what the app accepts at its edges. */
export function hostile(seed) {
  const r = random(seed);
  const w = initialWorkspace(false);
  w.id = r.pick(["p-1", "__proto__", "proj.ect"]);
  const folderNames = [
    "Book",
    "book",
    "Book/Part one",
    "Notes",
    "été",
    "été",
    "__proto__",
    "  ",
  ];
  w.folders = [...Array(r.int(6))].map(() => r.pick([...folderNames, ""]));
  const taken = new Set();
  for (let i = 0; i < 2 + r.int(8); i++) {
    const folder = r.pick(["", ...folderNames]);
    const title = r.pick(NAMES);
    const d = makeDoc(title, folder, `# ${title}\n\nText ${i}.`);
    if (r.chance(0.3)) d.id = r.pick(IDS) + i;
    if (taken.has(d.id)) continue;
    taken.add(d.id);
    if (r.chance(0.6))
      d.revisions = [
        { id: "z", markdown: "same time z", at: at(2), name: "Z" },
        { id: "a", markdown: "same time a", at: at(2), name: "A" },
        { id: "m", markdown: "earlier", at: at(1), extraVersionField: 1 },
        ...(r.chance(0.5) ? [{ markdown: "no id", at: at(3) }] : []),
      ];
    if (r.chance(0.3)) d.fileHandle = "handle-" + i;
    if (r.chance(0.3)) d.fileHash = "hash-" + i;
    if (r.chance(0.4))
      d.content = { type: "doc", content: [{ type: "paragraph" }] };
    if (r.chance(0.4)) d.allowRemoteImages = r.chance(0.5);
    if (r.chance(0.3)) d.sourceView = r.chance(0.5);
    if (r.chance(0.5))
      d.comments = [
        {
          id: "c" + i,
          quote: "Text",
          text: "A note",
          author: "You",
          resolved: false,
          replies: [{ id: "r", author: "AI", text: "Reply", created: at(1) }],
          created: at(1),
          updated: at(1),
          anchor: { text: "Text", prefix: "", suffix: "", offset: 0 },
          extraCommentField: true,
        },
      ];
    if (r.chance(0.3))
      d.proposals = [
        {
          id: "p",
          blockId: "b",
          before: "x",
          after: "y",
          reason: "r",
          status: "pending",
          batch: "1",
        },
      ];
    if (r.chance(0.3))
      d.translations = { fr: { b: { text: "t", source: "s" } } };
    if (r.chance(0.3)) d.chat = [{ role: "user", content: "hi" }];
    if (r.chance(0.3)) d.extraDocField = { kept: i };
    w.docs.push(d);
  }
  const some = () => r.pick(w.docs).id;
  w.order = {
    "": r.pick([[some(), "/Book", "/Gone", some()], ["deleted-id"], ["/a/b"]]),
    Book: ["/Part one", some(), "/Part two"],
    Missing: [some()],
    __proto__x: [some()],
  };
  if (r.chance(0.5))
    Object.defineProperty(w.order, "__proto__", {
      value: [some()],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  w.sources = r.chance(0.6)
    ? [
        {
          id: "s",
          title: "B",
          url: "https://example.org/b",
          notes: "first",
          content: "",
          links: [],
        },
        {
          id: "s",
          title: "A",
          url: "https://example.org/a",
          notes: "second",
          content: "",
          links: [],
          extraSourceField: 1,
        },
      ]
    : [];
  w.goals = {
    ...(r.chance(0.7) ? { daily: 500 } : {}),
    targets: [
      { scope: "doc", id: some(), words: 100 },
      { scope: "folder", id: "Book", words: 900, deadline: "2026-12-31" },
      { scope: "folder", id: "Nowhere", words: 50 },
    ],
    days: {
      "2026-12-01": { words: 300, goal: 500 },
      "2026-12-02": { words: -4 },
    },
    session: { id: "s", words: 12 },
  };
  w.chat = r.chance(0.5) ? [{ role: "assistant", content: "Hello" }] : [];
  w.chatDrafts = r.chance(0.5) ? { c1: "draft" } : undefined;
  if (!w.chatDrafts) delete w.chatDrafts;
  w.chatAttachments = r.chance(0.5) ? { c1: ["s"] } : undefined;
  if (!w.chatAttachments) delete w.chatAttachments;
  w.settings.keepVersionsDays = r.pick([7, 365]);
  w.settings.extraSetting = "kept";
  w.extraWorkspaceField = [1, 2];
  w.activeId = some();
  return validateWorkspace(prepare(JSON.parse(JSON.stringify(w))));
}

/** What the writer sees of the tree and the history panel. */
export function visible(w) {
  const folders = ["", ...new Set(allFolders(w).filter(Boolean))];
  return {
    tree: folders.map((f) => [
      f,
      treeChildren(w, f).map((c) => c.key),
      hasManualOrder(w, f),
    ]),
    history: w.docs.map((d) => groupVersions(d.revisions ?? [])),
  };
}
