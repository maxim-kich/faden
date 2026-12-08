// Running proofreads and the suggestions they leave, per document, and the
// rules between them: never two proofreads on the same text, nothing beside
// a whole-page one, never a new set of suggestions on text whose last set
// still waits. Everything follows the writer's edits (textChanges.ts), and
// a suggestion whose original words were edited is dropped, never applied.
//
// Given a store (proofreadKeep.ts), it keeps each file's waiting
// suggestions, and nothing else: `restore` brings them back after a
// reload, and `reform` places them again in a text that isn't a change of
// the one they were in (the other view's form of the file). A running
// proofread is never kept.
import { AiError, aiErrorText, type AiEdits, type AiProvider } from "./ai";
import {
  proofread as proofreadText,
  isProtected,
  proofreadBlocks,
  protectedRanges,
  wholeWords,
  type ProofreadEdit,
  type ProofreadResult,
} from "./proofread";
import {
  keepOf,
  placeKept,
  type KeptFile,
  type ProofreadStore,
} from "./proofreadKeep";
import { uid } from "../id";
import {
  applyChanges,
  changesBetween,
  mapExact,
  mapGrowing,
  mapPos,
  overlaps,
  type TextChange,
  type TextRange,
} from "./textChanges";

export type ProofreadJob = {
  id: string;
  docId: string;
  /** The whole document, rather than a selection. */
  whole: boolean;
  /** The text it covers, in the document's Markdown now. */
  range: TextRange;
  /** Running: asked and waiting for the answer. Ready: its suggestions
   *  wait for the writer. A job with neither is gone. */
  status: "running" | "ready";
  /** Requests it makes, and how many have answered or failed. */
  pieces: number;
  piecesDone: number;
};

export type Suggestion = ProofreadEdit & {
  id: string;
  docId: string;
  jobId: string;
};

/** Why a proofread can't start, in words the screen shows. */
export type ProofreadRefusal = {
  kind: "busy" | "waiting" | "no-key" | "offline" | "empty";
  reason: string;
};

export const REFUSAL_TEXT: Record<ProofreadRefusal["kind"], string> = {
  busy: "A proofread is in progress.",
  waiting: "Suggestions from a proofread here are waiting for your decision.",
  "no-key": aiErrorText("no-key"),
  offline: "Proofreading needs an internet connection.",
  empty: "There is nothing here to proofread.",
};

/** Text changes for the screen to make as one undoable step. */
export type ProofreadApply = {
  docId: string;
  /** The Markdown the changes are for. */
  before: string;
  /** Sorted, not overlapping, positions in `before`. */
  changes: TextChange[];
  /** `before` with the changes made. */
  after: string;
  /** The suggestions they come from, in text order. */
  applied: Suggestion[];
};

export type ProofreadEvent =
  | { type: "started"; job: ProofreadJob }
  /** Suggestions arrived. `auto`: Settings → AI said Auto as they
   *  arrived, so the screen applies them now with
   *  `acceptAll(docId, markdown, job.id)`. */
  | {
      type: "ready";
      job: ProofreadJob;
      count: number;
      auto: boolean;
      failed: PartFailure | null;
      /** Suggestions left out because the text changed meanwhile. */
      stale: number;
      /** Changes the model made that weren't offered (too big, beside a
       *  formatting mark and the like). */
      dropped: number;
    }
  /** Finished with nothing to suggest (or all of it went stale). */
  | {
      type: "done";
      job: ProofreadJob;
      failed: PartFailure | null;
      /** Suggestions left out because the text changed meanwhile. */
      stale: number;
      /** Changes the model made that weren't offered (too big, beside a
       *  formatting mark and the like). */
      dropped: number;
    }
  /** Every request failed. */
  | {
      type: "failed";
      job: ProofreadJob;
      message: string;
      kind: string;
      /** The reply couldn't be read (AiError's `unreadable`). */
      unreadable?: boolean;
    }
  | { type: "cancelled"; job: ProofreadJob }
  /** Suggestions were accepted, rejected or went stale; ranges moved. */
  | { type: "changed"; docId: string }
  /** Kept suggestions are back after a reload: `count` of them, ready. */
  | { type: "restored"; job: ProofreadJob; count: number };

/** How long after the writer's last change a record is written again. */
export const KEEP_QUIET_MS = 1000;

/** Some parts of a proofread failed; the others' suggestions stand. */
export type PartFailure = { parts: number; message: string };

type Doc = {
  markdown: string;
  jobs: Map<string, ProofreadJob>;
  suggestions: Map<string, Suggestion>;
};
// Whether the character at `at` belongs to a word.
const wordAt = (text: string, at: number) =>
  at >= 0 && at < text.length && /[\p{L}\p{N}\p{M}'’]/u.test(text[at]);

/** How a suggestion's edges meet the text around it: whether a word goes
 *  on past each end. "Teh" typed on into "Tehh" is no longer the word the
 *  suggestion was for, though "Teh" is still there. */
const edgesOf = (text: string, s: TextRange) =>
  `${wordAt(text, s.from - 1) ? 1 : 0}${wordAt(text, s.to) ? 1 : 0}`;

/** Whether `range` lies within `outer`. */
const inside = (range: TextRange, outer: TextRange) =>
  range.from >= outer.from && range.to <= outer.to;

type Running = {
  controller: AbortController;
  /** The Markdown as it was asked about. */
  asked: string;
  /** Every change since, to bring its answer up to date. */
  log: TextChange[][];
  /** What was asked, in `asked` (null: all of it). */
  range: TextRange | null;
};

export type Proofreads = ReturnType<typeof createProofreads>;

/**
 * The proofreads of every document. One per app. `edits` reads Settings →
 * AI's Approve or Auto at the moment an answer arrives. `run` asks the
 * model (proofread.ts by default; a test passes a fake).
 */
export function createProofreads({
  edits = () => "approve",
  run = proofreadText,
  newId = uid,
  store,
  quiet = KEEP_QUIET_MS,
  now = Date.now,
}: {
  edits?: () => AiEdits;
  run?: typeof proofreadText;
  newId?: () => string;
  /** Where waiting suggestions are kept across reloads; none: in
   *  memory only. */
  store?: ProofreadStore;
  /** How long after the last change a record is written. */
  quiet?: number;
  now?: () => number;
} = {}) {
  const docs = new Map<string, Doc>();
  const running = new Map<string, Running>();
  const listeners = new Set<(event: ProofreadEvent) => void>();
  let version = 0;
  const emit = (event: ProofreadEvent) => {
    version++;
    for (const listener of [...listeners]) listener(event);
    // After the screen has heard.
    keepDoc("docId" in event ? event.docId : event.job.docId);
  };

  /** Documents whose record waits to be written, and those that may have
   *  one. */
  const due = new Set<string>();
  const written = new Set<string>();
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  /** Writes the document's record once the writer pauses (`quiet`), or
   *  at once when the page goes (`flush`). */
  function keepDoc(docId: string) {
    if (!store || (!docs.get(docId)?.suggestions.size && !written.has(docId)))
      return;
    due.add(docId);
    clearTimeout(quietTimer);
    quietTimer = setTimeout(flush, quiet);
  }
  /** Writes every record that waits, now: the waiting suggestions with
   *  the lines they are in, or none. A store that fails is let be: the
   *  suggestions stay in memory. */
  function flush() {
    clearTimeout(quietTimer);
    if (!store) return;
    for (const docId of due) {
      const doc = docs.get(docId);
      if (doc?.suggestions.size) {
        written.add(docId);
        void store.put(docId, kept(docId, doc)).catch(() => {});
      } else if (written.delete(docId))
        void store.remove(docId).catch(() => {});
    }
    due.clear();
  }
  /** The document's record: its waiting suggestions, in its text now. */
  const kept = (docId: string, doc: Doc) =>
    keepOf(
      docId,
      doc.markdown,
      [...doc.suggestions.values()].map(({ docId: _d, ...s }) => ({
        ...s,
        whole: !!doc.jobs.get(s.jobId)?.whole,
      })),
      now(),
    );

  /**
   * Puts kept suggestions in the document, whose text is `markdown`: each
   * only where its line is, exactly and once (placeKept). Each proofread
   * comes back ready, covering the whole page or the lines its suggestions
   * are in. Gives the jobs back and how many suggestions were dropped.
   */
  function place(
    docId: string,
    markdown: string,
    record: Pick<KeptFile, "lines" | "suggestions">,
  ) {
    let doc = docs.get(docId);
    if (!doc) {
      doc = { markdown, jobs: new Map(), suggestions: new Map() };
      docs.set(docId, doc);
    }
    const { placed } = placeKept(record, markdown);
    const protect = protectedRanges(markdown);
    const found: Suggestion[] = [];
    for (const { whole: _w, ...s } of placed.sort((a, b) => a.from - b.from))
      if (
        !isProtected(s, protect) &&
        ![...doc.suggestions.values(), ...found].some((t) => overlaps(t, s)) &&
        // Never beside a proofread there now.
        ![...doc.jobs.values()].some((j) => j.whole || overlaps(j.range, s))
      )
        found.push({ ...s, docId });
    const jobs: ProofreadJob[] = [];
    for (const s of found) {
      const whole = placed.some((p) => p.jobId === s.jobId && p.whole);
      const end = markdown.indexOf("\n", s.to);
      const lines = {
        from: markdown.lastIndexOf("\n", s.from - 1) + 1,
        to: end === -1 ? markdown.length : end,
      };
      let job = jobs.find((j) => j.id === s.jobId);
      if (!job) {
        job = {
          id: s.jobId,
          docId,
          whole,
          range: whole ? { from: 0, to: markdown.length } : lines,
          status: "ready",
          pieces: 0,
          piecesDone: 0,
        };
        jobs.push(job);
      } else if (!whole)
        job.range = {
          from: Math.min(job.range.from, lines.from),
          to: Math.max(job.range.to, lines.to),
        };
      doc.suggestions.set(s.id, s);
    }
    for (const job of jobs) doc.jobs.set(job.id, job);
    forget(docId);
    return { jobs, dropped: record.suggestions.length - found.length };
  }

  const forget = (docId: string) => {
    const doc = docs.get(docId);
    if (doc && !doc.jobs.size && !doc.suggestions.size) docs.delete(docId);
  };

  /** Why a proofread of `range` (null: the whole document) can't start
   *  now, or null when it can. A selection counts as widened to whole
   *  words, as `start` widens it. Changes nothing, so a screen may ask it
   *  while drawing; `markdown` is the document now, whose edits `edited`
   *  has had. */
  function check(
    docId: string,
    markdown: string,
    range: TextRange | null,
    env: { hasKey: boolean; online: boolean },
  ): ProofreadRefusal | null {
    const refuse = (kind: ProofreadRefusal["kind"]) => ({
      kind,
      reason: REFUSAL_TEXT[kind],
    });
    if (range) range = wholeWords(markdown, range);
    const doc = docs.get(docId);
    if (doc) {
      const jobs = [...doc.jobs.values()];
      const hits = (job: ProofreadJob) =>
        !range || job.whole || overlaps(job.range, range);
      if (jobs.some((j) => j.status === "running" && hits(j)))
        return refuse("busy");
      if (jobs.some((j) => j.status === "ready" && hits(j)))
        return refuse("waiting");
    }
    if (!env.hasKey) return refuse("no-key");
    if (!env.online) return refuse("offline");
    if (!proofreadBlocks(markdown, range ?? undefined).length)
      return refuse("empty");
    return null;
  }

  /**
   * Starts a proofread of `range` of the document (null: all of it), or
   * says why it can't. The answer comes as a "ready", "done" or "failed"
   * event; the job follows the writer's edits meanwhile, as long as the
   * screen reports them with `edited`.
   */
  function start({
    docId,
    markdown,
    range,
    provider,
    hasKey,
    online,
  }: {
    docId: string;
    markdown: string;
    range: TextRange | null;
    provider: AiProvider;
    hasKey: boolean;
    online: boolean;
  }):
    { ok: true; job: ProofreadJob } | { ok: false; refusal: ProofreadRefusal } {
    edited(docId, markdown);
    const refusal = check(docId, markdown, range, { hasKey, online });
    if (range) range = wholeWords(markdown, range);
    if (refusal) return { ok: false, refusal };
    let doc = docs.get(docId);
    if (!doc) {
      doc = { markdown, jobs: new Map(), suggestions: new Map() };
      docs.set(docId, doc);
    }
    const asked = range ?? { from: 0, to: markdown.length };
    const job: ProofreadJob = {
      id: newId(),
      docId,
      whole: !range,
      range: asked,
      status: "running",
      pieces: 0,
      piecesDone: 0,
    };
    doc.jobs.set(job.id, job);
    const state: Running = {
      controller: new AbortController(),
      asked: markdown,
      log: [],
      range,
    };
    running.set(job.id, state);
    emit({ type: "started", job });
    launch(job, state, provider);
    return { ok: true, job: doc.jobs.get(job.id)! };
  }

  /** Asks the model about a running job's pieces not yet done. */
  function launch(job: ProofreadJob, state: Running, provider: AiProvider) {
    run(provider, state.asked, {
      range: state.range ?? undefined,
      signal: state.controller.signal,
      onPiece: (done, of) => {
        if (running.get(job.id) !== state) return;
        update(job, { piecesDone: done, pieces: of });
        emit({ type: "changed", docId: job.docId });
      },
    }).then(
      (result) => finish(job.id, result),
      (error: unknown) => fail(job.id, error),
    );
  }

  /** Jobs are replaced, never changed, so a screen can compare them. */
  function update(job: ProofreadJob, change: Partial<ProofreadJob>) {
    const doc = docs.get(job.docId);
    const now = doc?.jobs.get(job.id);
    if (!doc || !now) return;
    doc.jobs.set(job.id, { ...now, ...change });
  }

  function finish(jobId: string, result: ProofreadResult) {
    const state = running.get(jobId);
    if (!state) return;
    running.delete(jobId);
    const dropped = result.dropped ?? 0;
    const job = findJob(jobId);
    if (!job) return;
    const doc = docs.get(job.docId)!;
    const failed: PartFailure | null = result.failures.length
      ? {
          parts: result.failures.length,
          message: result.failures[0].error.message,
        }
      : null;
    if (!result.answered && result.failures.length) {
      doc.jobs.delete(jobId);
      forget(job.docId);
      const error = result.failures[0].error;
      emit({
        type: "failed",
        job,
        message: error.message,
        kind: error.kind,
        unreadable: error.unreadable,
      });
      return;
    }
    // The answer is about the text as it was asked: carry each edit over
    // every change since, and keep it only if its words are untouched.
    const waiting = [...doc.suggestions.values()];
    const protect = protectedRanges(doc.markdown);
    const found: Suggestion[] = [];
    for (const edit of result.edits) {
      let range: TextRange | null = edit;
      for (const changes of state.log) {
        range = mapExact(changes, range);
        if (!range) break;
      }
      if (
        !range ||
        doc.markdown.slice(range.from, range.to) !== edit.original ||
        edgesOf(doc.markdown, range) !== edgesOf(state.asked, edit) ||
        !inside(range, job.range) ||
        isProtected(range, protect) ||
        waiting.some((s) => overlaps(s, range!))
      )
        continue;
      found.push({ ...edit, ...range, id: newId(), docId: job.docId, jobId });
    }
    // With no change since it was asked, nothing was left out for that.
    const stale = state.log.length ? result.edits.length - found.length : 0;
    const ready = {
      ...job,
      status: "ready" as const,
      piecesDone: result.pieces,
    };
    if (!found.length) {
      doc.jobs.delete(jobId);
      forget(job.docId);
      emit({ type: "done", job: ready, failed, stale, dropped });
      return;
    }
    doc.jobs.set(jobId, ready);
    for (const s of found) doc.suggestions.set(s.id, s);
    emit({
      type: "ready",
      job: ready,
      count: found.length,
      auto: edits() === "auto",
      failed,
      stale,
      dropped,
    });
  }

  function fail(jobId: string, error: unknown) {
    if (!running.delete(jobId)) return;
    const job = findJob(jobId);
    if (!job) return;
    docs.get(job.docId)!.jobs.delete(jobId);
    forget(job.docId);
    const e = error instanceof AiError ? error : new AiError("other");
    emit({
      type: "failed",
      job,
      message: e.message,
      kind: e.kind,
      unreadable: e.unreadable,
    });
  }

  /** Stops a running proofread. Its requests are aborted; nothing of it
   *  stays. */
  function cancel(jobId: string) {
    const state = running.get(jobId);
    const job = findJob(jobId);
    if (!state || !job) return false;
    running.delete(jobId);
    state.controller.abort();
    docs.get(job.docId)!.jobs.delete(jobId);
    forget(job.docId);
    emit({ type: "cancelled", job });
    return true;
  }

  function findJob(jobId: string) {
    for (const doc of docs.values()) {
      const job = doc.jobs.get(jobId);
      if (job) return job;
    }
    return null;
  }

  /**
   * The document's Markdown changed: by the writer, by an accepted
   * suggestion, or while closed. Running jobs and waiting suggestions move
   * with the text; a suggestion whose original words changed is dropped.
   * Call it with every new version of a document that has proofreads.
   */
  function edited(docId: string, markdown: string) {
    const doc = docs.get(docId);
    if (!doc || doc.markdown === markdown) return;
    move(doc, changesBetween(doc.markdown, markdown), markdown);
    forget(docId);
    emit({ type: "changed", docId });
  }

  /** Carries jobs and suggestions over `changes`, which make `markdown`
   *  of the document's text. A suggestion whose words or edges changed is
   *  dropped. */
  function move(doc: Doc, changes: TextChange[], markdown: string) {
    const before = doc.markdown;
    doc.markdown = markdown;
    for (const job of doc.jobs.values()) {
      running.get(job.id)?.log.push(changes);
      // A whole-page proofread keeps covering the whole page; a selection's
      // grows and shrinks with the text, down to an empty place.
      const at = mapPos(changes, job.range.from, 1);
      const range = job.whole
        ? { from: 0, to: markdown.length }
        : (mapGrowing(changes, job.range) ?? { from: at, to: at });
      update(job, { range });
    }
    // Text that became code, a link's address and the like is never
    // edited, even by a suggestion made before it did.
    const protect = doc.suggestions.size ? protectedRanges(markdown) : [];
    for (const s of doc.suggestions.values()) {
      const range = mapExact(changes, s);
      const job = doc.jobs.get(s.jobId);
      if (
        range &&
        markdown.slice(range.from, range.to) === s.original &&
        edgesOf(markdown, range) === edgesOf(before, s) &&
        !!job &&
        inside(range, job.range) &&
        !isProtected(range, protect)
      )
        doc.suggestions.set(s.id, { ...s, ...range });
      else doc.suggestions.delete(s.id);
    }
    settle(doc);
  }

  /** Ends ready jobs that have no suggestions left. */
  function settle(doc: Doc) {
    const open = new Set([...doc.suggestions.values()].map((s) => s.jobId));
    for (const job of doc.jobs.values())
      if (job.status === "ready" && !open.has(job.id)) doc.jobs.delete(job.id);
  }

  /**
   * The text changes that apply `ids`, against `markdown` (the document
   * now), and those suggestions gone. Any that went stale are dropped.
   * Null when none could be applied.
   */
  function applyIds(
    docId: string,
    markdown: string,
    pick: (s: Suggestion) => boolean,
  ): ProofreadApply | null {
    const doc = docs.get(docId);
    if (!doc) return null;
    edited(docId, markdown);
    const chosen = [...doc.suggestions.values()]
      .filter(pick)
      .sort((a, b) => a.from - b.from);
    if (!chosen.length) return null;
    const applied: Suggestion[] = [];
    const changes: TextChange[] = [];
    const protect = protectedRanges(doc.markdown);
    for (const s of chosen) {
      doc.suggestions.delete(s.id);
      const last = changes[changes.length - 1];
      if (
        doc.markdown.slice(s.from, s.to) !== s.original ||
        isProtected(s, protect) ||
        (last && last.to > s.from)
      )
        continue;
      changes.push({ from: s.from, to: s.to, insert: s.replacement });
      applied.push(s);
    }
    const before = doc.markdown;
    const after = applyChanges(before, changes);
    // The rest move now, so a second accept before the screen reports the
    // new text lands right.
    move(doc, changes, after);
    forget(docId);
    emit({ type: "changed", docId });
    return changes.length ? { docId, before, changes, after, applied } : null;
  }

  return {
    check,
    start,
    cancel,
    edited,
    /**
     * Brings back a document's kept suggestions after a reload, onto
     * `markdown`, the document now (placeKept). Gives how many were
     * dropped; a "restored" event for each proofread back.
     */
    restore(docId: string, markdown: string, record: KeptFile) {
      edited(docId, markdown);
      written.add(docId);
      const { jobs, dropped } = place(docId, markdown, record);
      for (const job of jobs)
        emit({
          type: "restored",
          job,
          count: suggestionsOf(docId, job.id).length,
        });
      if (!jobs.length) keepDoc(docId);
      return dropped;
    },
    /**
     * The document is now `markdown` in the other view's form, which isn't
     * a change of the text its suggestions are in: each goes again where
     * its line is, exactly and once, with its proofread; the rest are
     * dropped. Running proofreads must have ended first. Gives how many
     * were dropped.
     */
    reform(docId: string, markdown: string) {
      const doc = docs.get(docId);
      if (!doc) return 0;
      const record = kept(docId, doc);
      doc.suggestions.clear();
      for (const job of [...doc.jobs.values()])
        if (job.status === "ready") doc.jobs.delete(job.id);
      doc.markdown = markdown;
      const { dropped } = place(docId, markdown, record);
      emit({ type: "changed", docId });
      return dropped;
    },
    /** Writes every record that waits for the writer to pause, now: the
     *  page is going. */
    flush,
    /** Applies one suggestion. `markdown` is the document now. */
    accept: (id: string, markdown: string) => {
      const s = findSuggestion(id);
      return s ? applyIds(s.docId, markdown, (x) => x.id === id) : null;
    },
    /** Drops one suggestion. */
    reject(id: string) {
      const s = findSuggestion(id);
      if (!s) return false;
      const doc = docs.get(s.docId)!;
      doc.suggestions.delete(id);
      settle(doc);
      forget(s.docId);
      emit({ type: "changed", docId: s.docId });
      return true;
    },
    /** Applies every waiting suggestion of the document, or of one job.
     *  Auto edits call this as soon as a job is ready. */
    acceptAll: (docId: string, markdown: string, jobId?: string) =>
      applyIds(docId, markdown, (s) => !jobId || s.jobId === jobId),
    /** Drops every waiting suggestion of the document, or of one job. */
    rejectAll(docId: string, jobId?: string) {
      const doc = docs.get(docId);
      if (!doc) return 0;
      let n = 0;
      for (const s of doc.suggestions.values())
        if (!jobId || s.jobId === jobId) {
          doc.suggestions.delete(s.id);
          n++;
        }
      settle(doc);
      forget(docId);
      if (n) emit({ type: "changed", docId });
      return n;
    },
    /** The document's proofreads, running and ready, in text order. */
    jobs: (docId: string): ProofreadJob[] =>
      [...(docs.get(docId)?.jobs.values() ?? [])].sort(
        (a, b) => a.range.from - b.range.from,
      ),
    /** The document's waiting suggestions, in text order. */
    suggestions: (docId: string): Suggestion[] =>
      [...(docs.get(docId)?.suggestions.values() ?? [])].sort(
        (a, b) => a.from - b.from,
      ),
    /** Whether a proofread runs in the document (for the left panel). */
    running: (docId: string) =>
      [...(docs.get(docId)?.jobs.values() ?? [])].some(
        (j) => j.status === "running",
      ),
    /** Documents with a running proofread. */
    runningDocs: () =>
      new Set(
        [...docs.entries()]
          .filter(([, d]) =>
            [...d.jobs.values()].some((j) => j.status === "running"),
          )
          .map(([id]) => id),
      ),
    /** Documents with proofreads or suggestions: report their edits. */
    tracked: () => new Set(docs.keys()),
    /** Changes with every event, for useSyncExternalStore. */
    version: () => version,
    subscribe(listener: (event: ProofreadEvent) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  function suggestionsOf(docId: string, jobId: string) {
    return [...(docs.get(docId)?.suggestions.values() ?? [])].filter(
      (s) => s.jobId === jobId,
    );
  }

  function findSuggestion(id: string) {
    for (const doc of docs.values()) {
      const s = doc.suggestions.get(id);
      if (s) return s;
    }
    return null;
  }
}
