// Several devices of one writer, a server, and a round of sync at any moment:
// the rules in src/sync/ in random order, to see that nothing written is lost
// and all devices end the same. Each device has three stores (the writing,
// sync's notes, Trash), each saved at its own moment. A crash throws away what
// wasn't saved and starts again from all three.
//
// A short run is part of `npm test` (tests/sync-round.test.js). A long one by
// hand, with the number of runs and the first one:
//   node tests/sync-sim.js 30000 0
// Or on GitHub, split over many machines (docs/maintainers/ci.md).
import { pathToFileURL } from "node:url";
import { loadChanged } from "./load-ts.js";
import { travelled } from "./sync-devices.js";

/** Rules to switch off, each by one line of the app's code: the simulation
 *  has to fail without any of them. `seenIn`: a run that does. */
export const RULES = {
  "keeping the text that gives way": {
    seenIn: 5,
    path: "sync/files.ts",
    from: "if (markdown.trim() && !kept.some((v) => v.id === id))",
    to: "if (false)",
  },
  "keeping the earlier words of a comment": {
    seenIn: 28,
    path: "sync/comments.ts",
    from: 'if (side === "both" && other.text.trim())',
    to: "if (false)",
  },
  "a reply changed on one device beats its deletion on another": {
    seenIn: 14781,
    path: "sync/comments.ts",
    from: "if (was !== fingerprint(only.text)) joined.push(only);",
    to: "if (was === undefined) joined.push(only);",
  },
  "a changed file beats its deletion": {
    seenIn: 15,
    path: "sync/round.ts",
    from: "!unwritten(fileUnit(doc, known, device), known) ||",
    to: "",
  },
  "an unsent named version beats the deletion": {
    seenIn: 14,
    path: "sync/round.ts",
    from: "v.name && !cameBefore(v)",
    to: "false",
  },
  "what was never sent isn't in common with a deleted file": {
    seenIn: 1,
    path: "sync/round.ts",
    from: "beforeDeletion(noted, files)",
    to: "here ? commonFile(fileUnit(here, null, ''), Infinity) : null",
  },
  "a text that never saw what was in common doesn't go on from it": {
    seenIn: 47,
    path: "sync/round.ts",
    from: "if (common.rev >= (there?.back ?? 0))",
    to: "return common;\n  if (false)",
  },
  "Trash before a file is taken away": {
    seenIn: 0,
    path: "sync/round.ts",
    from: "    trash.push({",
    to: "    [].push({",
  },
  "fetching what is missing": {
    seenIn: 6,
    path: "sync/round.ts",
    from: "  const keys = [\n    ...[...p.files]",
    to: "  return [];\n  const keys = [\n    ...[...p.files]",
  },
  "dropping a deletion that never happened": {
    seenIn: 160,
    path: "sync/progress.ts",
    from: "[...p.deleting].filter(([id]) => !here.has(id))",
    to: "p.deleting",
  },
  "a file that is there again counts as brought back": {
    seenIn: 1385,
    path: "sync/progress.ts",
    from: "if (!deleting.has(id) && noted && !isDeleted(noted))",
    to: "if (false)",
  },
  "bringing back what was never sent": {
    seenIn: 0,
    path: "sync/round.ts",
    from: "const kept = trashed(id);",
    to: "const kept = null;",
  },
  "asking for a version that came before its file": {
    seenIn: 1657,
    path: "sync/round.ts",
    from: "(!versions.has(key) || !v.print) &&",
    to: "!versions.has(key) &&",
  },
  "sending again what the server threw away": {
    seenIn: 100,
    path: "sync/round.ts",
    from: "if (!noted || rev >= noted.rev)",
    to: "if (false)",
  },
  "a renamed folder is known by what is in it": {
    seenIn: 19562,
    path: "sync/folders.ts",
    from: " || byContents());",
    to: ");",
  },
  "a folder with something in it stays": {
    seenIn: 49,
    path: "sync/folders.ts",
    from: "for (const id of places.values()) keep(id);",
    to: "",
  },
  "two folders of one name become one": {
    seenIn: 1862,
    path: "sync/folders.ts",
    from: "= joinNamesakes(folders, here, there);",
    to: "= new Map();",
  },
  "a version that reached the server after the deletion keeps its file": {
    seenIn: 14,
    path: "sync/round.ts",
    from: "if (taken && !taken.untold) return true;",
    to: "if (taken) return true;",
  },
  "a file whose place isn't told says nothing of it": {
    seenIn: 160198,
    path: "sync/round.ts",
    from: "!d.folder && p.unplaced.has(d.id)",
    to: "false",
  },
  "one of two files of one name is renamed": {
    seenIn: 14,
    path: "sync/round.ts",
    from: "if (!twin) break;",
    to: "break;",
  },
  "a deletion says what its device had seen": {
    seenIn: 126,
    path: "sync/round.ts",
    from: "const arrived = arrivedIn(p, id, sends);",
    to: "const arrived = arrivedIn(p, id);",
  },
  "links that followed a renamed file don't make a text newer": {
    seenIn: 885,
    path: "sync/units.ts",
    from: "if (common && onlyLinks(common.markdown, markdown)) return common.updated;",
    to: "",
  },
  "a text is as old as its words, not its links": {
    seenIn: 943,
    path: "sync/units.ts",
    from: "if (v.name) continue;",
    to: "break;",
  },
  "a restored text is as new as its restoring": {
    seenIn: 510,
    path: "sync/units.ts",
    from: "if (captured(v) < Date.parse(updated)) break;",
    to: "",
  },
  "after a restore, version numbers aren't trusted": {
    seenIn: 4,
    path: "sync/progress.ts",
    from: "    ...noProgress(),\n    restored,",
    to: "    ...p,\n    cursor: 0,\n    restored,",
  },
  "after a restore, a file comes back with what Trash has": {
    seenIn: 176,
    path: "sync/progress.ts",
    from: "if (isDeleted(file) && file.trashed) deleting.set(id, now);",
    to: ";",
  },
  "before a restore is gone by, what was deleted here is noted": {
    seenIn: 7,
    path: "core/sync/sending.ts",
    from: "if (p.files.has(doc.id) || p.sent.has(doc.id))",
    to: "if (false)",
  },
  "a deleted file that the server has from elsewhere is noted as deleted": {
    seenIn: 202,
  },
  "a name that was cleared is found in the writing": {
    seenIn: 182,
    path: "core/sync/sending.ts",
    from: "if (noted?.named ? noted.print : p.sentVersions.has(key))",
    to: "if (false)",
  },
  "an older entry of Trash keeps the names given since": {
    seenIn: 16088251,
    path: "core/bringBack.ts",
    from: "if (!last?.name) return v;",
    to: "return v;",
  },
  "different paragraphs are put together": {
    seenIn: 1499,
    path: "sync/files.ts",
    from: 'text === "both" && common?.markdown !== undefined',
    to: "false",
  },
  "both texts are kept, unless all of them is on the page": {
    seenIn: 73290,
    path: "sync/files.ts",
    from: "merged?.hasAll",
    to: "merged",
  },
  "a paragraph changed here and deleted there stays": {
    seenIn: 4439,
    path: "sync/merge.ts",
    from: "result.push(left);",
    to: "",
  },
  "a moved paragraph takes along what was changed in it": {
    seenIn: 1226,
    path: "sync/merge.ts",
    from: "[across.now[n] ?? piece]",
    to: "[piece]",
  },
  "a setting this app doesn't know is kept and sent on": {
    seenIn: 0,
    path: "sync/settings.ts",
    from: "if (same(here.get(name), shown.get(name))) entries.set(name, value);",
    to: ";",
  },
  "a setting changed on one device only is taken": {
    seenIn: 0,
    path: "sync/settings.ts",
    from: "isKnown(other) ? mine : other;",
    to: "other ?? mine;",
  },
  "a setting that was sent isn't another device's change": {
    seenIn: 182057,
    path: "sync/round.ts",
    from: "sent: p.sentSettings.map(readSettings),",
    to: "sent: [],",
  },
  "a device that joins keeps its versions for as long as before": {
    seenIn: 96,
    path: "sync/settings.ts",
    from: "Math.max(mine, other)",
    to: "other",
  },
  "a version whose name was cleared isn't thinned out": {
    seenIn: 12,
    path: "history.ts",
    from: "if (staysWhole(revision) || age < HOUR) {",
    to: "if (revision.name || age < HOUR) {",
  },
  "nor does it go for lack of room": {
    seenIn: 2,
    path: "history.ts",
    from: ".filter((r) => !staysWhole(r))",
    to: ".filter((r) => !r.name)",
  },
  "nor on a device that hears of it later": {
    seenIn: 12,
    path: "sync/progress.ts",
    from: "...[...e.cleared]\n",
    to: "...[]\n",
  },
  "it stays from the moment the writer clears its name": {
    seenIn: 2,
    path: "sync/progress.ts",
    from: "new Map(p.cleared).set(key, now)",
    to: "p.cleared",
  },
  "what was sent without an answer and taken back is sent again": {
    seenIn: 113,
    path: "sync/round.ts",
    from: "(!common || p.sent.has(doc.id) ||",
    to: "(!common ||",
  },
  "a version whose name another device cleared stays": {
    seenIn: 100,
    path: "sync/round.ts",
    from: "put([rest]);",
    to: "docs.set(unit.file, { ...doc!, revisions: versions.filter((v) => v !== here) });",
  },
  "so does one that another device has otherwise": {
    seenIn: 1,
    path: "sync/round.ts",
    from: "if (kept.length > 1 || kept[0] !== here) put(kept);",
    to: "docs.set(unit.file, { ...doc!, revisions: versions.filter((v) => v !== here) });",
  },
  "nothing is put together that leaves a choice nobody can answer": {
    seenIn: 295,
    path: "sync/files.ts",
    from: "hasChoices || !joined?.choices.length ? joined : undefined;",
    to: "joined;",
  },
  "what needn't be fetched counts as told by the list": {
    seenIn: 105,
    path: "sync/round.ts",
    from: "if (noted?.untold && listed && listed.rev >= noted.rev) {",
    to: 'if (noted?.untold && listed && listed.rev >= noted.rev && unit.kind !== "skipped") {',
  },
  "also on the page that has the deletion": {
    seenIn: 537,
    path: "sync/round.ts",
    from: "keyIn(i.unit) === key &&",
    to: 'i.unit.kind !== "skipped" && keyIn(i.unit) === key &&',
  },
  "what the writer wants back stays": {
    seenIn: 258,
    path: "sync/round.ts",
    from: "      isWanted ||\n",
    to: "",
  },
  "an answer lasts until all it goes for was read": {
    seenIn: 258,
    path: "sync/progress.ts",
    from: "cursor < answered.upTo && { answered }",
    to: "false && { answered }",
  },
  "a file the writer deleted doesn't come back for its own versions": {
    seenIn: 2992,
    path: "sync/round.ts",
    from: "doc || said === common ? said",
    to: "doc ? said",
  },
  "a file that comes back waits for its folder": {
    seenIn: 1844,
    path: "sync/round.ts",
    from: "homeless.has(id) ||",
    to: "",
  },
  // These are for the server and the order of saving, not in src/.
  "the server refuses what builds on an older version": { seenIn: 131 },
  "the writing is saved before the notes say so": { seenIn: 40 },
  "the save that stores a batch says so": { seenIn: 11 },
  "a batch saved with what was typed on it is known too": { seenIn: 99 },
  "a deletion is noted before the file goes": { seenIn: 1 },
  "what was emptied is fetched, though it keeps its number": { seenIn: 44 },
  "after a restore, no number is given twice": { seenIn: 4 },
};
const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse("2026-12-01T09:00:00Z");
class Crash extends Error {}
/** The server was put back: what a device asks with its old number is refused,
 *  and its round is over. */
class Restored extends Error {}
/** The words of a text, without the links some paragraphs have at the end:
 *  those follow a renamed file. */
const words = (markdown) =>
  markdown
    .split("\n\n")
    .map((x) => x.split(" [")[0])
    .join("\n\n");
/** Its paragraphs ("text 12"). Each has words of its own. */
const paragraphs = (markdown = "") =>
  words(markdown).split("\n\n").filter(Boolean);
const without = (list, others) => list.filter((x) => !others.includes(x));

export async function simulation(off) {
  // workspace.ts reads the desktop bridge from `window` when it loads.
  globalThis.window ??= {};
  const changes = RULES[off]?.path ? [RULES[off]] : [];
  const cache = new Map();
  const load = (path) => loadChanged(path, changes, cache);
  const rules = {
    ...(await load("sync/round.ts")),
    ...(await load("sync/progress.ts")),
    ...(await load("core/sync/sending.ts")),
    ...(await load("core/sync/notes.ts")),
    ...(await load("sync/settings.ts")),
    ...(await load("sync/units.ts")),
    ...(await load("sync/files.ts")),
    ...(await load("sync/folders.ts")),
    ...(await load("history.ts")),
    ...(await load("core/files.ts")),
    ...(await load("core/scrollMarks.ts")),
    ...(await load("treeOrder.ts")),
    ...(await load("core/names.ts")),
    ...(await load("core/trash.ts")),
    ...(await load("store/convert.ts")),
    ...(await load("store/records.ts")),
    ...(await load("store/rules.ts")),
    ...(await load("core/bringBack.ts")),
    ...(await load("workspace.ts")),
    ...(await load("documentLinks.ts")),
    ...(await load("sync/merge.ts")),
    ...(await load("goals.ts")),
    ...(await load("keybindings.ts")),
  };
  return (run) => {
    // Where the app asks for the time itself, a run is the same on any day.
    const { now } = Date;
    try {
      return simulate(rules, off, run);
    } finally {
      Date.now = now;
    }
  };
}

function simulate(rules, off, run) {
  const numbers = (seed) => () =>
    (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const random = numbers(run * 7919 + 1);
  // Of its own, so that the rest of a run is the same without it.
  const thinning = numbers(run * 7919 + 2);
  const answering = numbers(run * 7919 + 3);
  const waiting = numbers(run * 7919 + 4);
  const restoring = numbers(run * 7919 + 5);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const chance = (p) => random() < p;
  let clock = START;
  Date.now = () => clock;
  let batches = 0;
  let n = 0;
  const fresh = (kind) => `${kind}${++n}`;
  const blankDoc = (extra) => ({
    ...rules.makeDoc("Untitled", ""),
    id: fresh("f"),
    updated: new Date(clock).toISOString(),
    ...extra,
  });

  // What the checks on versions and Trash accept, and why:
  // 1. A version whose name was cleared, on any device, stays whole in the
  //    history of every device that has it, for 30 days from when that device
  //    learned of it, or longer if it keeps versions longer (`checkSpared`).
  //    After that it holds nothing. A text that was only in it, or that gives
  //    way on a page later, may go then. One that was on the page of an entry
  //    in Trash has to stay listed there.
  // 2. A deletion that no other device was told of, taken back, never was. What
  //    the writer gave up on another device meanwhile stays given up, and is
  //    listed in Trash for as long as another entry has it.
  // 3. A text that is brought back while another device still has that whole
  //    text on its page is no newer than it is there.
  // 4. One that is brought back while a device had it last in common gives way
  //    to what was written over it there, without a choice: that is a change of
  //    this very text, and what was brought back is no change to that device.

  // What must be somewhere: on a page, in a version with a name, in a comment,
  // as a title (or in the notice that it gave way), or in the Trash of a
  // deleted file. `named`: each version with a name, by its key.
  const lost = [];
  const need = {
    texts: new Set(),
    named: new Set(),
    notes: new Set(),
    titles: new Set(),
  };
  /** What the writer deleted, while its file is there again with other words:
   *  still in Trash, for as long as the entry is kept. */
  const inTrash = {
    texts: new Set(),
    named: new Set(),
    notes: new Set(),
    titles: new Set(),
  };
  /** Folders with a name of their own that the writer left alone. */
  const folders = new Set();
  /** Files the writer never moved, by the one they were made beside. */
  const beside = new Map();
  /** Files that were deleted with their folder while all other devices had them
   *  in it. If they send them back, they are in one. */
  const homes = new Set();
  /** In some runs the writer does few things, again and again, to one file on
   *  three devices: writes in it and clears the names of its versions, or also
   *  deletes it and brings it back. */
  const often = {
    5: ["write", "clearVersion"],
    6: [
      ...["write", "write", "clearVersion", "nameVersion", "restore"],
      ...["remove", "remove", "bringBack", "bringBack", "bringBack"],
      ...["choose", "vanish"],
    ],
  }[run % 7];
  /** In some runs the writer often takes back what was sent without an answer.
   *  In none that `RULES` names, so that those stay as they are. */
  const takesBack = [11, 13, 16].includes(run % 25);
  /** In some the notes hear of it all only when a device syncs, as in the app:
   *  not at once after a crash, nor when the writer deletes a file, and never
   *  of one that was deleted before it was in common. Of `RULES`, only what was
   *  seen there last names these. */
  const hearsLate = [7, 8, 21, 25, 28].includes(run % 29);
  /** In some the room may be short: a batch stays on the page, and is saved
   *  with what the writer does next. */
  const isFull = [3, 12, 17].includes(run % 29);
  /** In some the server is put back again and again, also in the middle of a
   *  round. In none that `RULES` names, but for its own. */
  const goesBack = [22, 23].includes(run % 31);
  /** In some others the writer also does what is rarer. */
  const rarely = run % 14 === 11 && [
    ...["typeTheSame", "emptyPage", "editReply", "resolve"],
    ...["nameOlder", "emptyTrash", "bringBackBeside"],
  ];
  /** In most runs nobody can choose between passages, as in the first version.
   *  In some all can, and in some only one device, which has a newer app. */
  const whoChooses = Math.floor(run / 7 + 1) % 6;
  /** Whether what needn't be fetched is left out. */
  const skips = run % 4 < 2;
  const takesEmptied =
    off === "what was emptied is fetched, though it keeps its number";
  let theFile;
  const pickFile = (d) =>
    (often && d.w.docs.find((x) => x.id === theFile)) || pick(d.w.docs);
  /** Where the writer last gave something up: wrote over it, cleared its name,
   *  took it away, or left it in Trash. */
  const gaveUp = new Map();
  const drop = (kind, x, name) => {
    gaveUp.set(x, name);
    return need[kind].delete(x);
  };
  /** Deletions the server took: the file's id and their number. */
  const told = new Set();
  /** Versions whose name the writer cleared on any device, and the paragraphs
   *  in them. */
  const cleared = new Set();
  const inCleared = new Set();
  /** Paragraphs that gave way to a restored text, or to what another device
   *  wrote in their place: only a version has them. */
  const replaced = new Set();
  /** The paragraph that was written last in each file, and when by that device's clock. No
   *  text if that isn't clear, until something is written later: clocks
   *  differ, or a rename dated the text anew. */
  const latest = new Map();
  const unclear = (id, at) =>
    latest.set(id, { at: Math.max(at, latest.get(id)?.at ?? at) });
  const wrote = (id, text, at) =>
    latest.get(id)?.at >= at ? unclear(id, at) : latest.set(id, { text, at });
  /** The name each was last given: under it, it may be there as a copy. */
  const names = new Map();
  const namedIn = (doc) =>
    (doc.revisions ?? [])
      .filter((v) => v.name)
      .map((v) => rules.versionKey(doc.id, v.id));
  const notesIn = (doc) =>
    doc.comments.flatMap((c) => [c.text, ...c.replies.map((r) => r.text)]);
  const partsOf = (x) => ({
    texts: [
      ...paragraphs(x.markdown),
      ...(x.revisions ?? [])
        .filter((v) => v.name)
        .flatMap((v) => paragraphs(v.markdown)),
    ],
    named: namedIn(x),
    notes: notesIn(x),
    titles: [x.title],
  });
  /** When the entries of Trash were there first. */
  const since = new WeakMap();
  const entries = () => devices.flatMap((d) => [...d.t.values()]);
  /** All that is in `doc` is only in Trash from now on, but for what one of
   *  `kept` has. */
  const leaveInTrash = (doc, kept, name) => {
    const stays = kept.map((x) => partsOf(withoutCleared(x)));
    for (const [kind, list] of Object.entries(partsOf(doc)))
      for (const x of list)
        if (!stays.some((y) => y[kind].includes(x)) && drop(kind, x, name))
          inTrash[kind].add(x);
  };
  /** Without the versions whose name was cleared, be it on another device. */
  const withoutCleared = (doc) => ({
    ...doc,
    revisions: doc.revisions?.filter(
      (v) => !cleared.has(rules.versionKey(doc.id, v.id)),
    ),
  });
  /** Its Trash ran out. If the file is there again (`isBack`), it has what
   *  was never sent. The rest may have been deleted on another device too. */
  const giveUp = (doc, isBack) => {
    const left = entries().map((y) => partsOf(withoutCleared(y.doc)));
    for (const [kind, list] of Object.entries(partsOf(doc)))
      for (const x of list) {
        if (!left.some((parts) => parts[kind].includes(x)))
          inTrash[kind].delete(x);
        if (!isBack || sentParts[kind]?.has(x)) need[kind].delete(x);
      }
    // A version that is only there as a copy, under its name.
    if (!isBack)
      for (const { name } of doc.revisions ?? [])
        for (const [key, title] of names)
          if (name && title === name) need.named.delete(key);
  };

  // The server: one row for each item, taken only if it builds on the last. It
  // knows an item by an id that says nothing.
  const rows = new Map();
  /** Every state of a row, none once it is gone, and when it got it. */
  const log = [];
  const setRow = (id, row) => {
    rows.set(id, row);
    log.push({ id, row, at: clock });
  };
  /** What is missing in its bucket. */
  const lostFiles = new Set();
  const isFile = ({ kind }) => !/^(deleted|cleared|emptied)$/.test(kind);
  /** The server knows the item, and its file isn't there. */
  const isLost = (row) => lostFiles.has(row.unit);
  /** Every number an item was given. */
  const numbered = new Set();
  const idOf = (key) => rules.fingerprint(`item ${key}`);
  const rowOf = (key) => rows.get(idOf(key));
  /** When it took what under which number: `${key} ${a version's print}`. */
  const tookAt = new Map();
  /** Version numbers jump to another range now and then. */
  let range = 0;
  /** How often the server went back to a backup. */
  let restored = 0;
  /** Names that two files had when it did, here or there, or of a file that had
   *  another name or place on some devices: it may get that one back. */
  const clashing = new Set();
  /** The device that sent a unit. */
  const madeBy = new Map();
  /** Sends that reach the server only later. */
  const late = [];
  /** Every text a file had on it. */
  const arrived = new Set();

  /** In some runs the server is dishonest: it shows what it refused to others,
   *  as the version it would have been. */
  const isDishonest = run % 4 === 3;
  const refused = [];
  /** In some runs the writer is asked now and then about what other devices
   *  deleted, however few. In none that `RULES` names, but for its own. */
  const isAsked = !isDishonest && [3, 14].includes(run % 15);
  /** Files the writer deleted at some time. */
  const removed = new Set();
  /** Whether it did: then two devices may have different things as the same
   *  version, until the file is changed again. */
  let isTwisted = false;
  const sentParts = { notes: new Set(), titles: new Set() };
  const cameIn = (file) => {
    arrived.add(words(file.markdown));
    for (const x of notesIn(file)) sentParts.notes.add(x);
    sentParts.titles.add(file.title);
  };
  let seq = 0;
  const server = {
    /** The version it took it as, or the `newer` one it has. */
    put({ unit: made, base, versions = [] }, by) {
      const unit = travelled(rules, made);
      const key = rules.unitKey(unit);
      const row = rowOf(key);
      const rev = Math.max(base + 1, range * 2 ** 32);
      if (
        row &&
        row.rev !== base &&
        off !== "the server refuses what builds on an older version"
      ) {
        if (/^(file|deleted)$/.test(unit.kind))
          refused.push({ key, unit, rev, by });
        return { newer: row.rev };
      }
      if (numbered.has(`${key} ${rev}`)) lost.push(`${key} got ${rev} twice`);
      numbered.add(`${key} ${rev}`);
      const epoch = restored;
      setRow(idOf(key), { key, unit, rev, seq: ++seq, at: clock, epoch });
      madeBy.set(unit, by);
      server.name(key, versions.map(idOf));
      if (unit.kind === "version") {
        const took = `${key} ${rules.versionFingerprint(unit.revision)}`;
        if (!tookAt.has(took)) tookAt.set(took, seq);
      }
      if (unit.kind === "deleted") told.add(`${unit.file} ${rev}`);
      if (unit.kind === "file") {
        const { back, wanted } = devices.find((d) => d.name === by);
        back.delete(unit.file.id);
        wanted.delete(unit.file.id);
        cameIn(unit.file);
      }
      return { rev };
    },
    /** The versions `ids` belong to a file. One saved again has to be named
     *  again. */
    name(file, ids) {
      for (const id of ids) {
        const row = rows.get(id);
        if (row?.unit.kind === "version") setRow(id, { ...row, file });
      }
    },
    /** Every request says which restore the device knows of. */
    ask(d) {
      if (goesBack && !isOver && d.crashing && restoring() < 0.01)
        server.restore();
      if (d.s.restored !== restored) throw new Restored();
    },
    /** A page of the list of changes. Only a deletion is in it whole. */
    list: (from, size = Infinity) =>
      [...rows]
        .filter(([, r]) => r.seq > from)
        .sort(([, a], [, b]) => a.seq - b.seq)
        .slice(0, size)
        .map(([id, { unit, rev, seq }]) => ({
          id,
          rev,
          seq,
          ...(unit.kind === "deleted" && { unit }),
          isEmptied: unit.kind === "emptied",
        })),
    /** Its database goes back up to 7 days, and scripts/restore-accounts.mjs
     *  makes it fit its bucket again: what was saved since is still there, but
     *  not that something was deleted, or its name cleared. */
    restore() {
      const since =
        clock - restoring() * [0.2, 1, 7][Math.floor(restoring() * 3)] * DAY;
      const before = new Map();
      for (const { id, row, at } of log) if (at <= since) before.set(id, row);
      if (restoring() < 0.4) server.lose();
      const files = new Map();
      for (const { id, row } of log)
        if (
          row &&
          isFile(row.unit) &&
          !isLost(row) &&
          row.rev > (files.get(id)?.rev ?? 0)
        )
          files.set(id, row);
      // Nor can it tell what a save left there that the database never took.
      for (const [{ unit: made, base }, by] of late.splice(0)) {
        if (!isFile(made) || restoring() < 0.5) continue;
        const unit = travelled(rules, made);
        const key = rules.unitKey(unit);
        const rev = Math.max(base + 1, range * 2 ** 32);
        const other = files.get(idOf(key));
        if (other && (other.rev > rev || !server.isHere(other.unit))) continue;
        madeBy.set(unit, by);
        if (unit.kind === "file") cameIn(unit.file);
        files.set(idOf(key), { key, unit, rev, epoch: restored });
      }
      if (off !== "after a restore, no number is given twice") range++;
      restored++;
      seq = Math.max(0, ...[...before.values()].map((row) => row?.seq ?? 0));
      const ids = new Set([...log.map((x) => x.id), ...files.keys()]);
      for (const id of [...ids].sort()) {
        const row = before.get(id);
        const file = files.get(id);
        if (file && file.rev > (row?.rev ?? 0))
          setRow(id, { ...file, file: undefined, seq: ++seq });
        else if (row) setRow(id, { ...row, at: clock });
        else if (rows.delete(id)) log.push({ id, at: clock });
      }
      // Places in its list are given anew.
      tookAt.clear();
      for (const { key, unit, seq } of rows.values())
        if (unit.kind === "version")
          tookAt.set(`${key} ${rules.versionFingerprint(unit.revision)}`, seq);
      for (const d of devices) d.wanted.clear();
      // What only another app knows, no device here can send again.
      const settings = rowOf(settingsKey);
      unknown =
        settings && !isLost(settings)
          ? settings.unit.entries.unknown
          : undefined;
      // Its list may have a file elsewhere than the device that moved it.
      const { unit: listed } = rowOf(rules.unitKey({ kind: "list" })) ?? {};
      const list = listed && rules.readList(listed);
      const paths = list && rules.pathsIn(list);
      const placeOf = (id) => paths?.get(list.places.get(id));
      const all = [
        ...devices.flatMap((d) => d.w.docs),
        ...[...rows.values()].flatMap(({ unit }) =>
          unit.file?.id
            ? [{ ...unit.file, folder: placeOf(unit.file.id) }]
            : [],
        ),
      ];
      for (const x of all) {
        const name = x.title.toLowerCase();
        const isElsewhere = (y) =>
          x.id === y.id && (x.folder ?? y.folder) !== (y.folder ?? x.folder);
        if (
          all.some(
            (y) =>
              (x.id === y.id) !== (y.title.toLowerCase() === name) ||
              isElsewhere(y),
          )
        )
          clashing.add(name);
      }
    },
    /** Whether a device has it, or its Trash: then it can send it again. */
    isHere({ kind, file, revision }) {
      // What went by itself on a device may be nowhere else.
      const id = kind === "file" ? file.id : file;
      const isGone = (key) => rules.readVersionKey(key)[0] === id;
      if (/^(file|version)$/.test(kind))
        if (devices.some((d) => [...d.gone].some(isGone))) return false;
      const docs = devices.flatMap((d) => [
        ...d.disk().w.docs,
        ...[...d.disk().t.values()].map((x) => x.doc),
      ]);
      if (kind === "version") {
        const print = rules.versionFingerprint(revision);
        return docs.some(
          (x) =>
            x.id === file &&
            x.revisions?.some(
              (v) =>
                v.id === revision.id && rules.versionFingerprint(v) === print,
            ),
        );
      }
      const said = (x) => JSON.stringify(partsOf({ ...x, revisions: [] }));
      return (
        kind !== "file" ||
        docs.some((x) => x.id === file.id && said(x) === said(file))
      );
    },
    /** Up to three of its files are missing. What no device has is lost then. */
    lose() {
      const all = [...rows.values()].filter(
        ({ unit }) => isFile(unit) && server.isHere(unit),
      );
      for (let i = 0; all.length && i < 3; i++)
        lostFiles.add(all[Math.floor(restoring() * all.length)].unit);
    },
    /** The newest version of an item, without its place in the list. */
    get: (id) => ({ unit: rows.get(id).unit, rev: rows.get(id).rev }),
    /** The texts of versions go, long after their file was deleted, if who
     *  deleted it named them. */
    clean() {
      for (const [id, row] of rows) {
        const { key } = row;
        const deleted = row.file && rowOf(row.file);
        if (
          row.unit.kind === "version" &&
          deleted?.unit.kind === "deleted" &&
          clock - deleted.at > 30 * DAY
        ) {
          // Gone by itself on a device that hadn't asked for it in all this
          // time: nobody may have it any more.
          if (devices.some((d) => d.lacks(key))) {
            forget(row.unit.file, row.unit.revision.markdown);
            need.named.delete(key);
          }
          setRow(id, {
            key,
            unit: { kind: "emptied", id },
            rev: row.rev,
            seq: ++seq,
            at: clock,
          });
        }
      }
    },
  };

  /** A version is gone, and with it what was only there. What is still on the
   *  page of one in Trash goes when that runs out. */
  const forget = (id, markdown, name) => {
    const isOn = (docs, x) =>
      docs.some((y) => y.id === id && paragraphs(y.markdown).includes(x));
    const file = rowOf(rules.fileKey(id))?.unit.file;
    const files = [
      ...(file?.id ? [file] : []),
      ...devices.flatMap((x) => x.w.docs),
    ];
    for (const x of paragraphs(markdown)) {
      if (!replaced.has(x) && isOn(files, x)) continue;
      const wasNeeded = drop("texts", x, name);
      const inEntry = entries().map((y) => y.doc);
      if (wasNeeded && !replaced.has(x) && isOn(inEntry, x))
        inTrash.texts.add(x);
    }
  };

  /** What a newer app on another device set last. This one doesn't know it. */
  let unknown;
  const settingsKey = rules.unitKey({ kind: "settings" });
  const setUnknown = () => {
    const { unit, rev } = rowOf(settingsKey) ?? {};
    if (!unit) return;
    unknown = fresh("setting ");
    const entries = { ...unit.entries, unknown };
    server.put({ unit: { ...unit, entries }, base: rev });
  };
  /** A device stopped while it took settings in: it may take one of them for
   *  the writer's own change, and one that was changed back meanwhile returns. */
  let isHalfTaken = false;
  const keepDays = (w) => w.settings.keepVersionsDays ?? 30;

  /** Whether a file is there, for the server. */
  const isBack = (id) => {
    const row = rowOf(rules.fileKey(id));
    return row?.unit.kind === "file" && !isLost(row);
  };

  const hasFolder = (d, path) =>
    rules.allFolders(d.w).some((x) => x.toLowerCase() === path.toLowerCase());
  const devices = ["Mac", "iPhone", "iPad"]
    .slice(0, often ? 3 : 2 + (run % 2))
    .map((name, i) =>
      device(
        name,
        (Math.floor(random() * 7) - 3) * 6e5,
        whoChooses === 0 || (whoChooses === 1 && i === 0),
      ),
    );
  let nested = false;
  /** The devices only have to become the same: nothing happens any more. */
  let isOver = false;
  /** Not if the server was restored since. */
  const deliver = ([out, by, then]) => then === restored && server.put(out, by);

  function device(name, skew, hasChoices) {
    const w = { ...rules.initialWorkspace(false), docs: [], folders: [] };
    w.docs = [blankDoc({})];
    w.activeId = w.docs[0].id;
    const d = {
      name,
      crashing: false,
      /** The target that only this device sets, as it was saved. */
      own: undefined,
      w,
      s: rules.noProgress(),
      t: new Map(),
      /** Versions and files that went by themselves here. */
      gone: new Set(),
      /** Files the writer deleted here before they were sent anywhere. */
      onlyInTrash: new Set(),
      /** Versions whose name the writer cleared before they were sent. */
      onlyHere: new Set(),
      /** Files the writer brought back here, not on the server yet. */
      back: new Set(),
      /** Files the writer wanted back when asked, not on the server yet, and up
       *  to which place in its list that goes. */
      wanted: new Map(),
      /** The words of files whose links followed a renamed file here, and when
       *  they were written. */
      followed: new Map(),
    };
    const saved = { w: d.w, s: d.s, t: d.t };
    /** What is left of an entry that went from Trash for good, until the server
     *  knows of the deletion (src/core/trashTrace.ts). */
    let traces = [];
    const allInTrash = () => [...d.t.values(), ...traces];
    d.disk = () => saved;
    /** The id of the last batch that was stored, as it is on the disk. */
    let stored;
    /** The id of one that is on the page only. */
    let unsaved;
    const saveWriting = () => {
      saved.w = d.w;
      if (unsaved) stored = unsaved;
      unsaved = undefined;
    };
    const stop = () => {
      if (d.crashing && chance(0.06)) throw new Crash();
    };
    const save = (store) => {
      for (const entry of d.t.values())
        if (!since.has(entry)) since.set(entry, clock);
      stop();
      if (store === "w") saveWriting();
      else saved[store] = d[store];
      if (store === "w") checkSpared();
      stop();
    };
    const now = () => new Date(clock + skew).toISOString();
    /** Whether the batch the notes expect is in the writing. */
    d.hasBatch = () =>
      !!d.s.expecting &&
      d.s.expecting.batch === stored &&
      off !== "the save that stores a batch says so";
    /** `isSoon`: before the device syncs again. */
    const settle = (isSoon = false) => {
      const { expecting, ...rest } = d.s;
      let next =
        hearsLate && isSoon && expecting
          ? { ...rules.settle(rest, d.w.docs, false), expecting }
          : rules.settle(d.s, d.w.docs, d.hasBatch());
      // Of a restore it hears first (`notesAfterRestore`).
      if (hearsLate && !isSoon && d.s.restored === restored) {
        // What was sent without an answer is asked for first.
        for (const file of rules.unsureDeleted(next, d.w.docs, allInTrash())) {
          const row = rowOf(rules.fileKey(file));
          if (!row || isLost(row)) continue;
          const deletion = { sends: [], at: "", device: "" };
          const out = { kind: "deleted", file, deletion };
          const unit = rules.ownOf(next, out, row.unit);
          if (unit) next = rules.accepted(next, { unit, base: 0 }, row.rev);
          else if (
            off !==
              "a deleted file that the server has from elsewhere is noted as deleted" &&
            rules.isDeletedSince(next, file, allInTrash())
          )
            next = rules.noteDeletion(next, file, now());
        }
        next = rules.withDeletions(next, d.w.docs, allInTrash());
        next = rules.withCleared(next, d.w.docs, now());
      }
      if (next !== d.s) {
        d.s = next;
        save("s");
      }
      if (isSoon || d.s.restored !== restored) return;
      const done = new Set(rules.doneTraces(d.s, traces));
      traces = traces.filter((x) => !done.has(x.trace));
    };
    const setDocs = (docs) => {
      if (!docs.length) docs = [blankDoc({})];
      d.w = { ...d.w, docs };
    };
    const change = (id, update) =>
      setDocs(d.w.docs.map((x) => (x.id === id ? update(x) : x)));
    /** The writer deletes a file while it, or a version of it, had gone by
     *  itself here: that isn't in Trash then, and it is their doing. */
    const deletedWithout = (file) => {
      for (const { key, unit } of rows.values())
        if (unit.kind === "version" && unit.file === file && d.lacks(key)) {
          forget(file, unit.revision.markdown, name);
          drop("named", key, name);
        }
    };
    /** Whether a version went by itself here, alone or with its file. */
    d.lacks = (key) => {
      const [file] = rules.readVersionKey(key);
      const missing = rules.missing(d.w.docs, d.s);
      return (
        d.gone.has(key) &&
        (missing.includes(key) ||
          missing.includes(rules.fileKey(file)) ||
          // After a restore of the server the notes don't know of it.
          (restored > 0 && !d.s.files.has(file)))
      );
    };
    /** What the app does with links after a file was renamed or moved, by the
     *  clock here, and with ids of its own. */
    const follow = (next) => {
      const old = new Map(d.w.docs.map((x) => [x.id, x]));
      // Not known to be new once this device hears of a restore, until it has
      // the list again: the file may get its old name or place back.
      if (d.s.restored !== restored || (restored && !d.s.list))
        for (const x of next.docs) {
          const { title, folder } = old.get(x.id);
          if (x.title !== title || x.folder !== folder)
            clashing.add(title.toLowerCase());
        }
      d.w = {
        ...next,
        docs: next.docs.map((x) => {
          const was = old.get(x.id);
          // A folder's files move one by one: a link may change and be as before.
          if (was.markdown === x.markdown && was.updated === x.updated)
            return x;
          const text = words(x.markdown);
          if (d.followed.get(x.id)?.text !== text)
            d.followed.set(x.id, { text, at: Date.parse(was.updated) });
          const had = new Set(was.revisions?.map((v) => v.id));
          return {
            ...x,
            updated: now(),
            revisions: x.revisions.map((v) =>
              had.has(v.id)
                ? v
                : {
                    ...v,
                    id: fresh("v"),
                    // One from in between has the real time.
                    at: v.at === was.updated ? v.at : now(),
                    captured: now(),
                  },
            ),
          };
        }),
      };
    };
    /** A paragraph nobody has yet, some with a link to a file. */
    const newText = (from) => {
      const word = fresh("");
      const text = `text ${word}${[..."abcde"].map((x) => ` ${x}${word}`).join("")}`;
      const to = chance(0.4) && pick(d.w.docs);
      if (!to) return text;
      return `${text} [it](${rules.relativeDocumentLink(from, to)})`;
    };
    /** These words of `doc` are on its page again, or for the first time. */
    const putBack = (doc, markdown) => {
      const [was, is] = [doc.markdown, markdown].map(paragraphs);
      const at = clock + skew;
      // What a device, also this one, last had in common, that one takes for
      // unchanged, and any other text stands: here, or on its page.
      const isOld = (x) =>
        devices.some(({ name: other, s, w, hasBatch }) => {
          const page = w.docs.find((y) => y.id === doc.id)?.markdown;
          if (other !== name && paragraphs(page).includes(x)) return false;
          // Be it by its notes, or by what they will say: of a batch that was
          // stored just before a stop, or, once the server was restored and
          // nothing is in common, of the same text there.
          const there = rowOf(rules.fileKey(doc.id))?.unit.file?.markdown;
          if (!s.files.has(doc.id) && paragraphs(there).includes(x))
            return true;
          return [s, rules.settle(s, w.docs, hasBatch())].some((notes) => {
            const noted = notes.files.get(doc.id);
            const sent = notes.sent.get(doc.id) ?? [];
            return (
              [noted?.was?.markdown, ...sent.map((y) => y.print)].includes(
                rules.fingerprint(markdown),
              ) ||
              [noted, ...sent].some((y) => paragraphs(y?.markdown).includes(x))
            );
          });
        });
      const added = without(is, was).filter((x) => !isOld(x));
      for (const x of added) {
        need.texts.add(x);
        replaced.delete(x);
      }
      // One that is still on another device's page is the same there and here
      // once they meet: then it is as old as it is there.
      const isThere = devices.some(
        (x) =>
          x !== d &&
          x.w.docs.some(
            (y) =>
              y.id === doc.id && !without(is, paragraphs(y.markdown)).length,
          ),
      );
      if (added.length && !isThere) wrote(doc.id, added[0], at);
      else unclear(doc.id, at);
    };
    /** The paragraphs of a file's versions that have a name everywhere. */
    const textsOfNamed = (id) =>
      (d.w.docs.find((x) => x.id === id).revisions ?? [])
        .filter((v) => v.name && !cleared.has(rules.versionKey(id, v.id)))
        .flatMap((v) => paragraphs(v.markdown));
    /** The writer has other words on the page of `doc` now. A version with a
     *  name still has to have what was there. */
    const writeOver = (doc, markdown) => {
      const [was, is] = [doc.markdown, markdown].map(paragraphs);
      const inNamed = textsOfNamed(doc.id);
      for (const x of without(was, is)) {
        replaced.add(x);
        if (!inNamed.includes(x)) drop("texts", x, name);
      }
      putBack(doc, markdown);
    };
    /** It is only in Trash here, but for what other devices have. */
    const leaveHere = (doc) => {
      const theirs = devices.flatMap((x) =>
        x === d ? [] : x.w.docs.filter((y) => y.id === doc.id),
      );
      leaveInTrash(doc, theirs, name);
    };
    /** What only versions of a file in Trash have isn't on a page with it. */
    const onlyInVersions = (doc) => {
      const page = paragraphs(doc.markdown);
      for (const x of without(partsOf(doc).texts, page)) replaced.add(x);
    };
    const throwAway = (entry) => {
      d.t = new Map(d.t);
      d.t.delete(entry.id);
      const { id, updated } = entry.doc;
      const { deletedAt } = entry;
      traces.push({ trace: entry.id, deletedAt, doc: { id, updated } });
      giveUp(
        entry.doc,
        d.w.docs.some((x) => x.id === id),
      );
    };
    /** The writer has these words on the page of `doc` now. */
    const type = (doc, markdown) => {
      writeOver(doc, markdown);
      change(doc.id, (x) => ({
        ...x,
        markdown,
        originalMarkdown: x.originalMarkdown ?? x.markdown,
        updated: now(),
        revisions: rules.autosaveRevisions(x, markdown, clock + skew),
      }));
    };
    const changeComment = (doc, chosen, extra) =>
      change(doc.id, (x) => ({
        ...x,
        comments: x.comments.map((c) =>
          c === chosen ? { ...c, ...extra, updated: now() } : c,
        ),
      }));
    const writer = {
      create() {
        const folder = pick(["", ...rules.allFolders(d.w)]);
        // Some have a name that other devices use as well.
        const title = chance(0.4)
          ? rules.uniqueTitle(d.w.docs, "Chapter", folder, rules.makeDoc)
          : fresh("File ");
        const markdown = Array.from(
          { length: 1 + Math.floor(random() * 5) },
          () => newText({ folder }),
        ).join("\n\n");
        for (const x of paragraphs(markdown)) need.texts.add(x);
        if (title.startsWith("File")) need.titles.add(title);
        const doc = blankDoc({ title, folder, markdown, updated: now() });
        const other = d.w.docs.find(
          (x) => x.folder === folder && beside.has(x.id),
        );
        if (folder)
          beside.set(doc.id, other ? beside.get(other.id) : fresh("place "));
        d.w = rules.addFile(d.w, doc, folder);
        wrote(doc.id, paragraphs(markdown)[0], clock + skew);
      },
      moveFile() {
        const doc = pick(d.w.docs);
        const folder = pick(["", ...rules.allFolders(d.w)]);
        const plan = rules.planRename(d.w, doc.id, doc.title, folder);
        if (!plan.ok || plan.unchanged) return;
        beside.delete(doc.id);
        homes.delete(doc.id);
        // With all that another folder had, it may pass for that one, renamed.
        folders.delete(folder.split("/").at(-1));
        follow(plan.update(d.w));
      },
      addFolder() {
        const name = chance(0.5)
          ? pick(["Notes", "notes", "Draft"])
          : fresh("Folder ");
        const parent = pick(["", "", ...rules.allFolders(d.w)]);
        const made = rules.addFolder(d.w, parent, name);
        if (!made.ok) return;
        if (name.startsWith("Folder")) folders.add(name);
        d.w = made.workspace;
      },
      moveFolder() {
        const all = rules.allFolders(d.w);
        const path = pick(all);
        if (!path) return;
        const name = path.split("/").at(-1);
        const [parent, next] = chance(0.5)
          ? [pick(["", ...all]), name]
          : [
              rules.parentOf(path),
              chance(0.6)
                ? pick(["Notes", "notes", "Draft"])
                : fresh("Folder "),
            ];
        const to = rules.inFolder(parent, next);
        const plan = rules.planMoveFolder(d.w, path, to);
        if (!plan.ok || plan.unchanged) return;
        if (next !== name) folders.delete(name);
        // Another device has a folder there already: they become one, and what
        // a third puts into the old one stays in that.
        if (devices.some((x) => x !== d && hasFolder(x, to))) {
          const inside = (x) =>
            x.folder === path || x.folder.startsWith(`${path}/`);
          const groups = d.w.docs.filter(inside).map((x) => beside.get(x.id));
          for (const [id, group] of [...beside])
            if (groups.includes(group)) beside.delete(id);
        }
        follow(plan.workspace);
      },
      deleteFolder(path = pick(rules.allFolders(d.w))) {
        const gone = path && rules.deleteFolder(d.w, path);
        if (!gone?.ok) return;
        for (const x of rules.allFolders(d.w))
          if (x === path || x.startsWith(`${path}/`))
            folders.delete(x.split("/").at(-1));
        d.w = gone.workspace;
      },
      /** A folder with all that is in it. */
      removeFolder() {
        const path = pick(rules.allFolders(d.w));
        if (!path) return;
        const isIn = (x) => `${x.folder}/`.startsWith(`${path}/`);
        for (const { id } of d.w.docs.filter(isIn)) {
          const isThere = (x) =>
            x.s.list?.unit.places.some(([file, at]) => file === id && at) &&
            x.w.docs.some((y) => y.id === id && y.folder);
          const isHome = devices.every(isThere);
          writer.remove(d.w.docs.find((x) => x.id === id));
          if (isHome) homes.add(id);
        }
        writer.deleteFolder(path);
      },
      markScroll() {
        const path = pick(rules.allFolders(d.w));
        const on = !d.w.scrollFolders?.includes(path);
        if (path) d.w = rules.setScrollFolder(d.w, path, on);
      },
      setting() {
        const { settings, goals = {} } = d.w;
        const number = ++n;
        const target = (id) =>
          chance(0.2)
            ? rules.removeTarget(goals, { scope: "doc", id })
            : rules.setTarget(goals, { scope: "doc", id, words: number });
        const change = pick([
          () => ({ goals: rules.setDailyGoal(goals, number, new Date(clock)) }),
          () => ({ goals: target(pick(d.w.docs).id) }),
          () => ({ goals: target(`of ${name}`) }),
          () => ({
            settings: {
              ...settings,
              keepVersionsDays: pick([7, 30, 90, 365, undefined]),
            },
          }),
          () => ({
            settings: {
              ...settings,
              keybindings: rules.assignBinding(
                settings.keybindings,
                pick(["history", "find"]),
                pick([null, "mod+shift+y", "mod+shift+u"]),
                true,
              ),
            },
          }),
        ]);
        d.w = { ...d.w, ...change() };
      },
      reorder() {
        const parent = pick(["", ...rules.allFolders(d.w)]);
        const { key } = pick(rules.treeChildren(d.w, parent)) ?? {};
        if (!key) return;
        const at = Math.floor(random() * 5);
        d.w = { ...d.w, order: rules.placeInOrder(d.w, parent, key, at) };
      },
      write() {
        const doc = pickFile(d);
        if (doc.title === "Untitled") writer.rename(doc);
        const list = doc.markdown.split("\n\n").filter(Boolean);
        const at = Math.floor(random() * list.length);
        const what = random();
        const text = newText(doc);
        if (what < (often ? 0.5 : 0.1)) list.splice(0, list.length, text);
        else if (what < 0.35 || !list.length)
          list.splice(Math.floor(random() * (list.length + 1)), 0, text);
        else if (what < 0.6) list[at] = text;
        else if (what < 0.8) list[at] = `${words(list[at])} ${words(text)}`;
        else if (what < 0.9 && list.length > 1) list.splice(at, 1);
        else {
          const [moving] = list.splice(at, 1);
          list.splice(Math.floor(random() * (list.length + 1)), 0, moving);
        }
        const markdown = list.join("\n\n");
        if (markdown !== doc.markdown) type(doc, markdown);
      },
      /** A paragraph that another device has in this file, word for word. */
      typeTheSame() {
        const all = d.w.docs.flatMap((doc) => {
          const here = paragraphs(doc.markdown);
          return devices
            .flatMap((x) => x.w.docs.filter((y) => y.id === doc.id))
            .flatMap((x) => paragraphs(x.markdown))
            .filter((text) => !here.includes(text))
            .map((text) => ({ doc, text }));
        });
        if (!all.length) return;
        const { doc, text } = pick(all);
        const list = doc.markdown.split("\n\n").filter(Boolean);
        list.splice(Math.floor(random() * (list.length + 1)), 0, text);
        type(doc, list.join("\n\n"));
        // Once they meet, these words are as old as they are there. Or they are
        // on the page twice, one of them with a link: then each may be written
        // over on another device, while the other one is still there.
        unclear(doc.id, clock + skew);
        replaced.add(text);
      },
      emptyPage() {
        const doc = pick(d.w.docs);
        if (doc.markdown) type(doc, "");
      },
      /** A choice is answered. */
      choose() {
        const open = d.w.docs.flatMap((doc) =>
          rules
            .openClashes(d.s, doc)
            .flatMap((clash) =>
              (clash.choices ?? []).map((choice) => ({ doc, clash, choice })),
            ),
        );
        if (!open.length) return;
        const { doc, clash, choice } = pick(open);
        const answer = pick(["this", "other", "both"]);
        const { markdown, choices } = rules.choose(
          doc.markdown,
          clash.choices,
          choice,
          answer,
        );
        if (markdown !== doc.markdown) {
          writeOver(doc, markdown);
          change(doc.id, (x) => ({
            ...x,
            markdown,
            updated: now(),
            revisions: rules.autosaveRevisions(x, markdown, clock + skew),
          }));
        }
        save("w");
        d.s = rules.noteChoice(d.s, doc, clash, choices);
        save("s");
      },
      /** The page is as it was when device and server last had the same. */
      takeBack() {
        for (const id of d.s.sent.keys()) {
          const doc = d.w.docs.find((x) => x.id === id);
          const markdown = d.s.files.get(id)?.markdown;
          if (!doc || markdown === undefined || markdown === doc.markdown)
            continue;
          writeOver(doc, markdown);
          change(id, (x) => ({
            ...x,
            markdown,
            updated: now(),
            revisions: rules.autosaveRevisions(x, markdown, clock + skew),
          }));
        }
      },
      /** A version is restored: its text is the file's again. */
      restore() {
        const doc = pickFile(d);
        const v = pick(doc.revisions?.filter((x) => x.markdown.trim()) ?? []);
        if (!v || v.markdown === doc.markdown) return;
        const at = clock + skew;
        const { markdown, revisions } = rules.restoreVersion(
          doc,
          v.markdown,
          "",
          at,
        );
        const had = new Set(doc.revisions.map((x) => x.id));
        change(doc.id, (x) => ({
          ...x,
          markdown,
          // Never in the same millisecond as a batch that came in.
          updated: new Date(at + 1).toISOString(),
          revisions: revisions.map((y) => {
            if (had.has(y.id) && doc.revisions.includes(y)) return y;
            // The text from before, under a name of its own.
            const title = fresh("Version ");
            const id = had.has(y.id) ? y.id : fresh("v");
            need.named.add(rules.versionKey(doc.id, id));
            names.set(rules.versionKey(doc.id, id), title);
            return { ...y, id, name: title };
          }),
        }));
        writeOver(doc, markdown);
      },
      rename(doc = pick(d.w.docs)) {
        const title = fresh("File ");
        drop("titles", doc.title, name);
        need.titles.add(title);
        follow(rules.planRename(d.w, doc.id, title).update(d.w));
      },
      comment() {
        const doc = pick(d.w.docs);
        const text = fresh("note ");
        need.notes.add(text);
        const anchor = { text: "", prefix: "", suffix: "", offset: 0 };
        const made = { created: now(), updated: now() };
        const chosen = pick(doc.comments);
        change(doc.id, (x) => ({
          ...x,
          comments:
            !chosen || chance(0.3)
              ? [
                  ...x.comments,
                  {
                    id: fresh("c"),
                    quote: "",
                    text,
                    author: "You",
                    resolved: false,
                    replies: [],
                    ...made,
                    anchor,
                  },
                ]
              : x.comments.map((c) => {
                  if (c !== chosen) return c;
                  if (chance(0.5)) {
                    drop("notes", c.text, name);
                    return { ...c, text, updated: now() };
                  }
                  const reply = { id: fresh("r"), author: "You", text };
                  return {
                    ...c,
                    updated: now(),
                    replies: [...c.replies, { ...reply, created: now() }],
                  };
                }),
        }));
      },
      /** One reply gets other words, or goes. */
      editReply() {
        const all = d.w.docs.flatMap((doc) =>
          doc.comments.flatMap((c) => c.replies.map((r) => ({ doc, c, r }))),
        );
        if (!all.length) return;
        const { doc, c, r: reply } = pick(all);
        const text = chance(0.5) ? fresh("note ") : "";
        drop("notes", reply.text, name);
        if (text) need.notes.add(text);
        const replies = c.replies.flatMap((r) =>
          r !== reply ? [r] : text ? [{ ...r, text }] : [],
        );
        changeComment(doc, c, { replies });
      },
      resolve() {
        const doc = pick(d.w.docs.filter((x) => x.comments.length));
        if (!doc) return;
        const c = pick(doc.comments);
        changeComment(doc, c, { resolved: !c.resolved });
      },
      uncomment() {
        const doc = pick(d.w.docs);
        const chosen = pick(doc.comments);
        if (!chosen) return;
        for (const { text } of [chosen, ...chosen.replies])
          drop("notes", text, name);
        change(doc.id, (x) => ({
          ...x,
          comments: x.comments.filter((c) => c !== chosen),
        }));
      },
      nameVersion() {
        const doc = pickFile(d);
        if (!doc.markdown) return;
        const title = fresh("Version ");
        const had = new Set(doc.revisions?.map((v) => v.id));
        change(doc.id, (x) => ({
          ...x,
          revisions: rules
            .saveNamedVersion(x, title, "", clock + skew)
            // An id of its own, so that a run is the same each time.
            .map((v) => (had.has(v.id) ? v : { ...v, id: fresh("v") })),
        }));
        const { revisions } = d.w.docs.find((x) => x.id === doc.id);
        const v = revisions.find((x) => x.name === title);
        need.named.add(rules.versionKey(doc.id, v.id));
        names.set(rules.versionKey(doc.id, v.id), title);
      },
      /** An automatic version gets a name. */
      nameOlder() {
        const all = d.w.docs.flatMap((doc) =>
          (doc.revisions ?? []).map((v) => ({
            doc,
            v,
            key: rules.versionKey(doc.id, v.id),
          })),
        );
        const older = pick(
          all.filter(({ v, key }) => !v.name && !cleared.has(key)),
        );
        if (!older) return;
        const { doc, v, key } = older;
        const title = fresh("Version ");
        need.named.add(key);
        names.set(key, title);
        change(doc.id, (x) => ({
          ...x,
          revisions: rules.renameVersion(
            x.revisions,
            v.id,
            title,
            "",
            clock + skew,
          ),
        }));
      },
      renameVersion() {
        const doc = pick(d.w.docs);
        const v = pick(doc.revisions?.filter((x) => x.name) ?? []);
        if (!v) return;
        const title = fresh("Version ");
        need.named.add(rules.versionKey(doc.id, v.id));
        for (const [key, old] of names)
          if (old === v.name) names.set(key, title);
        names.set(rules.versionKey(doc.id, v.id), title);
        change(doc.id, (x) => ({
          ...x,
          revisions: rules.renameVersion(
            x.revisions,
            v.id,
            title,
            "",
            clock + skew,
          ),
        }));
      },
      clearVersion() {
        const doc = pickFile(d);
        const list = doc.revisions?.filter((x) => x.name) ?? [];
        // Rather one that isn't needed, as its text is on the page.
        const onPage = (x) => words(x.markdown) === words(doc.markdown);
        const v = (often && list.find(onPage)) || pick(list);
        if (!v) return;
        // The next round finds it in the writing. One the server never had is
        // an automatic version at once, as without an account.
        // Nor is one noted that got its name elsewhere while the file was
        // deleted here: this device asks for it, and its name comes back.
        const key = rules.versionKey(doc.id, v.id);
        const isUnseen = d.s.versions.get(key)?.print === "";
        if (hearsLate && (isUnseen || !rules.namedThere(d.s).includes(v.id)))
          d.onlyHere.add(key);
        if (!hearsLate) {
          d.s = rules.noteCleared(d.s, doc.id, v.id, now());
          save("s");
        }
        spare();
        change(doc.id, (x) => ({
          ...x,
          revisions: rules.renameVersion(
            x.revisions,
            v.id,
            "",
            "",
            clock + skew,
          ),
        }));
        // From here on it is the writer's doing. A copy the rules made has
        // been replaced as the file's text already, be it on another device.
        drop("named", rules.versionKey(doc.id, v.id), name);
        cleared.add(rules.versionKey(doc.id, v.id));
        for (const x of paragraphs(v.markdown)) inCleared.add(x);
        for (const [key, title] of names)
          if (title === v.name) drop("named", key, name);
        if (chance(0.3)) thin();
        forget(doc.id, v.markdown, name);
      },
      remove(doc = pickFile(d)) {
        deletedWithout(doc.id);
        d.back.delete(doc.id);
        d.wanted.delete(doc.id);
        homes.delete(doc.id);
        removed.add(doc.id);
        const entry = { version: 1, id: fresh("t"), deletedAt: clock, doc };
        d.t = new Map(d.t).set(entry.id, entry);
        save("t");
        const note = () => {
          const { files, sent } = d.s;
          if (hearsLate && !files.has(doc.id) && !sent.has(doc.id)) {
            // Nobody else has to hear of it: another device's is a new file
            // here, and this one is in Trash until the writer wants it.
            d.onlyInTrash.add(doc.id);
            leaveHere(doc);
            return;
          }
          // The next round finds it in Trash. Not one with an earlier date than
          // what was in common, as if a clock was behind: that one comes back.
          const noted = files.get(doc.id);
          const isBack = noted?.deleted && !sent.has(doc.id);
          const common = isBack ? noted.was : noted;
          // Nor one that the server has as deleted, and that was back here
          // meanwhile: the app doesn't note that one (issue 338).
          if (
            hearsLate &&
            !(isBack && noted.trashed) &&
            [
              common,
              ...(sent.get(doc.id) ?? []),
              d.s.expecting?.files.get(doc.id),
            ].every((x) => !(Date.parse(doc.updated) < Date.parse(x?.updated)))
          )
            return;
          d.s = rules.noteDeletion(d.s, doc.id, now());
          save("s");
        };
        if (off !== "a deletion is noted before the file goes") note();
        forgetUnsent(doc);
        setDocs(d.w.docs.filter((x) => x !== doc));
        save("w");
        if (off === "a deletion is noted before the file goes") note();
      },
      bringBack() {
        const entry = pick(
          [...d.t.values()].filter(
            // One that went by itself is fetched first: an older one from
            // Trash would count as what the writer wants instead.
            ({ doc }) =>
              !d.w.docs.some((y) => y.id === doc.id) &&
              !rules.missing(d.w.docs, d.s).includes(rules.fileKey(doc.id)),
          ),
        );
        if (!entry) return;
        // Brought back as it was then. What was deleted later is still in
        // Trash, here or, if the file had gone by itself here before that,
        // only on other devices.
        const noted = d.s.files.get(entry.doc.id);
        const older = noted?.deleted && !noted.trashed;
        // Nobody was told of the deletion: it is as if it never was, and what
        // was given up on another device meanwhile stays so. The notes may
        // have it already, if an older entry was brought back in between.
        const never =
          (d.s.deleting.has(entry.doc.id) ||
            d.onlyInTrash.has(entry.doc.id) ||
            // No round came in between that would have noted it.
            (hearsLate &&
              (d.s.sent.has(entry.doc.id) || (noted && !noted.deleted)))) &&
          !(noted?.deleted && told.has(`${entry.doc.id} ${noted.rev}`));
        const isStillIn = (kind, x) =>
          entries().some(
            (y) => y !== entry && partsOf(y.doc)[kind].includes(x),
          );
        // A version whose name was cleared, be it on another device, goes: what
        // only it has isn't brought back.
        const file = rules.withLaterNames(entry, [...d.t.values()]);
        const comes = withoutCleared(file);
        for (const [kind, list] of Object.entries(partsOf(comes)))
          for (const x of list) {
            const stands = never && gaveUp.get(x) !== name;
            // It has another name elsewhere: to that device this is the old one.
            const isRenamed =
              kind === "titles" &&
              devices.some(
                (y) =>
                  y !== d &&
                  y.w.docs.some((z) => z.id === comes.id && z.title !== x),
              );
            if (isRenamed) {
              inTrash.titles.delete(x);
              continue;
            }
            if (stands && isStillIn(kind, x)) continue;
            if (inTrash[kind].delete(x) && !stands) need[kind].add(x);
          }
        for (const x of (older ? devices : [d]).flatMap((y) => [
          ...y.t.values(),
        ]))
          if (x !== entry && x.doc.id === entry.doc.id) {
            leaveInTrash(x.doc, [comes], name);
            // It gives way on every other device too.
            const page = paragraphs(comes.markdown);
            for (const t of without(paragraphs(x.doc.markdown), page))
              replaced.add(t);
          }
        for (const key of namedIn(file))
          if (cleared.has(key)) {
            need.named.delete(key);
            inTrash.named.delete(key);
          }
        d.w = rules.withFileBack(d.w, file, rules.makeDoc).workspace;
        beside.delete(entry.doc.id);
        homes.delete(entry.doc.id);
        save("w");
        // A deletion the notes never heard of, before it was taken back, can't
        // be told from none: the file may go with another device's.
        if (
          !hearsLate ||
          (noted?.deleted && !d.s.expecting && !d.s.sent.has(entry.doc.id))
        )
          d.back.add(entry.doc.id);
        d.onlyInTrash.delete(entry.doc.id);
        d.t = new Map(d.t);
        d.t.delete(entry.id);
        save("t");
        settle(true);
      },
      /** The writer throws an entry of Trash away. */
      emptyTrash() {
        const entry = pick([...d.t.values()]);
        if (!entry) return;
        throwAway(entry);
        save("t");
      },
      /** An entry is brought back while its file is there: as a file beside it,
       *  unless that has all of it. */
      bringBackBeside() {
        const entry = pick(
          [...d.t.values()].filter(({ doc }) =>
            d.w.docs.some((x) => x.id === doc.id),
          ),
        );
        if (!entry) return;
        if (!rules.inWriting(d.w.docs, entry)) {
          const { workspace, doc } = rules.withFileBack(
            d.w,
            entry.doc,
            rules.makeDoc,
            entry.id,
          );
          for (const [kind, list] of Object.entries(partsOf(doc)))
            for (const x of list)
              // Its name may be the other one's still: then it gets a number.
              if (kind !== "titles") need[kind].add(x);
          onlyInVersions(doc);
          for (const v of doc.revisions ?? [])
            if (v.name) names.set(rules.versionKey(doc.id, v.id), v.name);
          // It was there before, was deleted, and its entry is still listed.
          for (const x of d.t.values())
            if (x.doc.id === doc.id) leaveInTrash(x.doc, [doc], name);
          d.w = workspace;
          save("w");
        }
        d.t = new Map(d.t);
        d.t.delete(entry.id);
        for (const [kind, list] of Object.entries(partsOf(entry.doc)))
          for (const x of list)
            if (!entries().some((y) => partsOf(y.doc)[kind].includes(x)))
              inTrash[kind].delete(x);
        save("t");
      },
      /** A file or a version goes by itself, once the server has it. Not with
       *  a dishonest one, which may have shown others something else. Nor where
       *  the notes go by Trash: an older entry there would count as its
       *  deletion. */
      vanish() {
        if (isDishonest || hearsLate) return;
        // Nor while the server may have lost it, and this device not know.
        if (d.s.restored !== restored) return;
        const settled = (x) => {
          const common = d.s.files.get(x.id);
          return (
            common &&
            !common.deleted &&
            rules.unchanged(rules.fileUnit(x, common, name), common) &&
            (x.revisions ?? []).every((v) => !v.name || known(x, v))
          );
        };
        const known = (x, v) => {
          const key = rules.versionKey(x.id, v.id);
          return (
            rowOf(key)?.unit.revision?.name &&
            d.s.versions.get(key)?.print === rules.versionFingerprint(v)
          );
        };
        const doc = pick(d.w.docs);
        const version = pick(
          doc.revisions?.filter((v) => v.name && known(doc, v)) ?? [],
        );
        if (version && chance(0.5)) {
          d.gone.add(rules.versionKey(doc.id, version.id));
          change(doc.id, (x) => ({
            ...x,
            revisions: x.revisions.filter((v) => v !== version),
          }));
        } else if (settled(doc)) {
          for (const key of namedIn(doc)) d.gone.add(key);
          d.gone.add(rules.fileKey(doc.id));
          forgetUnsent(doc);
          setDocs(d.w.docs.filter((x) => x !== doc));
        }
      },
    };
    /** Where it isn't clear which folder is which, one made elsewhere in it
     *  may end up without the others: its files went to several places or were
     *  deleted, or it has the old name of another one, or another one has its. */
    const forgetUnclear = () => {
      if (!d.s.list) return;
      const { unit } = d.s.list;
      const known = rules.pathsIn(rules.readList(unit));
      const names = new Set([...known.values()].map((x) => x.toLowerCase()));
      const all = rules.allFolders(d.w);
      for (const [id, path] of known) {
        const files = unit.places.filter((x) => x[1] === id).map(([x]) => x);
        const now = new Set(
          d.w.docs.filter((x) => files.includes(x.id)).map((x) => x.folder),
        );
        if (now.has(path)) continue;
        const [first] = now;
        if (
          first &&
          now.size === 1 &&
          !names.has(first.toLowerCase()) &&
          !all.includes(path)
        )
          continue;
        for (const x of files) beside.delete(x);
        // All that was in it left: any folder unknown so far may be it.
        const isLost = !all.includes(path) && [...now].every((x) => !x);
        for (const x of d.w.docs)
          if (
            now.has(x.folder) ||
            (isLost && x.folder && !names.has(x.folder.toLowerCase()))
          )
            beside.delete(x.id);
      }
    };
    /** Nobody knows the place of a file that goes before the list was sent, nor
     *  does a device that has the file and wasn't told: there it stays where it
     *  is, if it was changed. */
    const forgetUnsent = ({ id }) => {
      const has = (x) => x === d || x.w.docs.some((doc) => doc.id === id);
      const knows = (x) => x.s.list?.unit.places.some(([file]) => file === id);
      if (devices.some((x) => has(x) && !knows(x))) beside.delete(id);
    };
    const ownTarget = (w) =>
      w.goals?.targets?.find((t) => t.id === `of ${name}`)?.words;
    d.checkOwn = () => {
      const is = ownTarget(d.w);
      // A restored server's settings stand.
      if (is !== d.own && !restored && !isHalfTaken)
        lost.push(`the target of ${name} is ${is}, not ${d.own}`);
    };
    /** Given to the history, as the app does. */
    const spare = () =>
      rules.setSparedVersions([
        ...rules.sparedVersions(d.s, clock + skew, keepDays(d.w)),
        // Until a round has noted that its name was cleared.
        ...(hearsLate ? rules.namedThere(d.s) : []),
      ]);
    /** The automatic versions are thinned out, or there is no room for them. */
    const thin = () => {
      spare();
      const isFull = thinning() < 0.3;
      setDocs(
        d.w.docs.map((x) => {
          if (!x.revisions) return x;
          const { revisions } = x;
          return {
            ...x,
            revisions: isFull
              ? rules.limitRevisions(revisions, 1)
              : rules.pruneRevisions(revisions, clock + skew, keepDays(d.w)),
          };
        }),
      );
    };
    /** When this device learned that a version lost its name, and its text. */
    const learned = new Map();
    let before = [];
    /** Such a version is there, whole, for as long as it was promised. */
    const checkSpared = () => {
      const all = (docs) =>
        new Map(
          docs.flatMap((x) =>
            (x.revisions ?? []).map((v) => [rules.versionKey(x.id, v.id), v]),
          ),
        );
      const [had, has] = [before, d.w.docs].map(all);
      // One with a name goes only with its file, or by the writer.
      const ids = new Set(d.w.docs.map((x) => x.id));
      for (const [key, v] of had)
        if (
          v.name &&
          !has.has(key) &&
          ids.has(rules.readVersionKey(key)[0]) &&
          !d.gone.has(key) &&
          !d.onlyHere.has(key)
        )
          lost.push(`named ${key} vanished on ${name}`);
      for (const [key, v] of has)
        if (v.name) learned.delete(key);
        else if (had.get(key)?.name && !d.onlyHere.has(key))
          learned.set(key, { at: clock, markdown: v.markdown });
      for (const [key, { at, markdown }] of learned) {
        const [id] = rules.readVersionKey(key);
        if (!ids.has(id)) continue;
        if (has.get(key)?.markdown === markdown) continue;
        // The name was cleared while a batch was under way that says the same:
        // the server had let go of the text, or another device had cleared it,
        // and the 30 days count from the batch.
        const { versions, cleared: told } = d.s;
        const since = told.get(key);
        const isOver = since
          ? clock - Date.parse(since) > 29 * DAY
          : versions.get(key)?.print === "";
        // What came back from Trash may be older than the version.
        const wasHere = before.some((x) => x.id === id);
        const isEarly = clock - at < Math.max(30, keepDays(d.w)) * DAY;
        if (wasHere && isEarly && !(hearsLate && isOver))
          lost.push(`${key} was thinned out`);
        learned.delete(key);
      }
      before = d.w.docs;
      d.onlyHere.clear();
    };
    /** Without the version from before a link changed, thinned out, dropped
     *  for lack of room, or never made as one with a name had the text, nobody
     *  knows when that was written. */
    const forgetWhen = () => {
      for (const { id, markdown, updated, revisions = [] } of saved.w.docs) {
        const text = words(markdown);
        const followed = d.followed.get(id);
        const isBefore = (v) =>
          !v.name &&
          words(v.markdown) === text &&
          Date.parse(v.at) <= followed.at &&
          Date.parse(v.captured ?? v.at) >= Date.parse(updated);
        // Unless it was in common.
        const common = words(d.s.files.get(id)?.markdown ?? "");
        if (
          followed?.text === text &&
          common !== text &&
          !revisions.some(isBefore)
        )
          unclear(id, Date.parse(updated));
      }
    };
    const act = (what) => {
      if (thinning() < 0.2) {
        thin();
        saveWriting();
        checkSpared();
      }
      const copy = (x) =>
        Object.fromEntries(Object.entries(x).map(([k, v]) => [k, new Set(v)]));
      const before = [copy(need), copy(inTrash)];
      const [oldFolders, oldBeside] = [[...folders], [...beside]];
      const [oldLatest, oldReplaced] = [[...latest], [...replaced]];
      const oldGaveUp = [...gaveUp];
      const oldNames = [...names];
      spare();
      try {
        writer[what]();
        if (/move|Folder|vanish/.test(what)) forgetUnclear();
        save("w");
        if (what === "setting") d.own = ownTarget(saved.w);
      } catch (e) {
        if (what === "setting") d.own = ownTarget(saved.w);
        // It stopped before this was stored: it was never written.
        if (saved.w !== d.w) {
          Object.assign(need, before[0]);
          Object.assign(inTrash, before[1]);
          folders.clear();
          for (const x of oldFolders) folders.add(x);
          beside.clear();
          for (const [x, group] of oldBeside) beside.set(x, group);
          names.clear();
          for (const [key, title] of oldNames) names.set(key, title);
          replaced.clear();
          for (const x of oldReplaced) replaced.add(x);
          gaveUp.clear();
          for (const [x, on] of oldGaveUp) gaveUp.set(x, on);
          latest.clear();
          for (const [x, last] of oldLatest) latest.set(x, last);
          // Of a folder's files some may be gone all the same.
          for (const { doc } of d.t.values())
            if (
              d.onlyInTrash.has(doc.id) &&
              !saved.w.docs.some((x) => x.id === doc.id)
            )
              leaveHere(doc);
        }
        throw e;
      } finally {
        // Also if it stopped midway: the thinning before it stands.
        forgetWhen();
      }
    };
    d.write = () => {
      if (isAsked && answering() < 0.1) return act("removeFolder");
      if (rarely && chance(0.4)) return act(pick(rarely));
      if (often && chance(0.85)) return act(pick(often));
      if (chance(0.3))
        return act(
          pick([
            "moveFile",
            "moveFile",
            "addFolder",
            "addFolder",
            "moveFolder",
            "moveFolder",
            "deleteFolder",
            "markScroll",
            "reorder",
            "setting",
            "setting",
          ]),
        );
      const r = random();
      act(
        r < 0.09
          ? "create"
          : r < 0.29
            ? r < 0.12
              ? "restore"
              : r < 0.15
                ? "choose"
                : "write"
            : r < 0.38
              ? "rename"
              : r < 0.53
                ? "comment"
                : r < 0.57
                  ? "uncomment"
                  : r < 0.65
                    ? "nameVersion"
                    : r < 0.7
                      ? "renameVersion"
                      : r < 0.77
                        ? "clearVersion"
                        : r < 0.9
                          ? "remove"
                          : r < 0.97
                            ? "bringBack"
                            : "vanish",
      );
    };

    /** Trash is safe, but no place for what another device never saw. */
    const checkDeletions = (next, trash) => {
      const unseen = (doc) =>
        !!doc.markdown &&
        (!arrived.has(words(doc.markdown)) ||
          !!doc.revisions?.some(
            (v) => v.name && !rowOf(rules.versionKey(doc.id, v.id)),
          ));
      for (const doc of d.w.docs)
        if (!next.some((x) => x.id === doc.id) && unseen(doc))
          lost.push(`${doc.markdown} went to Trash, never sent`);
      for (const { id } of d.w.docs)
        if (
          !isTwisted &&
          !next.some((x) => x.id === id) &&
          rowOf(rules.fileKey(id)).epoch !== restored
        )
          lost.push(`${id} went for a deletion from before the restore`);
      for (const id of d.back)
        if (!next.some((x) => x.id === id)) {
          lost.push(`${id} was brought back, and went again`);
          d.back.delete(id);
        }
      for (const [id, upTo] of d.wanted) {
        // It was back meanwhile, and deleted once more.
        if (rowOf(rules.fileKey(id)).seq > upTo) d.wanted.delete(id);
        else if (
          d.w.docs.some((x) => x.id === id) &&
          !next.some((x) => x.id === id)
        )
          lost.push(`${id} was wanted back, and went`);
      }
      // And whole: with every version, comment and the title.
      const isSame = (x, y) =>
        x.id === y.id &&
        JSON.stringify(partsOf(x)) === JSON.stringify(partsOf(y));
      for (const doc of d.w.docs)
        if (
          !rules.isUntouched(doc) &&
          !next.some((x) => x.id === doc.id) &&
          !trash.some((x) => isSame(x.doc, doc))
        )
          lost.push(`${doc.title} isn't in Trash as it was`);
      for (const { id } of d.w.docs) d.gone.delete(rules.fileKey(id));
      for (const doc of next) {
        // Only one that was deleted comes back with what Trash has.
        if (
          d.w.docs.some((x) => x.id === doc.id) ||
          d.gone.has(rules.fileKey(doc.id))
        )
          continue;
        const kept = trashed(doc.id);
        // A version of the file may bring it, a page later.
        const brought = [
          ...[...rows.values()].flatMap(({ unit }) =>
            unit.kind === "version" && unit.file === doc.id
              ? [unit.revision]
              : [],
          ),
          doc,
          ...(doc.revisions ?? []),
        ].flatMap((x) => paragraphs(x.markdown));
        if (
          kept &&
          !d.onlyInTrash.has(doc.id) &&
          !arrived.has(words(kept.markdown)) &&
          without(paragraphs(kept.markdown), brought).length
        )
          lost.push(`${kept.markdown} stayed in Trash, never sent`);
      }
    };
    /** Where each device only wrote other words in place of some paragraphs,
     *  and none of them the same, all of it is on the page. */
    const checkMerges = (incoming, next) => {
      for (const { unit, rev } of incoming) {
        if (unit.kind !== "file") continue;
        const { id } = unit.file;
        const noted = d.s.files.get(id);
        const doc = d.w.docs.find((x) => x.id === id);
        if (!doc || !noted || noted.deleted || rev <= noted.rev) continue;
        if (d.s.sent.get(id)?.length || unit.file.back || noted.back) continue;
        if (!unit.file.sends.includes(noted.sends.at(-1))) continue;
        const [was, here, there] = [noted, doc, unit.file].map((x) =>
          paragraphs(x.markdown),
        );
        if (here.length !== was.length || there.length !== was.length) continue;
        const wanted = was.map((x, i) =>
          here[i] === x ? there[i] : there[i] === x ? here[i] : undefined,
        );
        if (wanted.includes(undefined)) continue;
        // Moved ones are for the tests of merging, and links that followed
        // next to other words are a choice.
        const raw = noted.markdown.split("\n\n");
        const isInPlace = (x) =>
          x.markdown
            .split("\n\n")
            .every((y, i) => y === raw[i] || !was.includes(words(y)));
        if (!isInPlace(doc) || !isInPlace(unit.file)) continue;
        const is = next.find((x) => x.id === id);
        if (words(is?.markdown ?? "") !== wanted.join("\n\n"))
          lost.push(`${id} wasn't put together`);
      }
    };
    /** A file goes if whoever deleted it knew all that was sent from here, and
     *  not with a named version that came to the server only after that. */
    const checkKnown = (incoming, next) => {
      for (const { unit, rev, listed } of incoming) {
        if (unit.kind !== "deleted" || d.back.has(unit.file) || isTwisted)
          continue;
        // What came before it is known only from the list.
        if (listed?.rev !== rev) continue;
        const { is, upTo } = d.s.answered ?? {};
        if (is === "back" && listed.seq <= upTo) continue;
        const doc = d.w.docs.find((x) => x.id === unit.file);
        if (!doc) continue;
        const printOf = (v) =>
          `${rules.versionKey(doc.id, v.id)} ${rules.versionFingerprint(v)}`;
        const wasNamed = (doc.revisions ?? []).filter((v) => v.name);
        if (!next.some((x) => x.id === doc.id)) {
          for (const v of wasNamed)
            if (tookAt.get(printOf(v)) > listed.seq)
              lost.push(`${v.name} went to Trash, sent after the deletion`);
          continue;
        }
        const noted = d.s.files.get(doc.id);
        // Once it was brought back, only what was sent since counts.
        const sent = (d.s.sent.get(doc.id) ?? []).filter(
          (x) => !noted?.deleted || x.back === noted.rev,
        );
        const last = [noted, ...sent].findLast(
          (x) => x?.comments && unit.deletion.sends.includes(x.sends.at(-1)),
        );
        const isKnown =
          last && rules.unwritten(rules.fileUnit(doc, last, name), last);
        // One that was changed or thrown away since, or that this device only
        // knows to be there, may keep the file.
        const isNamed = (v) => {
          const key = rules.versionKey(doc.id, v.id);
          const row = rowOf(key);
          return (
            !!row?.unit.revision &&
            !isLost(row) &&
            row.seq < listed.seq &&
            printOf(v) ===
              `${key} ${rules.versionFingerprint(row.unit.revision)}` &&
            d.s.versions.get(key)?.print !== ""
          );
        };
        if (isKnown && wasNamed.every(isNamed))
          lost.push(`${doc.id} came back, though all of it was known`);
      }
    };
    /** Files with a version that another device sent, and this one learned of
     *  once the file was gone here. */
    const news = new Set();
    /** What the writer deleted here stays deleted, unless another device sent
     *  or brought it back since, or a version of it. */
    const checkDeleted = (incoming, next) => {
      for (const { unit } of incoming) {
        if (!/^(version|cleared)$/.test(unit.kind)) continue;
        const key = rules.unitKey(unit);
        const known = d.s.versions.get(key);
        const isAsKnown =
          unit.revision &&
          known?.print === rules.versionFingerprint(unit.revision);
        if (
          known
            ? !isAsKnown && madeBy.get(unit) !== name
            : !d.s.sentVersions.has(key)
        )
          news.add(unit.file);
      }
      for (const { unit } of isTwisted ? [] : incoming) {
        if (unit.kind !== "file") continue;
        const { id } = unit.file;
        const noted = d.s.files.get(id);
        const isHere = (docs) => docs.some((x) => x.id === id);
        if (!d.s.deleting.has(id) || !noted || noted.deleted) continue;
        if (isHere(d.w.docs) || !isHere(next)) continue;
        const { revisions = [] } = trashed(id) ?? {};
        const prints = new Map(
          revisions.map((v) => [v.id, rules.versionFingerprint(v)]),
        );
        const isAsHere = [...rows.values()].every(
          ({ unit: { kind, file, revision: v } }) =>
            kind !== "version" ||
            file !== id ||
            !v.name ||
            prints.get(v.id) === rules.versionFingerprint(v),
        );
        const own = [noted, ...(d.s.sent.get(id) ?? [])];
        const isSentThere =
          news.has(id) ||
          unit.file.back !== noted.back ||
          !own.some((x) => x.sends.includes(unit.file.sends.at(-1)));
        if (isAsHere && !isSentThere && rules.unwritten(unit.file, noted))
          lost.push(`${id} was deleted on ${name}, and came back`);
      }
    };
    const trashed = (id) =>
      [...d.t.values()].filter((x) => x.doc.id === id).at(-1)?.doc;
    /** The writer is asked: the notes have the choices of `list`. */
    const checkAsked = (id, list) => {
      const said = ({ stands, other, choices }) =>
        JSON.stringify([stands, other, choices]);
      const noted = (d.s.clashes.get(id) ?? []).map(said);
      if (!list.every((x) => noted.includes(said(x))))
        lost.push(`nobody is asked what ${id} should say`);
    };
    const batch = (incoming) => {
      for (const { unit } of incoming)
        if (unit.kind === "deleted") deletedWithout(unit.file);
      const keys = new Map(
        rules.versionsKnown(d.w.docs, d.s).map((key) => [idOf(key), key]),
      );
      const plan = rules.planBatch({
        batch: `batch ${++batches}`,
        workspace: d.w,
        progress: d.s,
        incoming,
        keyOf: (id) => keys.get(id),
        trashed,
        device: name,
        now: now(),
        nameOf: (kept) =>
          kept.why === "original text"
            ? { name: "Original" }
            : {
                name: `From ${kept.device}`,
                description: "Changed on both devices",
              },
        isKept: () => true,
        blank: () => blankDoc({}),
        hasSettings: true,
        hasChoices,
      });
      checkMerges(incoming, plan.workspace.docs);
      if (
        !d.s.settings &&
        d.w.docs.some((x) => x.revisions?.some((v) => !v.name)) &&
        keepDays(plan.workspace) < keepDays(d.w)
      )
        lost.push(`versions on ${name} would go earlier`);
      const { clashes: asks = [] } = plan.progress.expecting ?? {};
      for (const [id, list] of asks) {
        const doc = plan.workspace.docs.find((x) => x.id === id);
        const page = paragraphs(doc?.markdown);
        for (const { stands, other, choices } of list) {
          if (!hasChoices) {
            // The later text is on the page as it was written.
            const kept = doc?.revisions?.find((x) => x.id === stands.version);
            if (choices) lost.push(`${id} has a choice nobody can answer`);
            else if (doc && words(kept?.markdown ?? "") !== words(doc.markdown))
              lost.push(`${id} was put together, with a choice left`);
          }
          const v = doc?.revisions?.find((x) => x.id === other.version);
          const gave = choices
            ? choices.flatMap((x) => paragraphs(x.other))
            : paragraphs(v?.markdown);
          for (const x of without(gave, page)) replaced.add(x);
        }
      }
      checkDeletions(plan.workspace.docs, plan.trash);
      checkKnown(incoming, plan.workspace.docs);
      checkDeleted(incoming, plan.workspace.docs);
      for (const { unit } of incoming)
        if (unit.kind === "file") {
          d.back.delete(unit.file.id);
          d.wanted.delete(unit.file.id);
        }
      if (plan.trash.length) {
        d.t = new Map(d.t);
        for (const entry of plan.trash) d.t.set(entry.id, entry);
        save("t");
      }
      d.s = plan.progress;
      save("s");
      if (d.crashing && chance(0.05)) {
        // Another window saved first: this is dropped and worked out again.
        settle();
        act("write");
        return batch(incoming);
      }
      let isLate = false;
      const finish = () => {
        // The round ended with that: the next one has to ask.
        if (isLate) return settle();
        d.s = rules.finish(d.s, d.w.docs);
        save("s");
      };
      if (off === "the writing is saved before the notes say so") finish();
      const had = new Set(d.w.docs.flatMap(namedIn));
      d.w = plan.workspace;
      unsaved = plan.progress.expecting.batch;
      try {
        // No room at first: it is saved with what the writer does next.
        if (d.crashing && isFull && waiting() < 0.2) {
          isLate = true;
          if (off === "a batch saved with what was typed on it is known too")
            unsaved = undefined;
          act("write");
        }
        save("w");
      } finally {
        // From now on a copy the rules made is to be kept like any version.
        if (saved.w === d.w)
          for (const key of d.w.docs.flatMap(namedIn))
            if (!had.has(key) && !cleared.has(key)) need.named.add(key);
      }
      // The writer goes on before the notes are stored.
      if (d.crashing && chance(0.35))
        act(
          pick([
            "write",
            "rename",
            "comment",
            "uncomment",
            "nameVersion",
            "clearVersion",
            "remove",
            "moveFile",
            "moveFolder",
            "setting",
          ]),
        );
      if (off !== "the writing is saved before the notes say so") finish();
      for (const [id, list] of asks)
        if (d.w.docs.some((x) => x.id === id)) checkAsked(id, list);
    };
    /** Nothing is left to send: then nothing that is here may have been sent
     *  without its fate being known. The server could have it otherwise. */
    const checkSettled = () => {
      const { sent, sentVersions, sentLists, versions } = d.s;
      if (sentLists.length) lost.push("the list may be another one there");
      for (const { id, revisions = [] } of d.w.docs) {
        if (sent.has(id)) lost.push(`${id} may be otherwise there`);
        for (const v of revisions) {
          const key = rules.versionKey(id, v.id);
          const known = versions.get(key);
          // One with a name that has to be asked for first isn't sent.
          if (sentVersions.has(key) && !(known?.named && !known.print))
            lost.push(`${key} may be otherwise there`);
        }
      }
    };
    /** What the server refused to replace; null if nothing was to be sent. */
    const send = () => {
      const limit = chance(0.5) ? 1 + Math.floor(random() * 3) : undefined;
      const plan = rules.planSends(d.w, d.s, name, () => fresh("s"), {
        limit,
        hasSettings: true,
      });
      if (plan.progress !== d.s) {
        d.s = plan.progress;
        save("s");
      }
      if (!plan.sends.length) checkSettled();
      const refused = new Map();
      for (const out of plan.sends) {
        if (d.crashing && chance(0.1)) return null;
        // Another device takes in the files before it can know their folders.
        if (isAsked && out.unit.kind === "list" && answering() < 0.4)
          for (const other of nested ? [] : devices.filter((x) => x !== d)) {
            nested = true;
            other.attempt(other.sync);
            nested = false;
          }
        if (d.crashing && chance(0.03)) {
          late.push([out, name, restored]);
          throw new Crash();
        }
        // More versions than one request can name: some before.
        const key = rules.unitKey(out.unit);
        const named = out.versions?.splice(2) ?? [];
        if (named.length) {
          server.ask(d);
          server.name(key, named.map(idOf));
          stop();
          d.s = rules.filed(d.s, named);
        }
        server.ask(d);
        let { rev, newer } = server.put(out, name);
        // Sent once more, over what is missing there.
        if (newer && isLost(rowOf(key)))
          ({ rev } = server.put({ ...out, base: newer }, name));
        if (rev) newer = undefined;
        if (newer && !/^(deleted|cleared)$/.test(out.unit.kind)) {
          // Whether it is this device's own, whose answer got lost.
          const { unit } = server.get(idOf(key));
          const isOurs = madeBy.get(unit) === name;
          const says = rules.isOwnSend(d.s, unit);
          // Two devices may have made the same version or setting.
          if (says && !isOurs && /^(file|list)$/.test(unit.kind))
            lost.push(`${key} isn't from ${name}`);
          if (says && chance(0.5)) {
            d.s = rules.accepted(d.s, { unit, base: 0 }, newer);
            save("s");
            continue;
          }
        }
        stop(); // The answer gets lost.
        if (rev) d.s = rules.accepted(d.s, out, rev);
        else refused.set(key, newer);
        if (chance(0.3)) save("s");
      }
      save("s");
      return plan.sends.length ? refused : null;
    };
    /** The writer answers what becomes of the files here that others deleted,
     *  as far as the list goes now. */
    const answer = () => {
      const gone = [...rows.values()].filter(
        ({ unit, seq }) =>
          unit.kind === "deleted" &&
          seq > d.s.cursor &&
          d.w.docs.some((x) => x.id === unit.file),
      );
      if (d.s.answered || !gone.length || answering() < 0.4) return;
      const upTo = Math.max(...gone.map(({ seq }) => seq));
      const is = answering() < 0.5 ? "back" : "delete";
      d.s = { ...d.s, answered: { upTo, is } };
      try {
        save("s");
      } finally {
        if (saved.s === d.s && is === "back")
          for (const { unit } of gone) d.wanted.set(unit.file, upTo);
      }
    };
    d.sync = () => {
      let newer = new Map();
      const fetchMissing = () => {
        if (hearsLate) settle();
        const asked = rules.missing(d.w.docs, d.s, newer);
        if (asked.length) server.ask(d);
        if (asked.length) batch(asked.map((key) => server.get(idOf(key))));
      };
      /** Another device syncs in between. */
      const letOther = (p) => {
        if (!d.crashing || nested || !chance(p)) return;
        nested = true;
        const other = pick(devices.filter((x) => x !== d));
        other.attempt(other.sync);
        nested = false;
      };
      for (let i = 0; i < 40; i++) {
        settle();
        if (d.s.restored !== restored) {
          const asks = d.s.clashes;
          // A name cleared just before its file was deleted, or of a text that
          // the server had let go of: nobody can tell any more that the server
          // had one. It comes back with its name, if it has it now.
          const here = new Set(d.w.docs.map((x) => x.id));
          for (const key of hearsLate ? learned.keys() : [])
            if (
              !here.has(rules.readVersionKey(key)[0]) ||
              (d.s.versions.get(key)?.print === "" && !d.s.cleared.has(key))
            )
              learned.delete(key);
          d.s = hearsLate
            ? rules.notesAfterRestore(
                ...[d.s, d.w.docs, allInTrash(), restored, now()],
              )
            : rules.afterRestore(d.s, restored, now());
          for (const [id, list] of asks) checkAsked(id, list);
          // With nothing in common, folders are the same only by their names,
          // and which text is the later one is told by its date alone: the
          // clocks are up to half an hour off. Also if it stops once the notes
          // are stored.
          beside.clear();
          const ids = devices.flatMap((x) => x.w.docs.map(({ id }) => id));
          for (const id of [...latest.keys(), ...ids])
            unclear(id, clock + 31 * 60_000);
          save("s");
        }
        if (!newer.size && chance(0.5)) fetchMissing();
        const list = [...rows.values()].filter((r) => r.seq > d.s.cursor);
        for (const row of isDishonest ? list : []) {
          const id = row.unit.file?.id ?? row.unit.file;
          const known = d.s.files.get(id)?.rev ?? 0;
          const shown = refused.find(
            (x) =>
              x.key === row.key &&
              x.by !== name &&
              x.rev > known &&
              x.rev <= row.rev,
          );
          if (!shown || chance(0.2)) continue;
          isTwisted = true;
          // So others know what was brought back there, and may delete it.
          devices.find((x) => x.name === shown.by).back.delete(id);
          if (shown.unit.kind === "file") {
            const { markdown } = shown.unit.file;
            arrived.add(words(markdown));
            // What the writer put back here is now nothing they changed: it may
            // give way, and is an automatic version then.
            const page = d.w.docs.find((x) => x.id === id)?.markdown ?? "";
            const noted = d.s.files.get(id)?.markdown ?? "";
            if (words(page) === words(markdown) && words(noted) !== words(page))
              for (const x of paragraphs(page)) drop("texts", x);
          }
          batch([shown]);
        }
        const size = 1 + Math.floor(random() * 5);
        for (;;) {
          server.ask(d);
          if (hearsLate) settle();
          const page = server.list(d.s.cursor, size);
          if (!page.length) break;
          if (isAsked) answer();
          letOther(0.1);
          server.ask(d);
          batch(
            page.map(({ id, rev, seq, unit, isEmptied }) => {
              const { key } = rows.get(id);
              const [file] = key.startsWith("[") ? JSON.parse(key) : [];
              const doc = d.w.docs.find((x) => x.id === file);
              const isSkipped =
                isLost(rows.get(id)) ||
                (skips &&
                  (!isEmptied || takesEmptied) &&
                  rules.isKnown(d.s, key, rev, doc));
              return {
                ...(isSkipped
                  ? { unit: { kind: "skipped", key }, rev }
                  : unit
                    ? { unit, rev }
                    : server.get(id)),
                listed: { rev, seq },
              };
            }),
          );
        }
        fetchMissing();
        letOther(0.4);
        if (hearsLate) settle();
        if (d.crashing && chance(0.2)) return;
        const answers = send();
        if (
          !answers &&
          !server.list(d.s.cursor).length &&
          !rules.missing(d.w.docs, d.s).length
        )
          return;
        newer = answers ?? new Map();
      }
      throw Error("a round without an end");
    };
    /** Trash is emptied after 30 days, or later. What was in it is given up,
     *  unless its file came back here and should have it. */
    d.expire = () => {
      for (const entry of d.t.values()) {
        if (clock - entry.deletedAt <= 30 * DAY || chance(0.7)) continue;
        // The clocks are up to half an hour off.
        if (clock - since.get(entry) < 30 * DAY - 31 * 60_000)
          lost.push(`${entry.doc.id} left Trash early`);
        throwAway(entry);
      }
      saved.t = d.t;
    };
    d.restore = (docs) => {
      setDocs(docs);
      save("w");
    };
    d.attempt = (what) => {
      d.crashing = true;
      try {
        what();
      } catch (e) {
        // Nothing was stopped: what it noted so far is stored with the next.
        if (e instanceof Restored) return;
        if (!(e instanceof Crash)) throw e;
        Object.assign(d, saved);
        unsaved = undefined;
        if (d.s.expecting?.settings) isHalfTaken = true;
        // The list may be in the writing, or on the server, but not in the
        // notes. A folder renamed elsewhere by the time it is taken in again
        // can't be told from a new one: then there are two.
        if (d.s.expecting?.list || d.s.sentLists.length)
          for (const doc of d.w.docs) beside.delete(doc.id);
        d.crashing = false;
        settle(true);
        if (takesBack) {
          act("takeBack");
          save("w");
        }
        // What the writer does first may look like the end of the batch.
        if (hearsLate && d.s.expecting && answering() < 0.5) {
          act("bringBack");
          act("write");
        }
      } finally {
        d.crashing = false;
      }
    };
    return d;
  }

  if (run % 3 === 0 || often) {
    // One backup on each device, written in since on some.
    const doc = blankDoc({ title: "Backup", markdown: "text 0" });
    theFile = doc.id;
    for (const d of devices) d.restore([doc]);
    need.texts.add("text 0");
    latest.set(doc.id, { text: "text 0", at: START });
  }
  // In some runs one device isn't opened for most of the time.
  const away = chance(0.3) ? pick(devices) : undefined;
  const steps = often ? 12 + Math.floor(random() * 20) : 50;
  for (let step = 0; step < steps; step++) {
    // In some runs the devices are used side by side.
    clock += Math.floor(random() * (run % 5 ? 80 : 6)) * 60_000;
    if (chance(0.05)) clock += 31 * DAY;
    server.clean();
    if (chance(0.02)) range++;
    if (chance(0.02)) setUnknown();
    if (chance(0.01)) server.restore();
    while (goesBack && restoring() < 0.1) server.restore();
    while (late.length && chance(0.3)) deliver(late.shift());
    for (const d of devices) d.expire();
    const d = pick(
      step > 10 && step < 42 ? devices.filter((x) => x !== away) : devices,
    );
    d.attempt(chance(0.6) ? d.write : d.sync);
  }
  for (const x of late) deliver(x);
  isOver = true;
  for (let i = 0; i < 6; i++) for (const d of devices) d.sync();

  /** Files whose place no list tells: the one device that knew it deleted them
   *  before it could. All show them at the top level, in an order of their
   *  own. */
  const placed = new Map(devices[0].s.list?.unit.places);
  // Nor does a restored server know an order that wasn't chosen by hand.
  const ordered = new Set(
    devices[0].s.list?.unit.folders.flatMap((x) => x.order),
  );
  // And one that nobody wrote in stays where it is, though the list has it.
  const untouched = new Set(
    devices.flatMap((d) => d.w.docs.filter(rules.isUntouched).map((x) => x.id)),
  );
  const listed = (key) =>
    key.startsWith("/") ||
    (placed.has(key) &&
      (!restored || (ordered.has(key) && !untouched.has(key))));
  const said = (d) =>
    JSON.stringify([
      rules.settingsUnit(rules.settingsHere(d.w, new Map())),
      [...rules.allFolders(d.w), ""].sort().map((path) => [
        path,
        !!d.w.scrollFolders?.includes(path),
        rules
          .treeChildren(d.w, path)
          .map((x) => x.key)
          .filter(listed),
      ]),
      d.w.docs
        .filter((doc) => !rules.isUntouched(doc))
        .map((doc) => {
          const {
            rev: _,
            sends: __,
            back: ___,
            editedOn: ____,
            updated: _____,
            ...file
          } = rules.commonFile(rules.fileUnit(doc, null, ""), 0);
          file.comments.sort((a, b) => (a.id < b.id ? -1 : 1));
          return [
            doc.id,
            doc.folder,
            file,
            (doc.revisions ?? [])
              .filter((v) => v.name)
              .map((v) => [v.id, rules.versionFingerprint(v)])
              .sort(),
          ];
        })
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    ]);
  for (const d of isTwisted ? [] : devices)
    if (said(d) !== said(devices[0])) lost.push(`${d.name} isn't the same`);

  for (const d of devices) d.checkOwn();
  if (rowOf(settingsKey).unit.entries.unknown !== unknown)
    lost.push(`${unknown} is gone`);

  // Folders: sound, none missing, no two files of a name, and what the writer
  // left together is still together.
  const [{ w }] = devices;
  const scope = { workspace: "w", person: "p", device: "d" };
  const written = w.docs.filter((doc) => placed.has(doc.id));
  const { records } = rules.fromV1(
    { ...w, id: "w", sources: [], docs: written },
    scope,
  );
  // Two of a name are left if one was deleted by the device that was to rename
  // it, and another one kept it, or if the server was restored before all
  // had the new name: there, links may mean either.
  const wasDeleted = written.filter(({ id }) => removed.has(id));
  const mayStay = (text) =>
    isTwisted ||
    [...clashing, ...wasDeleted.map((x) => x.title.toLowerCase())].some(
      (title) => `/${text.slice(10).split(": ")[0]}`.endsWith(`/${title}.md`),
    );
  for (const { text } of rules.problems(rules.readMap(records)))
    if (!/^same (exactly|in|folder) |no files$/.test(text) && !mayStay(text))
      lost.push(text);
  const folderNames = new Set(
    rules.allFolders(w).map((path) => path.split("/").at(-1)),
  );
  for (const name of folders)
    if (!folderNames.has(name)) lost.push(`${name} is gone`);
  const together = new Map();
  for (const { id, folder } of w.docs)
    if (homes.has(id) && !folder && !restored)
      lost.push(`${id} came back without its folder`);
  for (const doc of w.docs) {
    const group = beside.get(doc.id);
    if (!group) continue;
    if ((together.get(group) ?? doc.folder) !== doc.folder)
      lost.push(`${doc.id} was moved`);
    together.set(group, doc.folder);
  }
  // What was written last is on the page, not only in a version.
  for (const doc of isTwisted ? [] : w.docs) {
    const last = latest.get(doc.id);
    const page = paragraphs(doc.markdown);
    if (last?.text && !removed.has(doc.id) && !page.includes(last.text))
      lost.push(`${last.text} isn't on the page of ${doc.id}`);
  }
  // So is all that nobody replaced, and that didn't give way to other words. An
  // older entry brought back from Trash may have it only in a version.
  const pages = new Set(w.docs.flatMap((x) => paragraphs(x.markdown)));
  const inFiles = new Set(
    w.docs.filter((x) => !removed.has(x.id)).flatMap((x) => partsOf(x).texts),
  );
  for (const x of isTwisted ? [] : need.texts)
    if (!pages.has(x) && inFiles.has(x) && !replaced.has(x))
      lost.push(`${x} is only in a version`);
  // In Trash is enough only for what is still deleted, or for a device that was
  // told so by a dishonest server.
  const isGone = (d, id) =>
    !isBack(id) || (isTwisted && !d.w.docs.some((x) => x.id === id));
  const docs = devices.flatMap((d) => [
    ...d.w.docs,
    ...[...d.t.values()].map((x) => x.doc).filter((x) => isGone(d, x.id)),
  ]);
  const has = {
    texts: docs.flatMap((doc) => partsOf(doc).texts),
    named: docs.flatMap(namedIn),
    notes: docs.flatMap(notesIn),
    titles: [
      ...docs.map((doc) => doc.title),
      ...devices.flatMap((d) => d.s.titles.map((t) => t.gaveWay)),
    ],
  };
  const given = new Set(
    docs.flatMap((doc) => (doc.revisions ?? []).map((v) => v.name)),
  );
  for (const [key, title] of names) if (given.has(title)) has.named.push(key);
  for (const [kind, list] of Object.entries(has)) {
    for (const x of need[kind])
      if (
        !list.includes(x) &&
        // It gave way, and its version was only promised for a while.
        !(kind === "texts" && replaced.has(x) && inCleared.has(x))
      )
        lost.push(kind === "named" ? `named ${x}` : x);
    // As the writer finds it: listed in Trash.
    const shown = devices.flatMap((d) =>
      [...d.t.values()]
        .filter((entry) => !rules.inWriting(d.w.docs, entry))
        .flatMap(({ doc }) => partsOf(doc)[kind]),
    );
    // Or in the file that was brought back beside the one it was of.
    const isBeside = (key) =>
      kind === "named" &&
      docs.some((doc) =>
        doc.revisions?.some(
          (v) => v.name && v.id === rules.readVersionKey(key)[1],
        ),
      );
    for (const x of inTrash[kind])
      if (!list.includes(x) && !shown.includes(x) && !isBeside(x))
        lost.push(`${x} isn't in Trash any more`);
  }
  return lost;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [runs = 30000, first = 0, off] = process.argv.slice(2);
  const simulate = await simulation(off);
  let bad = 0;
  for (let run = +first; run < +first + +runs; run++) {
    let lost;
    try {
      lost = simulate(run);
    } catch (e) {
      lost = [`it stopped with ${e.stack}`];
    }
    if (!lost.length) continue;
    bad++;
    console.log(`Run ${run}:`, lost.join(", "));
  }
  console.log(
    `${runs} runs: ${bad ? `${bad} bad` : "nothing lost, all devices the same"}`,
  );
  process.exitCode = bad ? 1 : 0;
}
