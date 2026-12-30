// Devices of one writer and a server, for the tests of sync in a writer's words.
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";
globalThis.window ??= {};
export const plain = {
  ...(await loadTs("sync/round.ts")),
  ...(await loadTs("sync/progress.ts")),
  ...(await loadTs("sync/files.ts")),
  ...(await loadTs("welcome.ts")),
  ...(await loadTs("core/files.ts")),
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

export function makeServer(rules) {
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
export function makeDevice(name, server, docs, rules = plain) {
  let sends = 0;
  const w = { docs, folders: [], activeId: docs[0]?.id };
  const d = {
    name,
    rules,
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
      d.s = rules.noteCleared(d.s, id, version, at(d.minute));
      const revisions = d.docs[id].revisions.map((v) =>
        v.id === version ? { ...v, name: undefined } : v,
      );
      d.change(id, { revisions });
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
          d.w,
          d.s,
          name,
          () => `${name}-${++sends}`,
        );
        d.s = plan.progress;
        for (const out of plan.sends) {
          if (stop === "before the list" && out.unit.kind === "list")
            return "stopped";
          if (server.take(out) && stop !== "before the answers")
            d.s = rules.accepted(d.s, out);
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
