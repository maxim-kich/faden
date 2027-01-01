// Devices of one writer and a server, for the tests of sync in a writer's words.
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
globalThis.window ??= {};
export const plain = {
  ...(await loadTs("sync/round.ts")),
  ...(await loadTs("sync/format.ts")),
  ...(await loadTs("sync/units.ts")),
  ...(await loadTs("sync/progress.ts")),
  ...(await loadTs("sync/files.ts")),
  ...(await loadTs("sync/merge.ts")),
  ...(await loadTs("welcome.ts")),
  ...(await loadTs("history.ts")),
  ...(await loadTs("core/files.ts")),
  ...(await loadTs("core/sync/sending.ts")),
  ...(await loadTs("core/scrollMarks.ts")),
  ...(await loadTs("treeOrder.ts")),
};

export const at = (minute) =>
  new Date(Date.parse("2026-12-28T14:00:00Z") + minute * 60_000).toISOString();
export const file = (id, markdown, extra = {}) => ({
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
export const named = (id, markdown, name = "Draft", minute = 0) => ({
  id,
  markdown,
  at: at(minute),
  captured: at(minute),
  name,
});

/** A unit as it comes out of a locked item: as JSON, read by the app. */
export function travelled(rules, unit) {
  const { kind } = unit;
  const isContent = /^(file|version|list|settings)$/.test(kind);
  const json = JSON.stringify(isContent ? rules.contentOf(unit) : unit);
  return isContent ? rules.unitOf(kind, JSON.parse(json)) : JSON.parse(json);
}

export function makeServer(rules) {
  const rows = new Map();
  let seq = 0;
  const put = (key, unit, rev) =>
    rows.set(key, { id: `id of ${key}`, unit, rev, seq: ++seq });
  return {
    rows,
    took: [],
    /** Version numbers start here, after it was restored. */
    from: 1,
    /** What it says of an item asked for: the newest version. */
    read(key) {
      const { unit, rev } = rows.get(key);
      return { unit, rev };
    },
    /** The list of changes. What is in them is fetched for each. */
    after: (from) =>
      [...rows]
        .filter(([, r]) => r.seq > from)
        .sort(([, a], [, b]) => a.seq - b.seq)
        .map(([key, { unit, rev, seq }]) => ({
          key,
          isEmptied: unit.kind === "emptied",
          listed: { rev, seq },
        })),
    /** The number it took a send as, or what it has. */
    take({ unit: made, base, versions = [] }) {
      const unit = travelled(rules, made);
      const key = rules.unitKey(unit);
      const had = rows.get(key)?.rev;
      if (had && had !== base) return { newer: had };
      const rev = Math.max(base + 1, this.from);
      put(key, unit, rev);
      for (const x of versions) rows.get(x).file = key;
      this.took.push(
        unit.kind === "file" ? `file ${unit.file.title}` : unit.kind,
      );
      return { rev };
    },
    /** The texts of a deleted file's versions go after 30 days, if whoever
     *  deleted it named them. */
    clean(id) {
      for (const [key, { unit, rev, file, id: ofRow }] of [...rows])
        if (unit.kind === "version" && file === rules.fileKey(id))
          put(key, { kind: "emptied", id: ofRow }, rev);
    },
  };
}

/** A device with its three stores. `stop` names a step to stop at: what comes
 *  after it doesn't happen. */
export function makeDevice(name, server, docs, rules = plain) {
  let sends = 0;
  let batches = 0;
  const w = { docs, folders: [], settings: {}, activeId: docs[0]?.id };
  const d = {
    name,
    rules,
    w,
    s: rules.noProgress(),
    t: [],
    minute: 1,
    isKept: () => true,
    /** How many changes it reads at once. */
    page: Infinity,
    /** How many files it plans to send at once. */
    limit: Infinity,
    leaveOut: undefined,
    /** Whether settings travel: not in the first version. */
    hasSettings: true,
    /** Whether the writer can choose between passages: likewise. */
    hasChoices: true,
    /** The id of the last batch that was stored with the writing. */
    stored: null,
    /** Whether it leaves out what it needn't fetch. */
    skips: false,
    fetched: 0,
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
      d.s = rules.noteCleared(d.s, id, version, at(d.minute));
      const revisions = d.docs[id].revisions.map((v) =>
        v.id === version ? { ...v, name: undefined } : v,
      );
      d.change(id, { revisions });
    },
    /** The history is thinned out, as at the writer's next edit: `days` is how
     *  long versions are kept, `room` how much of them. */
    thin(minute, { days = 30, room = Infinity } = {}) {
      const now = Date.parse(at(minute));
      rules.setSparedVersions(rules.sparedVersions(d.s, now, days));
      for (const { id, revisions = [] } of d.w.docs) {
        const kept = rules.pruneRevisions(revisions, now, days);
        d.change(id, { revisions: rules.limitRevisions(kept, room) });
      }
      rules.setSparedVersions([]);
    },
    delete(id) {
      d.t.push({ id: `trash ${d.t.length}`, deletedAt: 0, doc: d.docs[id] });
      d.s = rules.noteDeletion(d.s, id, at(d.minute));
      d.lose(id);
    },
    make(file) {
      d.w = rules.addFile(d.w, file, file.folder);
    },
    /** Renamed or moved, as the app does it. */
    rename(id, title, folder) {
      const plan = rules.planRename(d.w, id, title, folder);
      assert.ok(plan.ok, plan.error);
      d.w = plan.update(d.w);
    },
    moveFolder(from, to) {
      const plan = rules.planMoveFolder(d.w, from, to);
      assert.ok(plan.ok, plan.error);
      d.w = plan.workspace;
    },
    addFolder(path) {
      const made = rules.addFolder(d.w, "", path);
      assert.ok(made.ok, made.error);
      d.w = made.workspace;
    },
    deleteFolder(path) {
      const gone = rules.deleteFolder(d.w, path);
      assert.ok(gone.ok, gone.error);
      d.w = gone.workspace;
    },
    /** `key`: a file's id, or "/" and a folder's name. */
    reorder(parent, key, index) {
      d.w = { ...d.w, order: rules.placeInOrder(d.w, parent, key, index) };
    },
    /** What the writer sees at the side: folders and files, in their order. */
    tree(parent = "") {
      return rules
        .treeChildren(d.w, parent)
        .flatMap((x) =>
          x.kind === "folder"
            ? [`${x.path}/`, ...d.tree(x.path)]
            : [(parent ? `${parent}/` : "") + x.doc.title],
        );
    },
    /** The writer is asked about all that others deleted by now. */
    answer(is) {
      const upTo = Math.max(...server.after(0).map((x) => x.listed.seq));
      d.s = { ...d.s, answered: { upTo, is } };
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
    /** As at every start: what the last save stored says whether the batch was. */
    settle() {
      const isStored = d.s.expecting?.batch === d.stored;
      d.s = rules.settle(d.s, d.w.docs, isStored);
    },
    round(stop) {
      d.settle();
      const batch = (incoming) => {
        const plan = rules.planBatch({
          batch: `batch ${++batches}`,
          workspace: d.w,
          progress: d.s,
          incoming,
          keyOf: (id) =>
            rules
              .versionsKnown(d.w.docs, d.s)
              .find((key) => id === `id of ${key}`),
          trashed: (id) => d.t.findLast((x) => x.doc.id === id)?.doc,
          device: name,
          now: at(d.minute),
          nameOf: (kept) =>
            kept.why === "original text"
              ? { name: "Original" }
              : {
                  name: `From ${kept.device}`,
                  description: "Changed on both devices",
                },
          isKept: d.isKept,
          blank: () => file("blank", "", { title: "Untitled" }),
          hasSettings: d.hasSettings,
          hasChoices: d.hasChoices,
        });
        for (const entry of plan.trash)
          if (!d.t.some((x) => x.id === entry.id)) d.t.push(entry);
        d.s = plan.progress;
        if (stop === "before the writing is saved") return "stopped";
        d.w = plan.workspace;
        d.stored = d.s.expecting.batch;
        if (stop === "after the writing is saved") return "stopped";
        // The writer does something right then.
        d.onSaved?.();
        d.onSaved = undefined;
        d.s = rules.finish(d.s, d.w.docs);
      };
      let refused = new Map();
      for (let i = 0; i < 9; i++) {
        const news = server.after(d.s.cursor).slice(0, d.page);
        // Another device goes on before what is in them was fetched.
        if (news.length) d.onListed?.();
        if (news.length) d.onListed = undefined;
        const fetched = news.map(({ key, isEmptied, listed }) => {
          const [id] = key.startsWith("[") ? JSON.parse(key) : [];
          const isSkipped =
            d.skips &&
            !isEmptied &&
            rules.isKnown(d.s, key, listed.rev, d.docs[id]);
          d.fetched += isSkipped ? 0 : 1;
          return isSkipped
            ? { unit: { kind: "skipped", key }, rev: listed.rev, listed }
            : { ...server.read(key), listed };
        });
        if (news.length && batch(fetched)) return "stopped";
        const asked = rules.missing(d.w.docs, d.s, refused);
        if (asked.length && batch(asked.map(server.read))) return "stopped";
        refused = new Map();
        const plan = rules.planSends(
          d.w,
          d.s,
          name,
          () => `${name}-${++sends}`,
          {
            limit: d.limit,
            leaveOut: d.leaveOut,
            hasSettings: d.hasSettings,
          },
        );
        d.s = plan.progress;
        for (const out of plan.sends) {
          if (stop === "before the list" && out.unit.kind === "list")
            return "stopped";
          const { rev, newer } = server.take(out);
          if (newer) refused.set(rules.unitKey(out.unit), newer);
          else if (stop !== "before the answers")
            d.s = rules.accepted(d.s, out, rev);
        }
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
export function both(docs, rules = plain) {
  const server = makeServer(rules);
  const mac = makeDevice("Mac", server, docs, rules);
  const iPhone = makeDevice("iPhone", server, [], rules);
  mac.sync();
  iPhone.sync();
  return { server, mac, iPhone };
}
