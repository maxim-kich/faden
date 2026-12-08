// Running proofreads and the suggestions they leave, per document, and the
// rules between them: never two proofreads on the same text, nothing beside
// a whole-page one, never a new set of suggestions on text whose last set
// still waits. Everything follows the writer's edits (textChanges.ts), and
// a suggestion whose original words were edited is dropped, never applied.
//
// Given a store (proofreadKeep.ts), it keeps what a reload would lose: a
// running proofread's answered pieces and its count of requests, and the
// suggestions waiting. `restore` brings a kept proofread back, carried over
// every change since it was kept, and lets a running one go on with the
// pieces not yet answered, or end with what it has.
import { AiError, aiErrorText, type AiEdits, type AiProvider } from "./ai";
import {
  proofread as proofreadText,
  isProtected,
  maxRequests,
  proofreadBlocks,
  proofreadPieces,
  protectedRanges,
  wholeWords,
  withoutOverlaps,
  type PieceAnswer,
  type ProofreadEdit,
  type ProofreadResult,
} from "./proofread";
import {
  KEPT_VERSION,
  MOST_RESUMES,
  type KeptForm,
  fingerprint,
  isText,
  keptTextEnd,
  sameFingerprint,
  type Fingerprint,
  type KeptReady,
  type KeptRecord,
  type KeptRunning,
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
  /** A kept proofread is back after a reload: running again, or ready
   *  with `count` of its suggestions; `dropped` no longer fit the text.
   *  A ready one with none left is gone again at once. */
  | {
      type: "restored";
      job: ProofreadJob;
      count: number;
      dropped: number;
      stale: number;
      failed: PartFailure | null;
      /** What the screen kept with it. */
      extra: unknown;
    };

/** Why a kept running proofread couldn't go on, for its parts not done. */
export const STOPPED_TEXT =
  "Proofreading stopped when Faden was reloaded, and couldn’t go on.";
/** Why a running proofread stopped at a reload: its text had changed
 *  since it started, so its parts can't be cut again. */
export const RELOAD_EDITED_TEXT =
  "The proofread stopped at the reload, as the text had changed since it started.";
/** Why a proofread stopped when its count of requests couldn't be kept. */
export const UNCOUNTED_TEXT =
  "Proofreading stopped because Faden couldn’t save its progress on this device.";
/** How long after the writer's last change a record is written again. */
export const KEEP_QUIET_MS = 1000;
/** How long a write to the store may take before it counts as failed. */
export const KEEP_WAIT_MS = 5000;

/** How a write of a record ended. */
type WriteEnd = "kept" | "refused" | "late";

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
  pieces: number;
  /** From before a reload: kept and added to the answer. */
  before: Omit<ProofreadResult, "pieces">;
  /** Pieces done, before a reload and since. */
  done: Set<number>;
  /** What each piece done since came to. */
  answers: Map<number, PieceAnswer>;
  requests: number;
  /** The most requests it may make: what it was allowed when it started,
   *  never more after a reload. */
  most: number;
  /** The text it started on; taken at its first write. */
  started: Fingerprint | null;
  resumes: number;
  /** Whether its record is kept: unknown until the first write before a
   *  request answers; "unkept" when this device can't keep it at all. */
  kept: "unknown" | "kept" | "unkept";
  /** Every write of its record, and how each ended. */
  writes: Promise<WriteEnd>[];
  /** A count of requests couldn't be kept: no more are sent. */
  uncounted: boolean;
  /** The provider it asks (AiProvider.id), kept so that after a reload it
   *  goes on with the same one. */
  provider?: string;
  /** Where that provider's requests went (AiProvider.target). */
  providerTarget?: string;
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
  extra = () => null,
  formOf = () => "stored",
  quiet = KEEP_QUIET_MS,
  now = Date.now,
  keepWait = KEEP_WAIT_MS,
}: {
  edits?: () => AiEdits;
  run?: typeof proofreadText;
  newId?: () => string;
  /** Where proofreads are kept across reloads; none: in memory only. */
  store?: ProofreadStore;
  /** What the screen keeps with a ready proofread. */
  extra?: (jobId: string) => unknown;
  /** Which text the document's proofreads follow now (KeptForm). */
  formOf?: (docId: string) => KeptForm;
  /** How long after the last change a record is written. */
  quiet?: number;
  now?: () => number;
  /** How long a write to `store` may take before it counts as failed. */
  keepWait?: number;
} = {}) {
  const docs = new Map<string, Doc>();
  const running = new Map<string, Running>();
  const listeners = new Set<(event: ProofreadEvent) => void>();
  /** Each kept job's document, and what was last written for it: its
   *  suggestions or progress, and the text it followed. */
  const kept = new Map<string, { docId: string; sign: string; text: string }>();
  let version = 0;
  const emit = (event: ProofreadEvent) => {
    version++;
    for (const listener of [...listeners]) listener(event);
    // After the screen has heard, so what it keeps with a job is current.
    keepDoc("docId" in event ? event.docId : event.job.docId);
  };

  /** What a job's record says, short: written again only when it
   *  changes, not with every keystroke that moves its places. */
  function signOf(job: ProofreadJob, doc: Doc) {
    const state = running.get(job.id);
    if (state)
      return `run ${state.done.size} ${state.requests} ${state.resumes}`;
    return `ready ${[...doc.suggestions.values()]
      .filter((s) => s.jobId === job.id)
      .map((s) => s.id)
      .join(" ")}`;
  }

  function recordOf(job: ProofreadJob, doc: Doc): KeptRecord {
    const base = {
      v: KEPT_VERSION,
      id: job.id,
      docId: job.docId,
      savedAt: now(),
      whole: job.whole,
      // The text it follows now, told by its fingerprint: every place
      // below is in it, as the engine has it at this moment.
      text: fingerprint(doc.markdown),
      form: formOf(job.docId),
      range: job.range,
    } as const;
    const state = running.get(job.id);
    if (state) {
      // What its answered pieces found, carried to the text now by the
      // changes the engine saw (as when its answer arrives); one whose
      // words changed is left out.
      const carry = (range: TextRange, exact: boolean) => {
        let at: TextRange | null = range;
        for (const changes of state.log) {
          if (!at) break;
          at = exact
            ? mapExact(changes, at)
            : {
                from: mapPos(changes, at.from, 1),
                to: Math.max(
                  mapPos(changes, at.from, 1),
                  mapPos(changes, at.to, -1),
                ),
              };
        }
        return at;
      };
      const edits: ProofreadEdit[] = [];
      for (const e of [
        ...state.before.edits,
        ...[...state.answers.values()].flatMap((a) => a.edits),
      ]) {
        const at = carry(e, true);
        if (at && doc.markdown.slice(at.from, at.to) === e.original)
          edits.push({ ...e, ...at });
      }
      return {
        ...base,
        kind: "running",
        started: (state.started ??= fingerprint(state.asked)),
        pieces: state.pieces,
        done: [...state.done],
        edits,
        failures: [
          ...state.before.failures,
          ...[...state.answers.values()].flatMap((a) => a.failures),
        ].map((f) => ({
          ...carry(f, false)!,
          kind: f.error.kind,
          message: f.error.message,
        })),
        answered: [...state.answers.values()].reduce(
          (n, a) => n + a.answered,
          state.before.answered,
        ),
        requests: state.requests,
        most: state.most,
        resumes: state.resumes,
        ...(state.provider ? { provider: state.provider } : {}),
        ...(state.providerTarget
          ? { providerTarget: state.providerTarget }
          : {}),
      } satisfies KeptRunning;
    }
    const info = readyInfo.get(job.id);
    return {
      ...base,
      kind: "ready",
      suggestions: [...doc.suggestions.values()]
        .filter((s) => s.jobId === job.id)
        .map(({ docId: _d, jobId: _j, ...s }) => s),
      count: info?.count ?? 0,
      stale: info?.stale ?? 0,
      failed: info?.failed ?? null,
      extra: extra(job.id),
    } satisfies KeptReady;
  }
  /** A ready job's numbers from when it was ready, for its record. */
  const readyInfo = new Map<
    string,
    { count: number; stale: number; failed: PartFailure | null }
  >();

  /** Writes a job's record now: "kept", "refused" by the store, or
   *  "late", no answer within `keepWait` (it may still land). A store
   *  that fails is let be: the proofread goes on in memory. */
  function put(job: ProofreadJob, doc: Doc): Promise<WriteEnd> {
    if (!store) return Promise.resolve("refused");
    due.delete(job.id);
    kept.set(job.id, {
      docId: job.docId,
      sign: signOf(job, doc),
      text: doc.markdown,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = Promise.race([
      store.put(job.id, recordOf(job, doc)).then(
        () => "kept" as const,
        () => "refused" as const,
      ),
      new Promise<WriteEnd>((resolve) => {
        timer = setTimeout(() => resolve("late"), keepWait);
      }),
    ]).finally(() => clearTimeout(timer));
    running.get(job.id)?.writes.push(end);
    return end;
  }

  /** Brings the document's records in line with its jobs. */
  function keepDoc(docId: string) {
    if (!store) return;
    const doc = docs.get(docId);
    for (const job of doc?.jobs.values() ?? []) {
      if (running.get(job.id)?.kept === "unkept") continue;
      // Written again whenever its suggestions or the text it follows
      // change, the places with the text they are in, once the writer
      // pauses (`quiet`), or at once when the page goes (`flush`).
      const was = kept.get(job.id);
      if (was?.sign !== signOf(job, doc!) || was.text !== doc!.markdown)
        due.add(job.id);
    }
    if (due.size) {
      clearTimeout(quietTimer);
      quietTimer = setTimeout(flush, quiet);
    }
    for (const [id, k] of kept)
      if (k.docId === docId && !doc?.jobs.has(id)) {
        kept.delete(id);
        readyInfo.delete(id);
        void store.remove(id).catch(() => {});
      }
  }
  /** Jobs whose record waits to be written, and when it will be. */
  const due = new Set<string>();
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  /** Writes every record that waits, now. */
  function flush() {
    clearTimeout(quietTimer);
    for (const id of [...due]) {
      const job = findJob(id);
      if (job) void put(job, docs.get(job.docId)!);
      else due.delete(id);
    }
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
    const pieceCount = piecesOf(markdown, range).length;
    const state: Running = {
      controller: new AbortController(),
      asked: markdown,
      log: [],
      range,
      pieces: pieceCount,
      before: { edits: [], failures: [], answered: 0 },
      done: new Set(),
      answers: new Map(),
      requests: 0,
      most: maxRequests(pieceCount),
      started: null,
      resumes: 0,
      kept: "unknown",
      writes: [],
      uncounted: false,
    };
    running.set(job.id, state);
    emit({ type: "started", job });
    if (provider.id) state.provider = provider.id;
    if (provider.target) state.providerTarget = provider.target;
    launch(job, state, provider);
    return { ok: true, job: doc.jobs.get(job.id)! };
  }

  /** Asks the model about a running job's pieces not yet done. */
  function launch(job: ProofreadJob, state: Running, provider: AiProvider) {
    const doc = () => docs.get(job.docId);
    run(provider, state.asked, {
      range: state.range ?? undefined,
      signal: state.controller.signal,
      skip: state.done,
      made: state.requests,
      most: state.most,
      onPiece: (done, of) => {
        if (running.get(job.id) !== state) return;
        update(job, { piecesDone: done, pieces: of });
        emit({ type: "changed", docId: job.docId });
      },
      onAnswer: (piece: number, answer: PieceAnswer) => {
        state.done.add(piece);
        state.answers.set(piece, answer);
      },
      // The count is kept before each request is sent, so reloading
      // again and again can't make more than one proofread's worth.
      beforeRequest: async (made: number) => {
        state.requests = made;
        if (state.uncounted) throw new AiError("other", UNCOUNTED_TEXT);
        const now = doc()?.jobs.get(job.id);
        if (
          !store ||
          !now ||
          running.get(job.id) !== state ||
          state.kept === "unkept"
        )
          return;
        const end = await put(now, doc()!);
        // Another request's write may have settled it meanwhile.
        if (running.get(job.id)?.kept === "unkept") return;
        if (end === "kept") {
          state.kept = "kept";
          return;
        }
        // No storage here at all, as in a private window: every write of
        // it was refused, none landed and none may land later. It runs as
        // it would without a store, and nothing of it can go on after a
        // reload. One write that is late, or that landed, means a record
        // with a count may be there: then nothing more is sent.
        if (
          end === "refused" &&
          state.kept === "unknown" &&
          (await Promise.all(state.writes)).every((w) => w === "refused")
        ) {
          if (running.get(job.id) !== state) return;
          state.kept = "unkept";
          kept.delete(job.id);
          return;
        }
        // Kept before, but this count isn't: a reload could send more than
        // the most, so nothing more is sent.
        state.uncounted = true;
        throw new AiError("other", UNCOUNTED_TEXT);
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

  function finish(jobId: string, answer: ProofreadResult) {
    const state = running.get(jobId);
    if (!state) return;
    running.delete(jobId);
    // With what was found before a reload.
    const { before } = state;
    const result: ProofreadResult =
      before.answered + before.failures.length
        ? {
            edits: withoutOverlaps([...before.edits, ...answer.edits]),
            failures: [...before.failures, ...answer.failures],
            pieces: answer.pieces,
            answered: before.answered + answer.answered,
            dropped: (before.dropped ?? 0) + (answer.dropped ?? 0),
          }
        : answer;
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
    readyInfo.set(jobId, { count: found.length, stale, failed });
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

  /**
   * Brings back a kept proofread of a document whose Markdown is now
   * `markdown`. Its suggestions are carried over every change since, with
   * the same checks as the writer's edits: those whose words aren't
   * exactly there are dropped and counted. A running one goes on with the
   * pieces not yet done, the text it asked about, and the requests already
   * made counted, only if `resume` (this tab may), there is a key, the
   * device is online, it hasn't gone on MOST_RESUMES times already, and the
   * text of every piece left is as it was; else it ends with what it has,
   * and says why for the parts not done. A record that can't be used is
   * left to the caller.
   */
  async function restore(
    record: KeptReady | KeptRunning,
    markdown: string,
    env: {
      provider: AiProvider;
      hasKey: boolean;
      online: boolean;
      resume: boolean;
    },
  ) {
    if (findJob(record.id)) return;
    const { docId } = record;
    // Only onto the very text it was written for (its fingerprint): every
    // place in it is then where the engine had it. Any other text drops
    // it; nothing is carried across a change.
    if (!isText(record.text, markdown)) {
      void store?.remove(record.id).catch(() => {});
      return;
    }
    const textEnd = keptTextEnd(markdown);
    const places = record.kind === "ready" ? record.suggestions : record.edits;
    if (places.some((e) => markdown.slice(e.from, e.to) !== e.original)) {
      void store?.remove(record.id).catch(() => {});
      return;
    }
    edited(docId, markdown);
    let doc = docs.get(docId);
    if (!doc) {
      doc = { markdown, jobs: new Map(), suggestions: new Map() };
      docs.set(docId, doc);
    }
    const range = record.whole
      ? { from: 0, to: markdown.length }
      : {
          from: Math.min(record.range.from, markdown.length),
          to: Math.min(record.range.to, markdown.length),
        };
    // Never two proofreads on the same text, as for a new one: one the
    // writer started on it since the page opened stands, and this one is
    // let go.
    if (
      [...doc.jobs.values()].some(
        (j) => j.whole || record.whole || overlaps(j.range, range),
      )
    ) {
      forget(docId);
      void store?.remove(record.id).catch(() => {});
      return;
    }
    const job: ProofreadJob = {
      id: record.id,
      docId,
      whole: record.whole,
      range,
      status: record.kind === "ready" ? "ready" : "running",
      pieces: record.kind === "ready" ? 0 : record.pieces,
      piecesDone: record.kind === "ready" ? 0 : record.done.length,
    };
    kept.set(job.id, { docId, sign: "", text: "" });
    if (record.kind === "ready") {
      const protect = protectedRanges(markdown);
      const taken = [...doc.suggestions.values()];
      const found: Suggestion[] = [];
      for (const s of record.suggestions) {
        if (
          s.to > textEnd ||
          !inside(s, range) ||
          isProtected(s, protect) ||
          [...taken, ...found].some((t) => overlaps(t, s))
        )
          continue;
        found.push({ ...s, docId, jobId: job.id });
      }
      if (found.length) {
        doc.jobs.set(job.id, job);
        for (const s of found) doc.suggestions.set(s.id, s);
        readyInfo.set(job.id, {
          count: record.count,
          stale: record.stale,
          failed: record.failed,
        });
      }
      forget(docId);
      emit({
        type: "restored",
        job,
        count: found.length,
        dropped: record.suggestions.length - found.length,
        stale: record.stale,
        failed: record.failed,
        extra: record.extra,
      });
      return;
    }
    // Its pieces can be cut again only from the very text it started on:
    // the writer changed nothing since. Else what it found stays, and the
    // rest isn't sent.
    const unchanged = sameFingerprint(record.started, record.text);
    const pieces = unchanged
      ? piecesOf(markdown, record.whole ? null : range)
      : [];
    const left = pieces
      .map((piece, i) => ({ piece, i }))
      .filter(({ i }) => !record.done.includes(i));
    const failures = record.failures.map((f) => ({
      from: Math.min(f.from, markdown.length),
      to: Math.min(f.to, markdown.length),
      error: new AiError(f.kind as AiError["kind"], f.message),
    }));
    const state: Running = {
      controller: new AbortController(),
      // What it found is in the text now, which is the text it sends.
      asked: markdown,
      log: [],
      range: record.whole ? null : range,
      pieces: unchanged ? pieces.length : record.pieces,
      ...(record.provider ? { provider: record.provider } : {}),
      ...(record.providerTarget
        ? { providerTarget: record.providerTarget }
        : {}),
      before: { edits: record.edits, failures, answered: record.answered },
      done: new Set(record.done),
      answers: new Map(),
      requests: record.requests,
      most: Math.min(record.most, maxRequests(record.pieces)),
      started: record.started,
      resumes: record.resumes,
      kept: "kept",
      writes: [],
      uncounted: false,
    };
    doc.jobs.set(job.id, job);
    running.set(job.id, state);
    readyInfo.delete(job.id);
    emit({
      type: "restored",
      job,
      count: 0,
      dropped: 0,
      stale: 0,
      failed: null,
      extra: null,
    });
    const end = (error: AiError | null) =>
      finish(job.id, {
        edits: [],
        failures: !error
          ? []
          : unchanged
            ? left.map(({ piece }) => ({
                from: piece[0].from,
                to: piece[piece.length - 1].to,
                error,
              }))
            : [{ ...range, error }],
        pieces: state.pieces,
        answered: 0,
      });
    if (!unchanged) return end(new AiError("other", RELOAD_EDITED_TEXT));
    const stop = !left.length
      ? null
      : !env.hasKey
        ? new AiError("no-key")
        : !env.online
          ? new AiError("offline", REFUSAL_TEXT.offline)
          : !env.resume ||
              !store ||
              record.resumes >= MOST_RESUMES ||
              record.requests >= state.most
            ? new AiError("other", STOPPED_TEXT)
            : null;
    if (!left.length || stop) return end(stop);
    // That it goes on is kept before anything is sent.
    state.resumes++;
    const saved = (await put(job, doc)) === "kept";
    if (running.get(job.id) !== state) return;
    if (!saved) return end(new AiError("other", STOPPED_TEXT));
    launch(job, state, env.provider);
  }

  return {
    check,
    start,
    cancel,
    edited,
    restore,
    /** Writes every record that waits for the writer to pause, now: the
     *  page is going. */
    flush,
    /** Writes a ready job's record again (the screen's part changed). */
    keep(jobId: string) {
      const job = findJob(jobId);
      if (job && job.status === "ready") void put(job, docs.get(job.docId)!);
    },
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

  function findSuggestion(id: string) {
    for (const doc of docs.values()) {
      const s = doc.suggestions.get(id);
      if (s) return s;
    }
    return null;
  }
}

/** A proofread's pieces, as `proofread` makes them. */
const piecesOf = (markdown: string, range: TextRange | null) =>
  proofreadPieces(proofreadBlocks(markdown, range ?? undefined));
