// AI proofreading on screen, from the click to the result: starting a
// proofread, the line, overlay and item beside a running one, and what
// happens when its answer arrives. Auto makes the edits as one undoable
// step; Approve leaves the suggestions waiting, with "Accept all" and
// "Discard" (the review of each one comes later). Loaded on first use
// (proofreadHub.ts), with the engine (core/proofreadJobs.ts).
//
// Nothing here is saved. A reload drops running proofreads, waiting
// suggestions and these items, and leaves the text as it is.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { LoaderCircle, RotateCcw, Settings, Undo2, X } from "lucide-react";
import {
  createProofreads,
  type PartFailure,
  type ProofreadEvent,
  type ProofreadJob,
} from "../core/proofreadJobs";
import {
  changesBetween,
  mapGrowing,
  mapPos,
  overlaps,
  type TextChange,
  type TextRange,
} from "../core/textChanges";
import type { AiErrorKind } from "../core/ai";
import { aiProvider, aiState } from "../platform/ai";
import {
  applyInEditor,
  blockElement,
  canApplyInEditor,
  editorMap,
  editorSelection,
} from "./proofreadPlaces";
import type { ProofreadHost, ProofreadView } from "./proofreadHub";
import { cn } from "@/lib/utils";
import "./proofread.css";

/** Every document's proofreads: one engine for the app. Approve or Auto
 *  is read from Settings → AI when an answer arrives. */
export const proofreads = createProofreads({
  edits: () => aiState().settings.edits,
});

/** What a finished proofread left to say, beside its text. */
export type ProofreadNotice = {
  id: string;
  docId: string;
  /** The text it was about, in the document's Markdown now. */
  range: TextRange;
  whole: boolean;
  kind: "applied" | "clean" | "failed";
  /** Edits made. */
  count: number;
  /** The failure, or a part that failed. */
  message: string;
  /** What the failure item offers. */
  action: "again" | "settings" | null;
  /** How to take the edits back, while the text is as they left it. */
  undo: { before: string; after: string; target: unknown } | null;
};

const CANT_APPLY =
  "The edits couldn’t be made here, so the text is as it was. Try again, or proofread in the Markdown source.";
const GONE = "The text changed before the edits could be made.";

const notices = new Map<string, ProofreadNotice>();
/** Ready proofreads some of whose parts failed: what to say about it. */
const partFailures = new Map<string, string>();
/** Documents whose proofread ended while they weren't open. */
const unseen = new Set<string>();
/** Each followed document's Markdown, as last seen, to move notices. */
const seen = new Map<string, string>();
let host: ProofreadHost | null = null;
let stopDocs = () => {};
let nextNotice = 0;

let version = 0;
const listeners = new Set<() => void>();
function notify() {
  version++;
  for (const listener of [...listeners]) listener();
}
/** Calls `listener` on every change of a proofread or an item. */
export function onChange(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
const useVersion = () => useSyncExternalStore(onChange, () => version);

proofreads.subscribe((event) => {
  handle(event);
  notify();
});

/** The app, from the first load on: its documents and open editor. */
export function connect(next: ProofreadHost) {
  if (host === next) return;
  stopDocs();
  host = next;
  stopDocs = next.subscribeDocs(sync);
  sync();
}

/**
 * The documents changed (typing, undo, the source view, Replace in all
 * files, a restore, an import: every change goes through the app's
 * documents). Running proofreads, suggestions and items follow the text.
 */
function sync() {
  if (!host) return;
  const docs = host.docs();
  const ids = new Set([
    ...proofreads.tracked(),
    ...seen.keys(),
    ...[...notices.values()].map((n) => n.docId),
  ]);
  let dirty = false;
  for (const id of ids) {
    const doc = docs.find((d) => d.id === id);
    if (!doc) {
      forget(id);
      dirty = true;
      continue;
    }
    proofreads.edited(id, doc.markdown);
    const before = seen.get(id);
    if (before !== undefined && before !== doc.markdown) {
      move(id, before, doc.markdown);
      dirty = true;
    }
    if (noticesOf(id).length || proofreads.tracked().has(id))
      seen.set(id, doc.markdown);
    else seen.delete(id);
  }
  const open = host.openId();
  if (open && unseen.delete(open)) dirty = true;
  if (dirty) notify();
}

/** A document is gone: so are its proofreads. */
function forget(docId: string) {
  for (const job of proofreads.jobs(docId)) proofreads.cancel(job.id);
  proofreads.rejectAll(docId);
  for (const n of noticesOf(docId)) notices.delete(n.id);
  seen.delete(docId);
  unseen.delete(docId);
}

function move(docId: string, before: string, after: string) {
  const list = noticesOf(docId);
  if (!list.length) return;
  const changes = changesBetween(before, after);
  for (const n of list) {
    const at = mapPos(changes, n.range.from, 1);
    const range = n.whole
      ? { from: 0, to: after.length }
      : (mapGrowing(changes, n.range) ?? { from: at, to: at });
    notices.set(n.id, { ...n, range });
  }
}

const noticesOf = (docId: string) =>
  [...notices.values()].filter((n) => n.docId === docId);

function addNotice(
  job: { docId: string; range: TextRange; whole: boolean },
  fields: Partial<ProofreadNotice> & Pick<ProofreadNotice, "kind">,
) {
  const id = `notice-${++nextNotice}`;
  notices.set(id, {
    id,
    docId: job.docId,
    range: job.range,
    whole: job.whole,
    count: 0,
    message: "",
    action: null,
    undo: null,
    ...fields,
  });
  const doc = host?.docs().find((d) => d.id === job.docId);
  if (doc && !seen.has(job.docId)) seen.set(job.docId, doc.markdown);
  if (host?.openId() !== job.docId) unseen.add(job.docId);
}

/** Items about text a new proofread covers go. */
function dropNotices(docId: string, range: TextRange | null) {
  for (const n of noticesOf(docId))
    if (!range || n.whole || overlaps(n.range, range)) notices.delete(n.id);
}

const partText = (failed: PartFailure) =>
  `${
    failed.parts === 1
      ? "Part of the text wasn’t proofread"
      : `${failed.parts} parts of the text weren’t proofread`
  }: ${failed.message}`;

const actionFor = (kind: string): ProofreadNotice["action"] =>
  (["no-key", "key-refused", "model-not-found"] as AiErrorKind[]).includes(
    kind as AiErrorKind,
  )
    ? "settings"
    : "again";

function handle(event: ProofreadEvent) {
  switch (event.type) {
    case "started":
      dropNotices(event.job.docId, event.job.whole ? null : event.job.range);
      return;
    case "ready":
      if (event.failed) partFailures.set(event.job.id, partText(event.failed));
      // After the engine has told everyone, not in the middle of it.
      if (event.auto) void Promise.resolve(event.job).then(applyJob);
      else if (host?.openId() !== event.job.docId) unseen.add(event.job.docId);
      return;
    case "done":
      addNotice(event.job, {
        kind: "clean",
        message: event.failed ? partText(event.failed) : "",
      });
      return;
    case "failed":
      addNotice(event.job, {
        kind: "failed",
        message: event.message,
        action: actionFor(event.kind),
      });
      return;
    case "cancelled":
    case "changed":
      for (const id of partFailures.keys())
        if (
          !proofreads
            .jobs(event.type === "changed" ? event.docId : event.job.docId)
            .some((j) => j.id === id)
        )
          partFailures.delete(id);
  }
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

type Applied =
  | {
      ok: true;
      changes: TextChange[];
      undo: ProofreadNotice["undo"];
    }
  | { ok: false; message: string };

/** The suggestions `acceptAll` would make now, to check them first. */
function pending(docId: string, jobId: string) {
  const changes: TextChange[] = [];
  for (const s of proofreads.suggestions(docId)) {
    if (s.jobId !== jobId) continue;
    if (changes.length && changes[changes.length - 1].to > s.from) continue;
    changes.push({ from: s.from, to: s.to, insert: s.replacement });
  }
  return changes;
}

/**
 * Makes a proofread's waiting suggestions in its document, as one step the
 * writer can undo, through the same path as their own edits: the visual
 * editor or the source view when the document is open, else the document
 * itself. All or nothing.
 */
async function apply(docId: string, jobId: string): Promise<Applied> {
  for (let tries = 0; ; tries++) {
    if (!host) return { ok: false, message: CANT_APPLY };
    const open = host.openId() === docId;
    const view = open ? host.view() : null;
    // The editor is still opening, or the writer is in the middle of
    // composing a character: in a moment.
    const busy =
      open && (!view || (view.kind === "visual" && view.editor.view.composing));
    if (!busy) break;
    if (tries > 50) return { ok: false, message: CANT_APPLY };
    await wait(100);
  }
  const view = host.openId() === docId ? host.view() : null;
  if (view?.kind === "visual") {
    const editor = view.editor;
    const markdown = editor.markdown!.serialize(editor.getJSON());
    proofreads.edited(docId, markdown);
    if (!canApplyInEditor(editor, markdown, pending(docId, jobId)))
      return { ok: false, message: CANT_APPLY };
    const done = proofreads.acceptAll(docId, markdown, jobId);
    if (!done) return { ok: true, changes: [], undo: null };
    if (!applyInEditor(editor, markdown, done.changes)) {
      proofreads.edited(docId, markdown);
      return { ok: false, message: CANT_APPLY };
    }
    return {
      ok: true,
      changes: done.changes,
      undo: {
        before: markdown,
        after: editor.markdown!.serialize(editor.getJSON()),
        target: editor,
      },
    };
  }
  if (view?.kind === "source") {
    const markdown = view.source.getMarkdown();
    const done = proofreads.acceptAll(docId, markdown, jobId);
    if (!done) return { ok: true, changes: [], undo: null };
    view.source.applyChanges(done.changes);
    return {
      ok: true,
      changes: done.changes,
      undo: {
        before: markdown,
        after: view.source.getMarkdown(),
        target: view.source,
      },
    };
  }
  const doc = host.docs().find((d) => d.id === docId);
  if (!doc) return { ok: false, message: GONE };
  const done = proofreads.acceptAll(docId, doc.markdown, jobId);
  if (!done) return { ok: true, changes: [], undo: null };
  if (!host.applyClosed(docId, done.before, done.after)) {
    proofreads.edited(docId, doc.markdown);
    return { ok: false, message: GONE };
  }
  return {
    ok: true,
    changes: done.changes,
    undo: { before: done.before, after: done.after, target: null },
  };
}

/** Applies a ready proofread (Auto, or "Accept all"), and says how it went
 *  beside its text. */
async function applyJob(job: ProofreadJob) {
  const part = partFailures.get(job.id) ?? "";
  const result = await apply(job.docId, job.id);
  partFailures.delete(job.id);
  if (!result.ok) {
    proofreads.rejectAll(job.docId, job.id);
    addNotice(job, {
      kind: "failed",
      message: result.message,
      action: "again",
    });
  } else {
    const range = job.whole
      ? job.range
      : (mapGrowing(result.changes, job.range) ?? job.range);
    addNotice(
      { ...job, range },
      {
        kind: result.changes.length ? "applied" : "clean",
        count: result.changes.length,
        message: part,
        undo: result.changes.length ? result.undo : null,
      },
    );
  }
  notify();
}

/** The writer's selection in the open editor, as a Markdown range. */
export function selectionOf(
  view: ProofreadView | null,
  markdown: string,
): TextRange | null {
  if (!view) return null;
  if (view.kind === "source") {
    const { from, to } = view.source.getSelection();
    return to > from ? { from, to } : null;
  }
  return editorSelection(view.editor, markdown);
}

let lastCheck: { key: string; reason: string | null } | null = null;
/** Why a proofread of `range` (null: the whole page) can't start now, in
 *  the engine's words, or null. A missing key isn't a reason: the button
 *  then opens Settings → AI. */
export function refusal(
  docId: string,
  markdown: string,
  range: TextRange | null,
  online: boolean,
): string | null {
  const key = `${version}\n${docId}\n${range?.from}-${range?.to}\n${online}\n${markdown}`;
  if (lastCheck?.key !== key)
    lastCheck = {
      key,
      reason:
        proofreads.check(docId, markdown, range, { hasKey: true, online })
          ?.reason ?? null,
    };
  return lastCheck.reason;
}

function begin(docId: string, markdown: string, range: TextRange | null) {
  const result = proofreads.start({
    docId,
    markdown,
    range,
    provider: aiProvider(),
    hasKey: !!aiState().key,
    online: navigator.onLine,
  });
  if (!result.ok) {
    addNotice(
      {
        docId,
        range: range ?? { from: 0, to: markdown.length },
        whole: !range,
      },
      { kind: "failed", message: result.refusal.reason },
    );
    notify();
  }
}

/** Starts a proofread of the selection or the whole open page. With no
 *  key, sends nothing and opens Settings → AI instead. */
export function startProofread({ whole }: { whole: boolean }) {
  if (!host) return;
  if (!aiState().key) {
    host.openAiSettings();
    return;
  }
  const docId = host.openId();
  const doc = host.docs().find((d) => d.id === docId);
  if (!doc) return;
  const range = whole ? null : selectionOf(host.view(), doc.markdown);
  if (!whole && !range) return;
  begin(doc.id, doc.markdown, range);
}

/** Whether a proofread runs in the document (the file panel). */
export const running = (docId: string) => proofreads.running(docId);
/** Whether a proofread ended in the document while it wasn't open. */
export const finished = (docId: string) => unseen.has(docId);

function dismiss(id: string) {
  notices.delete(id);
  notify();
}

function retry(n: ProofreadNotice) {
  const doc = host?.docs().find((d) => d.id === n.docId);
  notices.delete(n.id);
  if (doc) begin(n.docId, doc.markdown, n.whole ? null : n.range);
  notify();
}

/** Whether "Undo" can take a proofread's edits back now: the text is as
 *  they left it, in the editor that made them or with the document closed. */
function undoable(n: ProofreadNotice) {
  const u = n.undo;
  if (!u || !host) return false;
  const doc = host.docs().find((d) => d.id === n.docId);
  if (!doc || doc.markdown !== u.after) return false;
  if (host.openId() !== n.docId) return true;
  const view = host.view();
  return (
    (view?.kind === "visual" && view.editor === u.target) ||
    (view?.kind === "source" && view.source === u.target)
  );
}

function undo(n: ProofreadNotice) {
  if (!host || !n.undo || !undoable(n)) return;
  const view = host.openId() === n.docId ? host.view() : null;
  if (view?.kind === "visual") view.editor.commands.undo();
  else if (view?.kind === "source") view.source.undo();
  else if (!host.applyClosed(n.docId, n.undo.after, n.undo.before)) return;
  dismiss(n.id);
}

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

type Entry = {
  key: string;
  range: TextRange;
  whole: boolean;
  job?: ProofreadJob;
  notice?: ProofreadNotice;
};
type Place = {
  top: number;
  bottom: number;
  blockTop: number;
  blockBottom: number;
};

/** Where a range is drawn, relative to `origin` (the page's top). */
function placeOf(
  view: ProofreadView,
  markdown: string,
  entry: Entry,
  origin: number,
): Place | null {
  if (view.kind === "source") {
    const lines = entry.whole
      ? view.source.lines(0, markdown.length)
      : view.source.lines(entry.range.from, entry.range.to);
    const top = lines.top - origin;
    const bottom = lines.bottom - origin;
    return { top, bottom, blockTop: top, blockBottom: bottom };
  }
  const editor = view.editor;
  if (editor.isDestroyed) return null;
  if (entry.whole) {
    // From the first block to the last, not the editor's empty space below.
    const dom = editor.view.dom;
    const first = (dom.firstElementChild ?? dom).getBoundingClientRect();
    const last = (dom.lastElementChild ?? dom).getBoundingClientRect();
    const top = first.top - origin;
    const bottom = last.bottom - origin;
    return { top, bottom, blockTop: top, blockBottom: bottom };
  }
  const map = editorMap(editor, markdown);
  const from = map.pos(entry.range.from, 1);
  if (from === null) return null;
  const to = Math.max(from, map.pos(entry.range.to, -1) ?? from);
  try {
    const a = editor.view.coordsAtPos(from, 1);
    const z = editor.view.coordsAtPos(to, -1);
    const first = blockElement(editor, from)?.getBoundingClientRect();
    const last = blockElement(editor, to)?.getBoundingClientRect();
    return {
      top: a.top - origin,
      bottom: Math.max(a.bottom, z.bottom) - origin,
      blockTop: (first?.top ?? a.top) - origin,
      blockBottom: (last?.bottom ?? z.bottom) - origin,
    };
  } catch {
    return null;
  }
}

/** Room the items take to the right of the text: the line and the column
 *  of the selection buttons, the item, and a little space after it. */
const ITEM_ROOM = 272;

/**
 * Every proofread of the open document, drawn over the page: a line at the
 * right side of its text, a calm moving overlay on the blocks while it
 * runs, and to the right of the line an item that says how it goes. The
 * items sit in the margin, as comment cards do; where there is no room
 * for them (phones, narrow windows), at the text's right edge.
 */
export function ProofreadLayer({
  docId,
  markdown,
  view,
}: {
  docId: string;
  markdown: string;
  view: ProofreadView | null;
}) {
  useVersion();
  const layer = useRef<HTMLDivElement>(null);
  const items = useRef(new Map<string, HTMLDivElement>());
  const entries: Entry[] = [
    ...proofreads.jobs(docId).map((job) => ({
      key: job.id,
      range: job.range,
      whole: job.whole,
      job,
    })),
    ...noticesOf(docId).map((notice) => ({
      key: notice.id,
      range: notice.range,
      whole: notice.whole,
      notice,
    })),
  ];
  const [places, setPlaces] = useState<{
    wide: boolean;
    at: Record<string, Place | null>;
  }>({ wide: true, at: {} });
  const [opened, setOpened] = useState<string | null>(null);
  const shape = entries
    .map((e) => `${e.key}:${e.range.from}-${e.range.to}`)
    .join(",");

  // Where each range is, and whether the margin has room for the items.
  useLayoutEffect(() => {
    const el = layer.current;
    const scroller = el?.closest<HTMLElement>(".document-scroll");
    const article = el?.parentElement;
    if (!el || !scroller || !article) return;
    const measure = () => {
      const style = getComputedStyle(article);
      const gutter = parseFloat(style.paddingRight) || 0;
      const width = parseFloat(style.maxWidth) || article.offsetWidth;
      const free = Math.max(0, scroller.clientWidth - width);
      let wide = free / 2 + gutter >= ITEM_ROOM;
      if (!wide && entries.length && free + gutter >= ITEM_ROOM) {
        // The writing moves left as far as it needs to, as for comments.
        scroller.dataset.proofreadRoom = "";
        scroller.style.setProperty(
          "--proofread-room",
          `${Math.ceil(ITEM_ROOM - gutter - free / 2)}px`,
        );
        wide = true;
      } else {
        delete scroller.dataset.proofreadRoom;
        scroller.style.removeProperty("--proofread-room");
      }
      const origin = el.getBoundingClientRect().top;
      const at: Record<string, Place | null> = {};
      for (const entry of entries)
        at[entry.key] = view ? placeOf(view, markdown, entry, origin) : null;
      setPlaces((old) =>
        JSON.stringify(old) === JSON.stringify({ wide, at })
          ? old
          : { wide, at },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(article);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [shape, markdown, view]);
  useEffect(
    () => () => {
      const scroller = layer.current?.closest<HTMLElement>(".document-scroll");
      if (!scroller) return;
      delete scroller.dataset.proofreadRoom;
      scroller.style.removeProperty("--proofread-room");
    },
    [],
  );

  // Each item stays in view while its text is, and below the one above it.
  useLayoutEffect(() => {
    const el = layer.current;
    const scroller = el?.closest<HTMLElement>(".document-scroll");
    if (!el || !scroller) return;
    const position = () => {
      const origin = el.getBoundingClientRect().top;
      const viewTop = scroller.getBoundingClientRect().top - origin + 12;
      let below = -Infinity;
      const sorted = entries
        .map((e) => ({ e, p: places.at[e.key] }))
        .sort((a, b) => (a.p?.top ?? 0) - (b.p?.top ?? 0));
      for (const { e, p } of sorted) {
        const item = items.current.get(e.key);
        if (!item) continue;
        const height = item.offsetHeight;
        const top = p ? p.top : 0;
        const bottom = p ? p.bottom : 0;
        // At the text's edge a card goes below its text, not over it.
        const wanted =
          !places.wide && !item.classList.contains("round")
            ? bottom + 6
            : Math.max(top, Math.min(viewTop, bottom - height));
        const at = Math.max(wanted, below + 8);
        item.style.top = `${at}px`;
        below = at + height;
      }
    };
    position();
    scroller.addEventListener("scroll", position, { passive: true });
    return () => scroller.removeEventListener("scroll", position);
  });

  return (
    <div
      ref={layer}
      className={cn("proofread-layer", !places.wide && "compact")}
    >
      {entries.map((entry) => {
        const p = places.at[entry.key];
        const state = entry.job?.status ?? "notice";
        return (
          <div key={entry.key} className="proofread-entry">
            {p && state === "running" && (
              <div
                className="proofread-overlay"
                style={{
                  top: p.blockTop - 3,
                  height: p.blockBottom - p.blockTop + 6,
                }}
              />
            )}
            {p && (
              <div
                className={cn("proofread-line", state)}
                style={{ top: p.top, height: Math.max(p.bottom - p.top, 4) }}
              />
            )}
            <Item
              entry={entry}
              itemRef={(el) => {
                if (el) items.current.set(entry.key, el);
                else items.current.delete(entry.key);
              }}
              compact={!places.wide}
              opened={opened === entry.key}
              open={(on) => setOpened(on ? entry.key : null)}
            />
          </div>
        );
      })}
    </div>
  );
}

function Item({
  entry,
  itemRef: ref,
  compact,
  opened,
  open,
}: {
  entry: Entry;
  itemRef: (el: HTMLDivElement | null) => void;
  compact: boolean;
  opened: boolean;
  open: (on: boolean) => void;
}) {
  const { job, notice } = entry;
  if (job?.status === "running") {
    const progress =
      job.pieces > 1 ? ` (${job.piecesDone} of ${job.pieces} parts)` : "";
    const text = `AI proofread in progress${progress}`;
    // At the text's edge there is room only for its icon, until tapped.
    if (compact && !opened)
      return (
        <div ref={ref} className="proofread-item round" role="status">
          <button
            type="button"
            aria-label={text}
            title={text}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => open(true)}
          >
            <LoaderCircle size={16} className="proofread-spin" />
          </button>
        </div>
      );
    return (
      <div ref={ref} className="proofread-item running" role="status">
        <LoaderCircle size={14} className="proofread-spin" aria-hidden />
        <span className="proofread-text">{text}</span>
        <ItemButton
          label="Cancel proofread"
          onClick={() => {
            open(false);
            proofreads.cancel(job.id);
          }}
        >
          <X size={14} />
        </ItemButton>
      </div>
    );
  }
  if (job) {
    const count = proofreads
      .suggestions(job.docId)
      .filter((s) => s.jobId === job.id).length;
    const part = partFailures.get(job.id);
    return (
      <div ref={ref} className="proofread-item ready" role="status">
        <span className="proofread-text">
          {plural(count, "suggestion", "suggestions")}
          {part && <small>{part}</small>}
        </span>
        <div className="proofread-actions">
          <button
            type="button"
            className="proofread-action primary"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void applyJob(job)}
          >
            Accept all
          </button>
          <button
            type="button"
            className="proofread-action"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => proofreads.rejectAll(job.docId, job.id)}
          >
            Discard
          </button>
        </div>
      </div>
    );
  }
  if (!notice) return null;
  const text =
    notice.kind === "applied"
      ? plural(notice.count, "edit made", "edits made")
      : notice.kind === "clean"
        ? "No slips found."
        : notice.message;
  return (
    <div
      ref={ref}
      className={cn("proofread-item", notice.kind)}
      role={notice.kind === "failed" ? "alert" : "status"}
    >
      <span className="proofread-text">
        {text}
        {notice.kind !== "failed" && notice.message && (
          <small>{notice.message}</small>
        )}
      </span>
      <div className="proofread-actions">
        {notice.kind === "applied" && undoable(notice) && (
          <button
            type="button"
            className="proofread-action"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => undo(notice)}
          >
            <Undo2 size={13} aria-hidden />
            Undo
          </button>
        )}
        {notice.action === "again" && (
          <button
            type="button"
            className="proofread-action"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => retry(notice)}
          >
            <RotateCcw size={13} aria-hidden />
            Try again
          </button>
        )}
        {notice.action === "settings" && (
          <button
            type="button"
            className="proofread-action"
            onClick={() => host?.openAiSettings()}
          >
            <Settings size={13} aria-hidden />
            Settings → AI
          </button>
        )}
        <ItemButton label="Dismiss" onClick={() => dismiss(notice.id)}>
          <X size={14} />
        </ItemButton>
      </div>
    </div>
  );
}

function ItemButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className="proofread-icon"
      aria-label={label}
      title={label}
      // Keeps the focus, and the caret, in the writing.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
