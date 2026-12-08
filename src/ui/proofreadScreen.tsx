// AI proofreading on screen, from the click to the result: starting a
// proofread, the overlay and item beside a running one, and what
// happens when its answer arrives. Auto makes the edits as one undoable
// step; Approve leaves the suggestions waiting for the writer's review
// (proofreadReview.tsx). Loaded on first use
// (proofreadHub.ts), with the engine (core/proofreadJobs.ts).
//
// Nothing here is stored: a reload drops running proofreads, waiting
// suggestions and these items. Behind a hidden flag (keepProofreads, off
// for everyone) they are kept on the device (src/platform/proofreadStore.ts)
// and come back after a reload onto the very text they were kept for
// (`restoreKept`).
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { X } from "lucide-react";
import {
  createProofreads,
  KEEP_QUIET_MS,
  RELOAD_EDITED_TEXT,
  REFUSAL_TEXT,
  type PartFailure,
  type ProofreadEvent,
  type ProofreadJob,
} from "../core/proofreadJobs";
import { wholeWords } from "../core/proofread";
import { noticeText } from "../core/proofreadWords";
import {
  changesBetween,
  mapGrowing,
  mapPos,
  overlaps,
  type TextChange,
  type TextRange,
} from "../core/textChanges";
import type { AiErrorKind } from "../core/ai";
import {
  KEPT_VERSION,
  fingerprint,
  isText,
  readKept,
  type KeptNotice,
  type KeptRecord,
} from "../core/proofreadKeep";
import { uid } from "../id";
import { flagOn } from "../flags";
import {
  aiChain,
  aiDescribe,
  aiInUse,
  aiProvider,
  aiState,
} from "../platform/ai";
import {
  claimKept,
  discardKept,
  keptProofreads,
  proofreadStore,
} from "../platform/proofreadStore";
import {
  applyWithUndo,
  blockElement,
  canUndoInEditor,
  undoInEditor,
  type EditorUndo,
  placeableInEditor,
  editorMap,
  editorSelection,
} from "./proofreadPlaces";
import type { ProofreadHost, ProofreadView } from "./proofreadHub";
import {
  ReviewCard,
  commentCardOpen,
  commentIsOpen,
  ReviewMarks,
  restoreReview,
  reviewChanged,
  reviewKept,
  startReview,
} from "./proofreadReview";
import { cn } from "@/lib/utils";
import { createLucideIcon } from "lucide-react";
import "./proofread.css";

/** Every document's proofreads: one engine for the app. Approve or Auto
 *  is read from Settings → AI when an answer arrives. */
/** Whether proofreads are kept across a reload: a hidden flag, off for
 *  everyone. Off, nothing about a proofread is written or read back, no
 *  lock is taken, and what an earlier test build kept is left alone. */
const keeping = flagOn("keepProofreads");

export const proofreads = createProofreads({
  edits: () => aiState().settings.edits,
  store: keeping ? proofreadStore : undefined,
  extra: (jobId) => reviewKept(jobId),
  formOf: (docId) => held.get(docId)?.form ?? "stored",
});

/** What a finished proofread left to say, beside its text. */
export type ProofreadNotice = {
  id: string;
  docId: string;
  /** The text it was about, in the document's Markdown now. */
  range: TextRange;
  whole: boolean;
  /** Reviewed: the writer decided each suggestion; `message` says how.
   *  Ended: a change of view ended the file's proofreads. */
  kind: "applied" | "clean" | "failed" | "reviewed" | "ended";
  /** Edits made. */
  count: number;
  /** The failure, or a part that failed. */
  message: string;
  /** What the failure item offers. */
  action: "again" | "settings" | null;
  /** Undo in the item, in the kind of view that made the edits, while its
   *  text is still `text` (as right after them): in the source view the
   *  reverse changes, positions in `text`; in the visual editor the
   *  editor's own inverted steps, while its content is as they left it. */
  undo:
    | {
        view: "source";
        text: string;
        changes: TextChange[];
        /** The source view that made them. */
        owner: unknown;
      }
    | { view: "visual"; text: string; editor: EditorUndo; owner: unknown }
    | null;
  /** The edits were made while the file was closed. */
  closed: boolean;
  /** Suggestions not made: their place in the editor couldn't be confirmed. */
  left: number;
  /** Suggestions left out because the text changed while it ran. */
  stale: number;
  /** Changes the model made that weren't offered (too big, beside a
   *  formatting mark, in an address). */
  dropped?: number;
  /** The provider that finished it, when it wasn't the first in the
   *  order (the first failed, and the next took over). */
  via?: string;
};

const CANT_APPLY =
  "The edits couldn’t be made here, so the text is as it was. Try again, or proofread in the Markdown source.";
const GONE = "The text changed before the edits could be made.";

const notices = new Map<string, ProofreadNotice>();
/** Ready proofreads some of whose parts failed: what to say about it. */
const partFailures = new Map<string, string>();
/** Ready proofreads: how many suggestions they had, and how many were
 *  left out already because the text changed meanwhile. */
const readyCounts = new Map<
  string,
  { count: number; stale: number; dropped?: number }
>();
/** Documents whose proofread ended while they weren't open. */
const unseen = new Set<string>();
/** Each followed document's Markdown, as last seen, to move notices. */
const seen = new Map<string, string>();
/** Which text a document's proofreads follow: the visual editor's writing
 *  of it, or the stored text (the source view, or the file closed). */
type Form = "editor" | "stored";
/** Each document's text as its proofreads last followed it, and its form. */
const held = new Map<string, { form: Form; text: string }>();
/** Proofreads ended by a change of view, whose answer makes nothing. */
const ended = new Set<string>();

/**
 * The document's text as what shows it now writes it, and its form: the
 * open editor's, or the stored text when the file isn't open. Null while
 * the open file's editor is being made (a switch of view or file, or one
 * made anew), when neither is sure.
 */
function current(docId: string): { form: Form; text: string } | null {
  const doc = host?.docs().find((d) => d.id === docId);
  if (!host || !doc) return null;
  if (host.openId() !== docId) return { form: "stored", text: doc.markdown };
  const view = host.view();
  if (!view || view.docId !== docId) return null;
  return view.kind === "visual"
    ? { form: "editor", text: textOf(view.editor) }
    : { form: "stored", text: view.source.getMarkdown() };
}

/**
 * Brings the document's proofreads to `text`, in `form`. Where that is the
 * other form and another text (a file opened from elsewhere and not yet
 * rewritten, say), no place in one text is carried to the other: every
 * proofread of the file ends, and one item says so.
 */
function follow(docId: string, text: string, form: Form) {
  const was = held.get(docId);
  if (was && was.form !== form && !sameText(was.text, text))
    endAll(docId, text);
  else proofreads.edited(docId, text);
  held.set(docId, { form, text });
}

function endAll(docId: string, text: string) {
  const jobs = proofreads.jobs(docId);
  const failed = noticesOf(docId).filter((n) => n.kind === "failed");
  // Items of finished proofreads only move with the text.
  if (!jobs.length && !failed.length) {
    proofreads.edited(docId, text);
    return;
  }
  for (const job of jobs) {
    ended.add(job.id);
    proofreads.cancel(job.id);
    partFailures.delete(job.id);
    readyCounts.delete(job.id);
  }
  proofreads.rejectAll(docId);
  for (const n of failed) dropNotice(n.id);
  addNotice(
    { docId, range: { from: 0, to: text.length }, whole: true },
    { kind: "ended", message: ENDED, action: "again" },
  );
}

/** Whether a change of view ended the proofread: its review goes with no
 *  tally, the item saying so in its place. */
export const endedByView = (jobId: string) => ended.has(jobId);

/** Where a text ends before the line breaks and spaces at its very end,
 *  which one form writes and the other doesn't (a final line break). */
const bodyEnd = (text: string) => text.replace(/[ \t\r\n]+$/, "").length;

/** Whether two forms of a text are the same text: up to the line breaks
 *  and spaces at their very end, so every place before those has the same
 *  offset in both. */
const sameText = (a: string, b: string) =>
  a === b ||
  (bodyEnd(a) === bodyEnd(b) && a.startsWith(b.slice(0, bodyEnd(b))));

/** The item of proofreads a change of view ended. */
const ENDED = "The proofread ended because the view changed.";

/** The place of each proofread whose suggestions were last accepted, in
 *  the text they were accepted on, for its item. */
const acceptedAt = new Map<string, TextRange>();

/** Accepts a document's waiting suggestions on `text`, the document now
 *  in `form`: nothing when that ended them. */
function acceptAll(
  docId: string,
  text: string,
  form: Form,
  jobId: string,
  /** Only this one of them. */
  id?: string,
) {
  follow(docId, text, form);
  if (ended.has(jobId)) return null;
  // Nothing is made in the line breaks and spaces at the very end, which
  // one form of the text doesn't have.
  const end = bodyEnd(text);
  for (const s of proofreads.suggestions(docId))
    if (s.jobId === jobId && s.to > end) proofreads.reject(s.id);
  const job = proofreads.jobs(docId).find((j) => j.id === jobId);
  if (job) acceptedAt.set(jobId, job.range);
  return id
    ? proofreads.accept(id, text)
    : proofreads.acceptAll(docId, text, jobId);
}

let host: ProofreadHost | null = null;
let stopDocs = () => {};

let version = 0;
const listeners = new Set<() => void>();
export function notify() {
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
    // While the open file's editor is being made, nothing moves.
    const now = current(id);
    if (!now) continue;
    const { text } = now;
    follow(id, text, now.form);
    const before = seen.get(id);
    if (before !== undefined && before !== text) {
      move(id, before, text);
      dirty = true;
    }
    if (noticesOf(id).length || proofreads.tracked().has(id))
      seen.set(id, text);
    else seen.delete(id);
  }
  const open = host.openId();
  if (open && unseen.delete(open)) dirty = true;
  if (releaseUndos()) dirty = true;
  if (dirty) notify();
  // Once the writing is loaded: it always has a file then, and none
  // before. (A workspace with no file has nothing kept to bring back.)
  if (keeping && !restoring && docs.length) {
    restoring = true;
    void restoreKept();
  }
  if (waitingKept.length) bringWaiting();
}

/** Whether what was kept is being, or has been, brought back. */
let restoring = false;

/**
 * Brings back what was kept before a reload, once the writing is loaded:
 * the records this tab can hold (another tab's stay its own), each carried
 * over any change of its document since. A record that can't be used, or
 * whose document is gone, is discarded; the writer isn't told.
 */
async function restoreKept() {
  const unusable: string[] = [];
  const taken: string[] = [];
  /** Takes a record's lock and brings back what it holds at that moment;
   *  what was read before holding it is never used. */
  const claimOne = async (id: string) => {
    const claimed = await claimKept(id);
    if (claimed.owned === "taken") return false;
    if (claimed.record === undefined) return true;
    const record = readKept(claimed.record, Date.now());
    if (!record || record.id !== id) unusable.push(id);
    else if (!host?.docs().some((d) => d.id === record.docId))
      unusable.push(id);
    else bringBack(record);
    return true;
  };
  // Only the keys: each record is read again once its lock is held. One
  // another tab holds stays that tab's.
  for (const [key] of await keptProofreads())
    if (!(await claimOne(key))) taken.push(key);
  void discardKept(unusable.splice(0));
  sync();
  notify();
  // Right after a reload, the page before may not have let its holds go
  // yet: asked once more, a moment later.
  if (!taken.length) return;
  await new Promise((done) => setTimeout(done, ASK_AGAIN_MS));
  for (const id of taken) await claimOne(id);
  void discardKept(unusable);
  sync();
  notify();
}
/** How long after the first try a kept proofread another tab held is
 *  asked for again. */
const ASK_AGAIN_MS = 1500;

/** Kept records this tab holds, waiting for their file's text to be
 *  sure (its editor is being made) before they come back. */
const waitingKept: { record: KeptRecord }[] = [];

/** One kept record, back in this tab, which holds it, once its file's
 *  text is sure. */
function bringBack(record: KeptRecord) {
  waitingKept.push({ record });
  bringWaiting();
}

/**
 * Brings back the kept records whose file's text is sure now (the open
 * file's editor is made), and only onto the very text each was kept for,
 * up to the line breaks and spaces at its very end (`sameText`, as for a
 * change of view). Any other text drops it: a file changed meanwhile, or
 * from elsewhere and shown in the other form.
 */
function bringWaiting() {
  for (const w of [...waitingKept]) {
    const { record } = w;
    const now = current(record.docId);
    if (!now && host?.docs().some((d) => d.id === record.docId)) continue;
    waitingKept.splice(waitingKept.indexOf(w), 1);
    if (!now) {
      void discardKept([record.id]);
      continue;
    }
    // Only onto the very text it was kept for, whatever its kind; the
    // engine checks a proofread's again.
    if (!isText(record.text, now.text)) {
      void discardKept([record.id]);
      continue;
    }
    if (record.kind === "notice") {
      restoreNotice(record, now.text);
      // Kept again: in use, its 30 days start anew.
      const n = notices.get(record.id);
      if (n) keepNotice(n, now);
      continue;
    }
    held.set(record.docId, now);
    // It goes on only with the provider it started with, sending to the
    // same address and model as before: if that entry is gone, not set up,
    // or now sends elsewhere (or the record doesn't say), it stops with the
    // usual note and sends nothing; the writer can start it again.
    const state = aiState();
    const was = record.kind === "running" ? record.provider : undefined;
    const entry = was ? state.providers.find((p) => p.id === was) : undefined;
    const client = entry ? aiProvider(entry.id) : null;
    const using =
      entry &&
      record.kind === "running" &&
      record.providerTarget !== undefined &&
      client?.target === record.providerTarget
        ? aiDescribe(entry, state)
        : null;
    void proofreads.restore(record, now.text, {
      provider: using && client ? client : aiProvider(""),
      hasKey: !!using?.ready,
      online: navigator.onLine || !!using?.local,
      resume: true,
    });
  }
}

const NOTICE_KINDS: ProofreadNotice["kind"][] = [
  "applied",
  "clean",
  "failed",
  "reviewed",
];

/** An item kept before a reload, back beside its text. */
function restoreNotice(
  record: KeptNotice,
  /** The text the document's proofreads follow now. */
  text: string,
) {
  const n = record.notice as Partial<Record<keyof ProofreadNotice, unknown>>;
  const count = (x: unknown) =>
    typeof x === "number" && Number.isInteger(x) && x >= 0 ? x : 0;
  if (
    !n ||
    typeof n !== "object" ||
    !NOTICE_KINDS.includes(n.kind as ProofreadNotice["kind"]) ||
    typeof n.message !== "string"
  ) {
    void discardKept([record.id]);
    return;
  }
  // On the very text it was kept for (bringWaiting): where it was.
  notices.set(record.id, {
    id: record.id,
    docId: record.docId,
    range: record.whole
      ? { from: 0, to: text.length }
      : {
          from: Math.min(record.range.from, text.length),
          to: Math.min(record.range.to, text.length),
        },
    whole: record.whole,
    kind: n.kind as ProofreadNotice["kind"],
    count: count(n.count),
    message: n.message,
    action: n.action === "again" || n.action === "settings" ? n.action : null,
    // The editor's own undo is gone with the page: the item points to
    // History instead.
    undo: null,
    closed: n.closed === true,
    left: count(n.left),
    stale: count(n.stale),
  });
  if (!seen.has(record.docId)) seen.set(record.docId, text);
}

/** Keeps an item for after a reload, all of it but Undo, with the text
 *  its place is in (the text its document's proofreads follow, `now`):
 *  written again whenever that text changes, the latest winning. */
function keepNotice(
  n: ProofreadNotice,
  now = current(n.docId) ?? stored(n.docId),
) {
  // The note of a proofread a change of view ended isn't kept.
  if (!keeping || n.kind === "ended" || !now) return;
  dueNotices.set(n.id, { n, now });
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(flushNotices, KEEP_QUIET_MS);
}

/** Items whose record waits to be written, with the text then. */
const dueNotices = new Map<
  string,
  { n: ProofreadNotice; now: { form: "editor" | "stored"; text: string } }
>();
let noticeTimer: ReturnType<typeof setTimeout> | undefined;

/** Writes the records of items that wait, now: the text's fingerprint is
 *  taken only then. */
function flushNotices() {
  clearTimeout(noticeTimer);
  for (const [id, { n, now }] of dueNotices) {
    dueNotices.delete(id);
    const { id: _, docId, whole, undo: _u, ...notice } = n;
    const to = Math.min(n.range.to, now.text.length);
    void proofreadStore
      .put(id, {
        v: KEPT_VERSION,
        kind: "notice",
        id,
        docId,
        savedAt: Date.now(),
        text: fingerprint(now.text),
        form: now.form,
        whole,
        range: { from: Math.min(n.range.from, to), to },
        notice,
      })
      .catch(() => {});
  }
}

/** When the page goes (a reload, the tab closed or hidden): what waits to
 *  be kept is written at once. */
function flushKept() {
  proofreads.flush();
  flushNotices();
}
if (keeping) {
  addEventListener("pagehide", flushKept);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushKept();
  });
}

/** A document's stored text, as the text its proofreads follow while it
 *  isn't open. */
function stored(docId: string) {
  const doc = host?.docs().find((d) => d.id === docId);
  return doc ? { form: "stored" as const, text: doc.markdown } : null;
}

/** An item goes, and so does what was kept of it. */
function dropNotice(id: string) {
  dueNotices.delete(id);
  if (!notices.delete(id) || !keeping) return;
  void proofreadStore.remove(id).catch(() => {});
}

/**
 * Lets go of what Undo in an item holds (a whole editor document and its
 * steps) once Undo can't be offered again: the file was closed, or another
 * view shows it. True when anything was let go.
 */
export function releaseUndos() {
  if (!host) return false;
  const open = host.openId();
  const view = host.view();
  let released = false;
  for (const n of notices.values()) {
    const u = n.undo;
    if (!u) continue;
    const gone =
      open !== n.docId ||
      (view?.docId === n.docId &&
        (view.kind !== u.view ||
          (view.kind === "visual" ? view.editor : view.source) !== u.owner));
    if (!gone) continue;
    notices.set(n.id, { ...n, undo: null });
    released = true;
  }
  return released;
}

/** The text a document's proofreads follow now (`current`), or the stored
 *  text while that isn't sure. */
const textFor = (doc: { id: string; markdown: string }) =>
  current(doc.id)?.text ?? doc.markdown;

/** The text proofreads in a document follow, for drawing and placing. */
export function proofreadText(docId: string) {
  const doc = host?.docs().find((d) => d.id === docId);
  return doc ? textFor(doc) : null;
}

/** A document is gone: so are its proofreads. */
function forget(docId: string) {
  for (const job of proofreads.jobs(docId)) proofreads.cancel(job.id);
  proofreads.rejectAll(docId);
  for (const n of noticesOf(docId)) dropNotice(n.id);
  seen.delete(docId);
  unseen.delete(docId);
  held.delete(docId);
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
    keepNotice({ ...n, range });
  }
}

const noticesOf = (docId: string) =>
  [...notices.values()].filter((n) => n.docId === docId);

/** The providers each proofread asks, as one (aiChain), by job: its notes
 *  say which finished it when the first didn't. */
const chains = new Map<string, ReturnType<typeof aiChain>>();

export function addNotice(
  job: { docId: string; range: TextRange; whole: boolean },
  fields: Partial<ProofreadNotice> & Pick<ProofreadNotice, "kind">,
) {
  const id = uid();
  const chain = "id" in job ? chains.get(String(job.id)) : undefined;
  const via =
    fields.kind !== "failed" && chain?.moved()
      ? chain.finisher()?.name
      : undefined;
  notices.set(id, {
    id,
    docId: job.docId,
    range: job.range,
    whole: job.whole,
    count: 0,
    message: "",
    action: null,
    undo: null,
    closed: false,
    left: 0,
    stale: 0,
    ...(via ? { via } : {}),
    ...fields,
  });
  const doc = host?.docs().find((d) => d.id === job.docId);
  if (doc && !seen.has(job.docId)) seen.set(job.docId, textFor(doc));
  if (host?.openId() !== job.docId) unseen.add(job.docId);
  keepNotice(notices.get(id)!);
}

/** Items about text a new proofread covers go. */
function dropNotices(docId: string, range: TextRange | null) {
  for (const n of noticesOf(docId))
    if (!range || n.whole || overlaps(n.range, range)) dropNotice(n.id);
}

const partText = (failed: PartFailure) =>
  `${
    failed.parts === 1
      ? "Part of the text wasn’t proofread"
      : `${failed.parts} parts of the text weren’t proofread`
  }: ${failed.message}`;

/** A failure note's button: Settings → AI where another key or model is
 *  the way out (a reply that couldn't be read, or one still cut off after
 *  halving, which another model may fit), else Try again. */
const actionFor = (
  kind: string,
  unreadable = false,
): ProofreadNotice["action"] =>
  unreadable ||
  (
    ["no-key", "key-refused", "model-not-found", "cut-off"] as AiErrorKind[]
  ).includes(kind as AiErrorKind)
    ? "settings"
    : "again";

function handle(event: ProofreadEvent) {
  switch (event.type) {
    case "started":
      dropNotices(event.job.docId, event.job.whole ? null : event.job.range);
      return;
    case "ready":
      if (event.failed) partFailures.set(event.job.id, partText(event.failed));
      readyCounts.set(event.job.id, {
        count: event.count,
        stale: event.stale,
        dropped: event.dropped,
      });
      // After the engine has told everyone, not in the middle of it.
      if (event.auto) void Promise.resolve(event.job).then(applyJob);
      else startReview(event.job, event.stale, event.dropped);
      if (event.auto) return;
      if (host?.openId() !== event.job.docId) unseen.add(event.job.docId);
      return;
    case "done":
      addNotice(event.job, {
        kind: "clean",
        message: event.failed ? partText(event.failed) : "",
        stale: event.stale,
        dropped: event.dropped,
      });
      return;
    case "failed": {
      // Stopped at a reload, its text changed since it started: said as
      // a proofread a change ended, with Proofread again.
      if (event.message === RELOAD_EDITED_TEXT) {
        addNotice(event.job, {
          kind: "ended",
          message: event.message,
          action: "again",
        });
        return;
      }
      addNotice(event.job, {
        kind: "failed",
        message: event.message,
        action: actionFor(event.kind, event.unreadable),
      });
      return;
    }
    case "restored": {
      const { job } = event;
      if (job.status === "running") return;
      if (event.failed) partFailures.set(job.id, partText(event.failed));
      readyCounts.set(job.id, { count: event.count, stale: event.stale });
      // Its review goes on where it was; with none of its suggestions
      // left, it closes and says why.
      restoreReview(
        job,
        event.stale,
        event.extra,
        event.dropped,
        event.count > 0,
      );
      return;
    }
    case "cancelled":
      ended.delete(event.job.id);
    // falls through
    case "changed": {
      const docId = event.type === "changed" ? event.docId : event.job.docId;
      for (const map of [partFailures, readyCounts])
        for (const id of map.keys())
          if (!proofreads.jobs(docId).some((j) => j.id === id)) map.delete(id);
      if (event.type === "changed") reviewChanged(docId);
    }
  }
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

type Applied =
  | {
      ok: true;
      changes: TextChange[];
      undo: ProofreadNotice["undo"];
      closed: boolean;
      /** Suggestions not made: their place couldn't be confirmed. */
      left: number;
    }
  | { ok: false; message: string };

/** The suggestions `acceptAll` (or `accept`, with `id`) would make now,
 *  to check them first. */
function pending(docId: string, jobId: string, id?: string) {
  const changes: (TextChange & { id: string })[] = [];
  for (const s of proofreads.suggestions(docId)) {
    if (s.jobId !== jobId || (id && s.id !== id)) continue;
    if (changes.length && changes[changes.length - 1].to > s.from) continue;
    changes.push({ from: s.from, to: s.to, insert: s.replacement, id: s.id });
  }
  return changes;
}

/** The open editor of `docId`; null when it isn't open; "wait" while its
 *  editor opens, the app is still switching to it, or the writer is in the
 *  middle of composing a character. */
function viewOf(docId: string): ProofreadView | null | "wait" {
  if (!host || host.openId() !== docId) return null;
  const view = host.view();
  if (!view || view.docId !== docId) return "wait";
  if (
    view.kind === "visual" &&
    (view.editor.isDestroyed || view.editor.view.composing)
  )
    return "wait";
  return view;
}

/** The document's editor once it can take an edit, null when the document
 *  is closed, false when it never got there. */
async function readyView(docId: string): Promise<ProofreadView | null | false> {
  for (let tries = 0; ; tries++) {
    const view = viewOf(docId);
    if (view !== "wait") return view;
    if (tries > 50) return false;
    await wait(100);
  }
}

/**
 * Makes a proofread's waiting suggestions (or only the one `id`) in its
 * document, as one step the writer can undo, through the same path as
 * their own edits: the visual editor or the source view when the document
 * is open, else the document itself. All or nothing. The text from
 * before is kept as a version unless `keep` is false (a review keeps one,
 * before its first accept).
 */
export async function apply(
  docId: string,
  jobId: string,
  id?: string,
  keep = true,
): Promise<Applied> {
  const view = await readyView(docId);
  if (view === false || !host) return { ok: false, message: CANT_APPLY };
  const none = {
    ok: true as const,
    changes: [],
    undo: null,
    closed: false,
    left: 0,
  };
  if (view?.kind === "visual") {
    const editor = view.editor;
    // The Markdown the editor writes of its content: what proofreads in
    // the visual editor work on, so each block's place in it is exact.
    const markdown = textOf(editor);
    follow(docId, markdown, "editor");
    if (ended.has(jobId)) return none;
    // An edit whose place in the editor can't be confirmed is left out,
    // never made somewhere unsure; the others are made.
    const asked = pending(docId, jobId, id);
    const placed = placeableInEditor(editor, markdown, asked);
    if (!placed) return { ok: false, message: CANT_APPLY };
    const left = asked.filter((_, i) => !placed[i]);
    // One suggestion asked for on its own stays waiting: it can still be
    // accepted in the source view.
    if (id && left.length) return { ...none, left: left.length };
    for (const s of left) proofreads.reject(s.id);
    const done = acceptAll(docId, markdown, "editor", jobId, id);
    if (!done) return { ...none, left: left.length };
    // The text from before is in History too: switching views drops the
    // editor's own undo.
    if (keep) host.keepVersion(docId);
    const made = applyWithUndo(editor, markdown, done.changes);
    if (!made) {
      follow(docId, markdown, "editor");
      return { ok: false, message: CANT_APPLY };
    }
    return {
      ok: true,
      changes: done.changes,
      undo: {
        view: "visual",
        text: textOf(editor),
        editor: made,
        owner: editor,
      },
      closed: false,
      left: left.length,
    };
  }
  if (view?.kind === "source") {
    const markdown = view.source.getMarkdown();
    const done = acceptAll(docId, markdown, "stored", jobId, id);
    if (!done) return none;
    if (keep) host.keepVersion(docId);
    view.source.applyChanges(done.changes);
    // The reverse: each original back where its replacement now is.
    let shift = 0;
    const back = done.changes.map((c) => {
      const from = c.from + shift;
      shift += c.insert.length - (c.to - c.from);
      return {
        from,
        to: from + c.insert.length,
        insert: done.before.slice(c.from, c.to),
      };
    });
    return {
      ok: true,
      changes: done.changes,
      undo: {
        view: "source",
        text: view.source.getMarkdown(),
        changes: back,
        owner: view.source,
      },
      closed: false,
      left: 0,
    };
  }
  const doc = host.docs().find((d) => d.id === docId);
  if (!doc) return { ok: false, message: GONE };
  // Only on the very text its proofread follows: from the editor's form,
  // nothing is made in the stored one.
  const done = acceptAll(docId, doc.markdown, "stored", jobId, id);
  if (!done) return none;
  // It records the text from before in History.
  if (!host.applyClosed(docId, doc.markdown, done.after)) {
    follow(docId, doc.markdown, "stored");
    return { ok: false, message: GONE };
  }
  return { ok: true, changes: done.changes, undo: null, closed: true, left: 0 };
}

// The visual editor's own Markdown, once per version of its text.
const serialized = new WeakMap<object, string>();
function textOf(editor: Extract<ProofreadView, { kind: "visual" }>["editor"]) {
  const doc = editor.state.doc;
  let text = serialized.get(doc);
  if (text === undefined) {
    text = editor.markdown!.serialize(editor.getJSON());
    serialized.set(doc, text);
  }
  return text;
}

/** Applies a ready proofread (Auto, or "Accept all"), and says how it went
 *  beside its text. */
export async function applyJob(job: ProofreadJob) {
  const part = partFailures.get(job.id) ?? "";
  const counts = readyCounts.get(job.id) ?? { count: 0, stale: 0 };
  const result = await apply(job.docId, job.id);
  // A change of view ended it meanwhile: nothing was made, and its item
  // says so already.
  if (ended.delete(job.id)) return;
  partFailures.delete(job.id);
  readyCounts.delete(job.id);
  // Its place now: the text may have moved to another view's form while
  // the edits waited for the editor.
  const now = proofreads.jobs(job.docId).find((j) => j.id === job.id);
  const at = acceptedAt.get(job.id) ?? now?.range ?? job.range;
  acceptedAt.delete(job.id);
  if (!result.ok) {
    proofreads.rejectAll(job.docId, job.id);
    addNotice(
      { ...job, range: now?.range ?? job.range },
      {
        kind: "failed",
        message: result.message,
        action: "again",
      },
    );
  } else {
    const range = job.whole ? at : (mapGrowing(result.changes, at) ?? at);
    addNotice(
      { ...job, range },
      {
        kind: result.changes.length ? "applied" : "clean",
        count: result.changes.length,
        message: part,
        undo: result.changes.length ? result.undo : null,
        closed: result.closed,
        left: result.left,
        // Those it had that are neither made nor left out for their place
        // went stale as the writer typed, as did those before it was ready.
        stale: Math.max(
          0,
          counts.stale + counts.count - result.left - result.changes.length,
        ),
        dropped: counts.dropped ?? 0,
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

/**
 * Why a proofread of `range` (null: the whole page) can't start now, in
 * the engine's words, or null. Only what costs nothing to know: another
 * proofread on that text, or no connection. A missing key isn't a reason
 * (the button then opens Settings → AI); text with nothing to proofread is
 * said at the click.
 */
export function refusal(
  docId: string,
  markdown: string,
  range: TextRange | null,
  online: boolean,
): string | null {
  // A model on this computer needs no internet connection.
  if (!online && !aiInUse().local) return REFUSAL_TEXT.offline;
  const jobs = proofreads.jobs(docId);
  if (!jobs.length) return null;
  const asked = range && wholeWords(markdown, range);
  const hits = (job: ProofreadJob) =>
    !asked || job.whole || overlaps(job.range, asked);
  if (jobs.some((j) => j.status === "running" && hits(j)))
    return REFUSAL_TEXT.busy;
  if (jobs.some((j) => j.status === "ready" && hits(j)))
    return REFUSAL_TEXT.waiting;
  return null;
}

let lastSelection: {
  doc: unknown;
  from: number;
  to: number;
  /** The text the range is in, which proofreads follow in that view. */
  text: string;
  range: TextRange | null;
} | null = null;
/** The same for the writer's selection. The selection is read as Markdown
 *  only while the document has proofreads, and once per selection. */
export function selectionRefusal(
  docId: string,
  markdown: string,
  view: ProofreadView | null,
  online: boolean,
): string | null {
  // A model on this computer needs no internet connection.
  if (!online && !aiInUse().local) return REFUSAL_TEXT.offline;
  if (!view || !proofreads.jobs(docId).length) return null;
  const { from, to } =
    view.kind === "visual"
      ? view.editor.state.selection
      : view.source.getSelection();
  const doc = view.kind === "visual" ? view.editor.state.doc : markdown;
  if (
    lastSelection?.doc !== doc ||
    lastSelection.from !== from ||
    lastSelection.to !== to
  ) {
    const text = view.kind === "visual" ? textOf(view.editor) : markdown;
    lastSelection = { doc, from, to, text, range: selectionOf(view, text) };
  }
  return lastSelection.range
    ? refusal(docId, lastSelection.text, lastSelection.range, online)
    : null;
}

function begin(
  docId: string,
  { text: markdown, form }: { text: string; form: Form },
  range: TextRange | null,
) {
  follow(docId, markdown, form);
  // The providers set up, in their order now: the first asks, and when it
  // fails the next takes over (aiChain).
  const chain = aiChain();
  const result = proofreads.start({
    docId,
    markdown,
    range,
    provider: chain,
    // Set up enough to ask: a key, or an address and a model.
    hasKey: !!chain.finisher(),
    online: navigator.onLine || aiInUse().local,
  });
  if (result.ok) {
    chains.set(result.job.id, chain);
    // A move to another provider, or a request out longer than usual, is
    // said on the running note.
    chain.onChange(notify);
  } else {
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
export function startProofread({
  whole,
  docId,
}: {
  whole: boolean;
  /** The file the button was used in. This code may arrive after the
   *  writer has switched to another file: then a whole page is still that
   *  file's, and a selection, which is gone, starts nothing. */
  docId?: string;
}) {
  if (!host) return;
  if (!aiInUse().ready) {
    host.openAiSettings();
    return;
  }
  const open = host.openId();
  const id = docId ?? open;
  if (!whole && id !== open) return;
  const doc = host.docs().find((d) => d.id === id);
  if (!doc) return;
  const view = host.view();
  const here = view?.docId === doc.id ? view : null;
  const now = current(doc.id);
  if (!now) return;
  const range = whole ? null : selectionOf(here, now.text);
  if (!whole && !range) return;
  begin(doc.id, now, range);
}

/** Proofreading's icon while a proofread runs: the wavy mark draws in,
 *  then the tick (proofread.css). The still one is ProofreadButtons.tsx's
 *  ProofreadIcon. */
export const RunningIcon = createLucideIcon("proofread-running", [
  ["path", { d: "M3 5.5h18", key: "l" }],
  [
    "path",
    {
      d: "M2.5 15q1.42-5 2.83 0t2.83 0t2.84 0",
      pathLength: "1",
      className: "proofread-wave",
      key: "w",
    },
  ],
  [
    "path",
    {
      d: "m14 15.5 2.75 2.75 5-5.5",
      pathLength: "1",
      className: "proofread-tick",
      key: "t",
    },
  ],
]);

/** A file's mark in the file panel: a moving icon while a proofread runs
 *  in it, a dot when one ended while it wasn't open. */
export function TreeMark({ docId }: { docId: string }) {
  if (running(docId))
    return (
      <span
        className="tree-proofread running"
        role="img"
        aria-label="AI proofread in progress"
        title="AI proofread in progress"
      >
        <RunningIcon size={13} />
      </span>
    );
  if (finished(docId))
    return (
      <span
        className="tree-proofread finished"
        role="img"
        aria-label="AI proofread finished"
        title="AI proofread finished"
      />
    );
  return null;
}

/** Whether a proofread runs in the document (the file panel). */
export const running = (docId: string) => proofreads.running(docId);
/** Whether a proofread ended in the document while it wasn't open, or
 *  its suggestions wait there while it isn't. */
export const finished = (docId: string) =>
  unseen.has(docId) ||
  (host?.openId() !== docId && proofreads.suggestions(docId).length > 0);
/** Switches the open file to the Markdown source view, where every fix
 *  can be made; a review stays open there. */
export const openSourceView = () => host?.openSource();
/** What to say about a ready proofread some of whose parts failed. */
export const partFailure = (jobId: string) => partFailures.get(jobId);

function dismiss(id: string) {
  dropNotice(id);
  notify();
}

function retry(n: ProofreadNotice) {
  const now = current(n.docId);
  if (!now) return;
  dropNotice(n.id);
  // The item's place is in the text proofreads follow now; the providers
  // in their order as it is now.
  begin(n.docId, now, n.whole ? null : n.range);
  notify();
}

/**
 * The view where Undo in the item can take the edits back now, or null:
 * the kind of view that made them, showing the file, with its own text
 * just as the edits left it. The button shows, and Undo acts, by this one
 * check. Elsewhere the text from before is in History.
 */
function undoView(n: ProofreadNotice): ProofreadView | null {
  const u = n.undo;
  if (!u || !host || host.openId() !== n.docId) return null;
  const view = host.view();
  if (!view || view.docId !== n.docId || view.kind !== u.view) return null;
  // The app's copy of the text first, which costs nothing to compare: it
  // differs as soon as the writer has typed.
  if (host.docs().find((d) => d.id === n.docId)?.markdown !== u.text)
    return null;
  if (view.kind === "source")
    return u.view === "source" && view.source.getMarkdown() === u.text
      ? view
      : null;
  return u.view === "visual" && canUndoInEditor(view.editor, u.editor)
    ? view
    : null;
}

/** Takes a proofread's edits back with the reverse changes, as a new step
 *  the writer can undo in turn. */
function undo(n: ProofreadNotice) {
  const view = undoView(n);
  const u = n.undo;
  if (!view || !u) return;
  if (view.kind === "source" && u.view === "source")
    view.source.applyChanges(u.changes);
  else if (
    !(view.kind === "visual" && u.view === "visual") ||
    !undoInEditor(view.editor, u.editor)
  ) {
    notices.set(n.id, { ...n, undo: null });
    notify();
    return;
  }
  dismiss(n.id);
}

/** Back to the writing, after a button of an item that had the keyboard's
 *  focus took the item away. */
export function focusWriting() {
  const view = host?.view();
  if (view?.kind === "visual" && !view.editor.isDestroyed)
    view.editor.view.focus();
  else if (view?.kind === "source") view.source.focus();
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
  mapOf: () => ReturnType<typeof editorMap>,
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
  const map = mapOf();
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

/** An item's width (proofread.css). */
const ITEM_WIDTH = 216;
/** The items' least distance from the text's right edge: clear of the
 *  column of the selection buttons. */
const ITEM_LEFT = 48;
/** Room the items take to the right of the text: an item centred between
 *  the text and the edge of the view, as far from either. */
const ITEM_ROOM = 2 * ITEM_LEFT + ITEM_WIDTH;
/** While the writer types, places are read again at most this often. */
const MEASURE_MS = 150;

/**
 * Every proofread of the open document, drawn over the page: a calm
 * moving overlay on the blocks while it runs, and to the right of the
 * text an item that says how it goes. The
 * items sit in the margin, as comment cards do; where there is no room
 * for them (phones, narrow windows), at the text's right edge.
 */
/** What the layer draws for a document: its proofreads and items. */
const entriesOf = (docId: string): Entry[] => [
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

export function ProofreadLayer({
  docId,
  markdown: stored,
  view,
}: {
  docId: string;
  markdown: string;
  view: ProofreadView | null;
}) {
  useVersion();
  // The text the view shows, which its proofreads follow.
  const markdown = proofreadText(docId) ?? stored;
  const layer = useRef<HTMLDivElement>(null);
  const items = useRef(new Map<string, HTMLDivElement>());
  const entries = entriesOf(docId);
  const [places, setPlaces] = useState<{
    wide: boolean;
    /** The items' left edge, from the text's right edge. */
    left: number;
    at: Record<string, Place | null>;
  }>({ wide: true, left: ITEM_LEFT, at: {} });
  const [opened, setOpened] = useState<string | null>(null);
  const keys = entries.map((e) => e.key).join(",");
  const latest = useRef({ docId, entries, markdown, view });
  latest.current = { docId, entries, markdown, view };

  // Where each range is, and whether the margin has room for the items.
  // Reading the editor's places costs time in proportion to the text, so
  // while the writer types it is done at most every MEASURE_MS, in an
  // animation frame, and not at all for an edit below every range.
  const measured = useRef<{ markdown: string; at: number }>({
    markdown: "",
    at: 0,
  });
  const timer = useRef(0);
  const measure = () => {
    const el = layer.current;
    const scroller = el?.closest<HTMLElement>(".document-scroll");
    const article = el?.parentElement;
    if (!el || !scroller || !article) return;
    // Read now, not from the last drawing: a switch of view has just
    // brought every range to the new view's text.
    // The open document's, also when a resize calls the first drawing's
    // measure after the writer has opened another file.
    const { docId, view } = latest.current;
    const entries = entriesOf(docId);
    const markdown = proofreadText(docId) ?? latest.current.markdown;
    measured.current = { markdown, at: performance.now() };
    const style = getComputedStyle(article);
    const gutter = parseFloat(style.paddingRight) || 0;
    const width = parseFloat(style.maxWidth) || article.offsetWidth;
    const free = Math.max(0, scroller.clientWidth - width);
    // The room right of the text, to the edge of the view.
    let room = free / 2 + gutter;
    let wide = room >= ITEM_ROOM;
    if (!wide && entries.length && free + gutter >= ITEM_ROOM) {
      // The writing moves left as far as it needs to, as for comments.
      scroller.dataset.proofreadRoom = "";
      scroller.style.setProperty(
        "--proofread-room",
        `${Math.ceil(ITEM_ROOM - gutter - free / 2)}px`,
      );
      wide = true;
      room = ITEM_ROOM;
    } else {
      delete scroller.dataset.proofreadRoom;
      scroller.style.removeProperty("--proofread-room");
    }
    const origin = el.getBoundingClientRect().top;
    let map: ReturnType<typeof editorMap> | null = null;
    const mapOf = () =>
      (map ??= editorMap(
        (view as Extract<ProofreadView, { kind: "visual" }>).editor,
        markdown,
      ));
    const at: Record<string, Place | null> = {};
    for (const entry of entries)
      // The item of ended proofreads stands for no text.
      at[entry.key] =
        view && entry.notice?.kind !== "ended"
          ? placeOf(view, markdown, entry, origin, mapOf)
          : null;
    // Centred in that room.
    const left = Math.round(Math.max(ITEM_LEFT, (room - ITEM_WIDTH) / 2));
    setPlaces((old) =>
      JSON.stringify(old) === JSON.stringify({ wide, left, at })
        ? old
        : { wide, left, at },
    );
  };
  const schedule = () => {
    if (timer.current) return;
    const wait = Math.max(
      0,
      MEASURE_MS - (performance.now() - measured.current.at),
    );
    timer.current = window.setTimeout(
      () =>
        requestAnimationFrame(() => {
          timer.current = 0;
          measure();
        }),
      wait,
    );
  };
  // Another editor: the ranges move to the text it shows (the view decides
  // which text the proofreads follow), before they are measured below, and
  // Undo that belonged to the one before is let go.
  useLayoutEffect(() => {
    sync();
    if (releaseUndos()) notify();
  }, [view]);
  // A proofread or an item came or went, or the editor changed: at once.
  useLayoutEffect(measure, [keys, view]);
  // The text changed.
  useLayoutEffect(() => {
    const before = measured.current.markdown;
    if (before === markdown) return;
    const ends = entries.map((e) => (e.whole ? Infinity : e.range.to));
    const end = Math.max(0, ...ends);
    // Nothing moves above an edit: one below every range changes nothing.
    if (
      end < markdown.length &&
      end < before.length &&
      before.slice(0, end + 1) === markdown.slice(0, end + 1)
    )
      return;
    schedule();
  }, [markdown]);
  useEffect(() => {
    const el = layer.current;
    const scroller = el?.closest<HTMLElement>(".document-scroll");
    const article = el?.parentElement;
    if (!scroller || !article) return;
    // A change of size moves what is below it: an image that loads, a
    // window made narrower. Measured at most every MEASURE_MS.
    const observer = new ResizeObserver(schedule);
    observer.observe(article);
    observer.observe(scroller);
    return () => {
      observer.disconnect();
      clearTimeout(timer.current);
      timer.current = 0;
      delete scroller.dataset.proofreadRoom;
      scroller.style.removeProperty("--proofread-room");
    };
  }, []);

  // Each item stays in view while its text is, and below the one above it.
  useLayoutEffect(() => {
    const el = layer.current;
    const scroller = el?.closest<HTMLElement>(".document-scroll");
    if (!el || !scroller) return;
    const position = () => {
      const origin = el.getBoundingClientRect().top;
      const viewTop = scroller.getBoundingClientRect().top - origin + 12;
      let below = -Infinity;
      // How tall a card may be: the view, less room above and below it.
      el.style.setProperty("--proofread-view", `${scroller.clientHeight}px`);
      // The bottom of the view for a review card at the text's edge: above
      // the floating formatting bar, where that covers the text. Looked up
      // only when such a card is placed.
      let viewBottom: number | undefined;
      const reviewBottom = () => {
        const bar = document
          .querySelector(".formatbar")
          ?.getBoundingClientRect();
        const end = scroller.getBoundingClientRect().bottom;
        return (bar && bar.height && bar.top < end ? bar.top : end) - origin;
      };
      const sorted = entries
        .map((e) => ({ e, p: places.at[e.key] }))
        .sort((a, b) => (a.p?.top ?? 0) - (b.p?.top ?? 0));
      for (const { e, p } of sorted) {
        const item = items.current.get(e.key);
        if (!item) continue;
        const height = item.offsetHeight;
        const top = p ? p.top : 0;
        const bottom = p ? p.bottom : 0;
        // At the text's edge a card goes below its text, not over it; a
        // review there stays at the bottom of the view while its text is.
        // A review card is kept in view once its text is reached, however
        // far the page scrolls, with its list scrolling inside it.
        const wanted = places.wide
          ? item.classList.contains("review")
            ? Math.max(top, viewTop)
            : Math.max(top, Math.min(viewTop, bottom - height))
          : item.classList.contains("round")
            ? Math.max(top, Math.min(viewTop, bottom - height))
            : item.classList.contains("review")
              ? // Below the whole paragraph, so no line of the text being
                // judged is under it; up from the view's bottom no higher.
                Math.min(
                  Math.max(bottom, p?.blockBottom ?? bottom) + 6,
                  Math.max(
                    top + 24,
                    (viewBottom ??= reviewBottom()) - height - 8,
                  ),
                )
              : bottom + 6;
        const at = Math.max(wanted, below + 8);
        item.style.top = `${at}px`;
        below = at + height;
      }
    };
    position();
    // A comment card opened or closed hides the review or brings it back.
    const article = el.parentElement!;
    let margin: Element | null = null;
    const comments = () => {
      const now = article.querySelector(".comment-margin");
      if (now && now !== margin)
        moved.observe(now, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ["class"],
        });
      margin = now;
      commentCardOpen(!!now?.querySelector(".comment-card:not(.leaving)"));
    };
    const moved = new MutationObserver(comments);
    moved.observe(article, { childList: true });
    comments();
    // A window made taller or shorter moves the view's bottom.
    const resized = new ResizeObserver(() => position());
    resized.observe(scroller);
    // While the page scrolls the items keep their place on screen at once,
    // not gliding after it, so a button under the pointer stays there.
    let still = 0;
    const scrolled = () => {
      el.dataset.scrolling = "";
      clearTimeout(still);
      still = window.setTimeout(() => delete el.dataset.scrolling, 150);
      position();
    };
    scroller.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      clearTimeout(still);
      moved.disconnect();
      resized.disconnect();
      scroller.removeEventListener("scroll", scrolled);
    };
  });

  return (
    <div
      ref={layer}
      className={cn("proofread-layer", !places.wide && "compact")}
      style={{ "--proofread-left": `${places.left}px` } as React.CSSProperties}
    >
      <ReviewMarks docId={docId} markdown={markdown} view={view} />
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

/** How long a note that only reports an outcome stays, in seconds, while
 *  the pointer and the focus are elsewhere; one with Undo a little longer.
 *  Once it goes, the editor's Undo and History still take the edits back. */
export const NOTE_SECONDS = 6;
export const UNDO_NOTE_SECONDS = 10;
/** How long a note takes to go, in milliseconds (the proofreading
 *  styles' `.proofread-item.leaving`). */
const NOTE_LEAVING = 240;

/**
 * A note's element is about to leave the page (it went by itself, was
 * closed, or a new card took its place): a copy stays where it was for a
 * moment and goes the way notes come in, so it never just vanishes. Not
 * with reduced motion. The copy is hidden from screen readers and can't
 * be used.
 */
function leaveBehind(el: HTMLElement, id: string) {
  const layer = el.closest(".proofread-layer");
  if (!layer || !el.isConnected) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const at = el.getBoundingClientRect();
  const from = layer.getBoundingClientRect();
  const copy = el.cloneNode(true) as HTMLElement;
  copy.classList.add("leaving");
  copy.removeAttribute("role");
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  Object.assign(copy.style, {
    left: `${at.left - from.left}px`,
    top: `${at.top - from.top}px`,
    width: `${at.width}px`,
  });
  // Only if the note has really gone: one drawn anew (another element for
  // the same note) stays as it is.
  requestAnimationFrame(() => {
    if (notices.has(id) || !layer.isConnected) return;
    layer.append(copy);
    window.setTimeout(() => copy.remove(), NOTE_LEAVING + 60);
  });
}

/**
 * How many seconds a note stays before it goes by itself, or 0 when it
 * stays until closed. It goes when it only reports an outcome: corrections
 * decided one by one, none found, which provider finished it (NOTE_SECONDS),
 * or edits made with Undo in it (UNDO_NOTE_SECONDS). A failure, a proofread
 * a change of view ended, a note with History, Try again or Settings → AI,
 * and one saying suggestions couldn't be made or went away stay.
 */
export function goesByItself(n: ProofreadNotice, canUndo: boolean) {
  const outcome =
    (n.kind === "reviewed" ||
      ((n.kind === "applied" || n.kind === "clean") && !n.message)) &&
    !n.action &&
    n.left === 0 &&
    n.stale === 0 &&
    !n.dropped;
  if (!outcome) return 0;
  if (n.count === 0) return NOTE_SECONDS;
  return canUndo ? UNDO_NOTE_SECONDS : 0;
}

/**
 * A note that goes by itself (goesByItself): after `seconds`, paused
 * while the pointer is over it or the focus is in it, then a short fade
 * (none with reduced motion). Gives the note's handlers and whether it is
 * fading. Its going isn't announced: the note was said once already.
 */
function useGoing(notice: ProofreadNotice | undefined, seconds: number) {
  const goes = seconds > 0;
  const control = useRef<{
    hold: (what: "pointer" | "focus", on: boolean) => void;
  }>({ hold: () => {} });
  const id = notice?.id;
  useEffect(() => {
    if (!id || !goes) {
      control.current = { hold: () => {} };
      return;
    }
    let left = seconds * 1000;
    let since = 0;
    let timer: number | undefined;
    const held = { pointer: false, focus: false };
    const run = () => {
      if (timer !== undefined || held.pointer || held.focus) return;
      since = Date.now();
      timer = window.setTimeout(
        () => {
          timer = undefined;
          dismiss(id);
        },
        Math.max(0, left),
      );
    };
    control.current = {
      hold(what, on) {
        held[what] = on;
        if (!on) return run();
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
          left -= Date.now() - since;
        }
      },
    };
    run();
    return () => clearTimeout(timer);
  }, [id, goes, seconds]);
  const hold = (what: "pointer" | "focus", on: boolean) =>
    control.current.hold(what, on);
  return {
    handlers: goes
      ? {
          onPointerEnter: () => hold("pointer", true),
          onPointerLeave: () => hold("pointer", false),
          onFocus: () => hold("focus", true),
          onBlur: (event: React.FocusEvent<HTMLDivElement>) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node))
              hold("focus", false);
          },
        }
      : {},
  };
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
  // The note drawn last: when it leaves, it goes gently (leaveBehind).
  // One callback for the item's life, so a redraw doesn't count as leaving.
  const outer = useRef(ref);
  outer.current = ref;
  const noteEl = useRef<HTMLDivElement | null>(null);
  const [noteRef] = useState(() => (el: HTMLDivElement | null) => {
    const id = noteEl.current?.dataset.notice;
    if (!el && noteEl.current && id) leaveBehind(noteEl.current, id);
    noteEl.current = el;
    outer.current(el);
  });
  const going = useGoing(
    notice,
    !job && notice
      ? goesByItself(notice, notice.count > 0 && !!undoView(notice))
      : 0,
  );
  if (job?.status === "running") {
    const text = `Proofreading${
      job.pieces > 1 ? ` (${job.piecesDone} of ${job.pieces} parts)` : ""
    }`;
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
            <RunningIcon size={16} className="proofread-spin" />
          </button>
        </div>
      );
    return (
      <div ref={ref} className="proofread-item running" role="status">
        <span className="proofread-text">
          <RunningIcon size={14} className="proofread-spin" />
          <span>
            {chains.get(job.id)?.moved()
              ? `Proofreading with ${chains.get(job.id)!.finisher()?.name}`
              : "Proofreading"}
          </span>
          {chains.get(job.id)?.slow() && (
            <small>Taking longer than usual</small>
          )}
          {job.pieces > 1 && (
            <small>
              {job.piecesDone} of {job.pieces}
              <span className="sr-only"> parts</span>
            </small>
          )}
        </span>
        <ItemButton
          label="Cancel proofread"
          onClick={thenWriting(() => {
            open(false);
            proofreads.cancel(job.id);
          })}
        >
          <X size={14} />
        </ItemButton>
        <span
          className={cn("proofread-bar", job.pieces <= 1 && "waiting")}
          aria-hidden
        >
          <span
            style={
              job.pieces > 1
                ? { width: `${(100 * job.piecesDone) / job.pieces}%` }
                : undefined
            }
          />
        </span>
      </div>
    );
  }
  if (job) return <ReviewCard job={job} itemRef={ref} />;
  if (!notice || commentIsOpen()) return null;
  const canUndo = notice.count > 0 && !!undoView(notice);
  const text =
    notice.kind === "failed" ||
    notice.kind === "reviewed" ||
    notice.kind === "ended"
      ? notice.message
      : noticeText(notice, canUndo);
  return (
    <div
      ref={noteRef}
      data-notice={notice.id}
      className={cn("proofread-item", notice.kind)}
      role={notice.kind === "failed" ? "alert" : "status"}
      {...going.handlers}
    >
      <span className="proofread-text">
        {text}{" "}
        {canUndo && (
          <button
            type="button"
            className="proofread-link"
            onMouseDown={(event) => event.preventDefault()}
            onClick={thenWriting(() => undo(notice))}
          >
            Undo
          </button>
        )}
        {notice.count > 0 && !canUndo && (
          <button
            type="button"
            className="proofread-link"
            onClick={() => host?.openHistory()}
          >
            History
          </button>
        )}
        {notice.action === "again" && (
          <button
            type="button"
            className="proofread-link"
            onMouseDown={(event) => event.preventDefault()}
            onClick={thenWriting(() => retry(notice))}
          >
            {notice.kind === "ended" ? "Proofread again" : "Try again"}
          </button>
        )}
        {notice.action === "settings" && (
          <button
            type="button"
            className="proofread-link"
            onClick={() => host?.openAiSettings()}
          >
            Settings → AI
          </button>
        )}
        {(notice.kind === "applied" || notice.kind === "clean") &&
          notice.message && <small>{notice.message}</small>}
        {notice.via && <small>Proofread with {notice.via}</small>}
      </span>
      <ItemButton
        label="Dismiss"
        onClick={thenWriting(() => dismiss(notice.id))}
      >
        <X size={14} />
      </ItemButton>
    </div>
  );
}

/** A button's action that takes its item away: when the button had the
 *  keyboard's focus, the focus goes back to the writing. */
const thenWriting =
  (action: () => void) => (event: React.MouseEvent<HTMLElement>) => {
    const focused = event.currentTarget.contains(document.activeElement);
    action();
    if (focused) focusWriting();
  };

function ItemButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: (event: React.MouseEvent<HTMLElement>) => void;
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
