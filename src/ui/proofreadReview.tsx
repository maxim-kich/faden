// The review of a proofread's suggestions in Approve mode: the diff in the
// text (proofreadMarks.ts, proofreadSourceMarks.ts), a small popover at a
// suggestion the writer points at or puts the caret in, and the review
// card beside the text with previous / next, each suggestion's Accept and
// Reject, and Accept all and Reject all. Edits go through the screen's one
// path (`apply` in proofreadScreen.tsx), one undoable step each. An
// accepted suggestion that is undone doesn't come back: its text is the
// writer's again. Loaded with the proofreading screen.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronUp, X } from "lucide-react";
import type { ProofreadJob, Suggestion } from "../core/proofreadJobs";
import {
  addNotice,
  apply,
  applyJob,
  focusWriting,
  notify,
  partFailure,
  proofreads,
  staleOf,
} from "./proofreadScreen";
import { editorMap } from "./proofreadPlaces";
import {
  diffAt,
  diffCount,
  hideDiff,
  showDiff,
  type DiffMark,
} from "./proofreadMarks";
import type { ProofreadView } from "./proofreadHub";
import { cn } from "@/lib/utils";

/** How the writer's review of one proofread goes. */
type Review = {
  /** The suggestion walked to, and its place in the list. */
  current: string | null;
  index: number;
  accepted: number;
  rejected: number;
  /** An edit that couldn't be made, to say so on the card. */
  problem: string;
  /** The text from before the first accept is kept as a version. */
  kept: boolean;
  /** Others an accept took away: the editor wrote the text around them
   *  anew (a file not yet in its own Markdown form, say). */
  dropped: number;
  /** What to say about the last decision, if anything. */
  note: string;
};
const reviews = new Map<string, Review>();
const reviewOf = (jobId: string) => {
  let r = reviews.get(jobId);
  if (!r) {
    r = {
      current: null,
      index: 0,
      accepted: 0,
      rejected: 0,
      problem: "",
      kept: false,
      dropped: 0,
      note: "",
    };
    reviews.set(jobId, r);
  }
  return r;
};

/** The suggestion pointed at in the card, in the text, and the one the
 *  caret is in. Only the open document's. */
let pointed: string | null = null;
let hovered: string | null = null;
let caret: string | null = null;
function set(which: "pointed" | "hovered" | "caret", id: string | null) {
  const old =
    which === "pointed" ? pointed : which === "hovered" ? hovered : caret;
  if (old === id) return;
  if (which === "pointed") pointed = id;
  else if (which === "hovered") hovered = id;
  else caret = id;
  notify();
}

/** The open document as drawn last: to scroll to a suggestion. */
let shown: {
  view: ProofreadView;
  markdown: string;
  root: HTMLElement;
} | null = null;

const KIND: Record<string, string> = {
  spelling: "Spelling",
  typo: "Typo",
  punctuation: "Punctuation",
  formatting: "Formatting",
};

/** A suggestion's words as the writer reads them: formatting marks that
 *  stay the same on both sides (`_teh_` → `_the_`) are left out. Where
 *  the marks themselves change, it is shown as Markdown. */
function asRead(s: Suggestion) {
  const runs = (text: string) => {
    const lead = /^[*_~`]*/.exec(text)![0];
    const rest = text.slice(lead.length);
    const trail = /[*_~`]*$/.exec(rest)![0];
    return { lead, trail, core: rest.slice(0, rest.length - trail.length) };
  };
  const o = runs(s.original);
  const r = runs(s.replacement);
  return s.syntax &&
    o.lead === r.lead &&
    o.trail === r.trail &&
    !/[*_`\\[\]#>|~<&]/.test(o.core + r.core)
    ? { original: o.core, replacement: r.core, syntax: false }
    : { original: s.original, replacement: s.replacement, syntax: s.syntax };
}

const suggestionsOf = (job: ProofreadJob) =>
  proofreads.suggestions(job.docId).filter((s) => s.jobId === job.id);

/** The suggestion the review is at: the one walked to, or the one now in
 *  its place when it was decided. */
function currentOf(jobId: string, list: readonly Suggestion[]) {
  if (!list.length) return null;
  const r = reviews.get(jobId);
  const at = r?.current ? list.findIndex((s) => s.id === r.current) : -1;
  return at >= 0 ? list[at] : list[Math.min(r?.index ?? 0, list.length - 1)];
}

function walkTo(job: ProofreadJob, s: Suggestion) {
  const r = reviewOf(job.id);
  r.current = s.id;
  r.index = suggestionsOf(job).findIndex((x) => x.id === s.id);
  reveal(s);
  notify();
}

/** Brings a suggestion into view in the writing's scroll area, unless it
 *  is already in clear view. */
function reveal(s: Suggestion) {
  if (!shown) return;
  const { view, markdown, root } = shown;
  let box: { top: number; bottom: number } | null = null;
  if (view.kind === "source") box = view.source.lines(s.from, s.to);
  else if (!view.editor.isDestroyed) {
    const pos = editorMap(view.editor, markdown).pos(s.from, 1);
    try {
      if (pos !== null) box = view.editor.view.coordsAtPos(pos);
    } catch {
      box = null;
    }
  }
  const scroller = root.closest<HTMLElement>(".document-scroll");
  if (!box || !scroller) return;
  const area = scroller.getBoundingClientRect();
  if (box.top >= area.top + 48 && box.bottom <= area.bottom - 160) return;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  scroller.scrollTo({
    top: Math.max(
      0,
      scroller.scrollTop + box.top - (area.top + area.height * 0.35),
    ),
    behavior: reduce ? "auto" : "smooth",
  });
}

const tally = (r: Review) =>
  `${r.accepted} accepted, ${r.rejected} rejected${
    r.dropped ? `, ${r.dropped} no longer fit the text` : ""
  }`;
const droppedText = (n: number) =>
  `${n === 1 ? "Another suggestion" : `${n} other suggestions`} no longer fit the text after that edit, so ${n === 1 ? "it was" : "they were"} dropped.`;
const frame = () => new Promise((done) => requestAnimationFrame(done));

/** When the writer has decided the last suggestion, the card goes, with a
 *  closing line in its place. */
function closeIfDone(job: ProofreadJob) {
  if (proofreads.jobs(job.docId).some((j) => j.id === job.id)) return;
  const r = reviews.get(job.id);
  reviews.delete(job.id);
  if (!r) return;
  if (r.problem)
    addNotice(job, { kind: "failed", message: r.problem, action: null });
  else addNotice(job, { kind: "reviewed", message: tally(r) });
}

const GONE_ONE = "That suggestion no longer fits the text, so it was dropped.";
const CANT_PLACE =
  "That edit couldn’t be made here, so the text is as it was. Accept it in the Markdown source view, or make it yourself.";

async function accept(s: Suggestion) {
  const job = proofreads.jobs(s.docId).find((j) => j.id === s.jobId);
  if (!job) return;
  const r = reviewOf(job.id);
  const others = suggestionsOf(job).length - 1;
  const result = await apply(s.docId, s.jobId, s.id, !r.kept);
  if (!result.ok) {
    proofreads.reject(s.id);
    r.problem = result.message;
  } else if (!result.changes.length)
    r.problem = result.left ? CANT_PLACE : GONE_ONE;
  else {
    r.kept = true;
    r.accepted += result.changes.length;
    r.problem = r.note = "";
    // The editor's own Markdown reaches the app a moment later.
    await frame();
    await frame();
    const lost = others - suggestionsOf(job).length;
    if (lost > 0) {
      r.dropped += lost;
      r.note = droppedText(lost);
    }
  }
  if (caret === s.id) caret = null;
  if (hovered === s.id) hovered = null;
  closeIfDone(job);
  notify();
}

function reject(s: Suggestion) {
  const job = proofreads.jobs(s.docId).find((j) => j.id === s.jobId);
  if (!job || !proofreads.reject(s.id)) return;
  const r = reviewOf(job.id);
  r.rejected++;
  r.problem = r.note = "";
  closeIfDone(job);
  notify();
}

function rejectAll(job: ProofreadJob) {
  const r = reviewOf(job.id);
  r.rejected += proofreads.rejectAll(job.docId, job.id);
  r.problem = r.note = "";
  closeIfDone(job);
  notify();
}

function acceptAll(job: ProofreadJob) {
  // Its own closing line: "N edits made", with Undo.
  reviews.delete(job.id);
  return applyJob(job);
}

/** After a decision made from the keyboard, the focus stays in the card,
 *  on the same button of the suggestion now current, or goes back to the
 *  text when nothing is left there. */
function keepFocus(
  card: HTMLElement | null,
  act: string,
  decide: () => Promise<unknown> | unknown,
) {
  const had = !!card?.contains(document.activeElement);
  const decided = decide();
  if (!card || !had) return;
  const jobId = card.dataset.job;
  void Promise.resolve(decided).then(() =>
    requestAnimationFrame(() => {
      const now = document.querySelector<HTMLElement>(
        `.proofread-review[data-job="${jobId}"]`,
      );
      const target =
        now?.querySelector<HTMLElement>(`.current [data-act="${act}"]`) ??
        now?.querySelector<HTMLElement>(`[data-act="${act}"]`) ??
        now;
      if (target) target.focus();
      else focusWriting();
    }),
  );
}

/** A button of the card or the popover; it keeps the caret in the text
 *  when clicked. */
function Act({
  label,
  act,
  className,
  onClick,
  children,
}: {
  label?: string;
  act?: string;
  className: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className={className}
      aria-label={label}
      title={label}
      data-act={act}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** `original → replacement`, as the card lists it. */
function Change({ s: suggestion }: { s: Suggestion }) {
  const s = asRead(suggestion);
  return (
    <>
      {s.original ? <del>{s.original}</del> : null}
      <span aria-hidden> → </span>
      <span className="sr-only"> to </span>
      {s.replacement.trim() ? (
        <ins>{s.replacement}</ins>
      ) : (
        <ins className="blank">{s.replacement ? "space" : "nothing"}</ins>
      )}
    </>
  );
}

/**
 * The card beside a ready proofread's text in Approve mode: where the
 * review is ("3 of 7"), previous and next, each suggestion with Accept and
 * Reject, and Accept all and Reject all.
 */
export function ReviewCard({
  job,
  itemRef,
}: {
  job: ProofreadJob;
  itemRef: (el: HTMLDivElement | null) => void;
}) {
  const card = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const list = suggestionsOf(job);
  const current = currentOf(job.id, list);
  const at = current ? list.indexOf(current) : -1;
  const r = reviews.get(job.id);
  const part = partFailure(job.id);
  const stale = staleOf(job.id);
  const step = (delta: number) => {
    if (!list.length) return;
    walkTo(job, list[(at + delta + list.length) % list.length]);
  };

  // The entry the text points at, or the current one, stays in view in
  // the list.
  const shownId =
    (hovered && list.some((s) => s.id === hovered) && hovered) || current?.id;
  useEffect(() => {
    const ul = listRef.current;
    const li = ul?.querySelector<HTMLElement>(`[data-id="${shownId}"]`);
    if (!ul || !li) return;
    if (li.offsetTop < ul.scrollTop) ul.scrollTop = li.offsetTop;
    else if (li.offsetTop + li.offsetHeight > ul.scrollTop + ul.clientHeight)
      ul.scrollTop = li.offsetTop + li.offsetHeight - ul.clientHeight;
  }, [shownId, list.length]);

  return (
    <div
      ref={(el) => {
        card.current = el;
        itemRef(el);
      }}
      className="proofread-item review proofread-review"
      role="group"
      aria-label="AI proofread suggestions"
      data-job={job.id}
      tabIndex={-1}
    >
      <div className="proofread-review-head">
        <span className="proofread-text" aria-live="polite">
          Suggestion {at + 1} of {list.length}
        </span>
        <Act
          label="Previous suggestion"
          className="proofread-icon"
          onClick={() => step(-1)}
        >
          <ChevronUp size={15} />
        </Act>
        <Act
          label="Next suggestion"
          className="proofread-icon"
          onClick={() => step(1)}
        >
          <ChevronDown size={15} />
        </Act>
      </div>
      <ul ref={listRef} className="proofread-review-list">
        {list.map((s) => {
          const isCurrent = s.id === current?.id;
          return (
            <li
              key={s.id}
              data-id={s.id}
              className={cn(
                isCurrent && "current",
                (hovered === s.id || caret === s.id) && "marked",
              )}
              onPointerEnter={() => set("pointed", s.id)}
              onPointerLeave={() => set("pointed", null)}
              onFocus={() => set("pointed", s.id)}
              onBlur={() => set("pointed", null)}
            >
              <Act
                className="proofread-review-change"
                onClick={() => walkTo(job, s)}
              >
                <Change s={s} />
              </Act>
              <Act
                label="Accept"
                act="accept"
                className="proofread-icon accept"
                onClick={() => {
                  keepFocus(card.current, "accept", () => accept(s));
                }}
              >
                <Check size={14} />
              </Act>
              <Act
                label="Reject"
                act="reject"
                className="proofread-icon"
                onClick={() => {
                  keepFocus(card.current, "reject", () => reject(s));
                }}
              >
                <X size={14} />
              </Act>
              {isCurrent && (
                <small className="proofread-review-why">
                  {KIND[s.kind] ?? s.kind}: {s.reason}
                </small>
              )}
            </li>
          );
        })}
      </ul>
      {part && <small className="proofread-review-note">{part}</small>}
      {stale > 0 && (
        <small className="proofread-review-note">
          {stale === 1 ? "1 suggestion was" : `${stale} suggestions were`} left
          out because the text changed while the proofread ran.
        </small>
      )}
      {sourceFailed && shown?.view.kind === "source" && (
        <small className="proofread-review-note">
          The suggestions can’t be shown in the text here. They are all listed
          above.
        </small>
      )}
      {r?.problem && (
        <small className="proofread-review-note problem" role="alert">
          {r.problem}
        </small>
      )}
      {r?.note && (
        <small className="proofread-review-note" role="status">
          {r.note}
        </small>
      )}
      <div className="proofread-actions">
        <Act
          className="proofread-action primary"
          onClick={() => {
            keepFocus(card.current, "none", () => acceptAll(job));
          }}
        >
          Accept all
        </Act>
        <Act
          className="proofread-action"
          onClick={() => {
            keepFocus(card.current, "none", () => rejectAll(job));
          }}
        >
          Reject all
        </Act>
      </div>
    </div>
  );
}

/** The open document's suggestions as drawn, with how each is marked. */
function marksOf(
  view: ProofreadView,
  docId: string,
  markdown: string,
): { marks: DiffMark[]; behind: boolean } {
  const all = proofreads.suggestions(docId);
  // Until the screen has caught up with an edit, those that don't read
  // as they should wait for the next draw.
  const list = all.filter((s) => markdown.slice(s.from, s.to) === s.original);
  const behind = list.length < all.length;
  const currents = new Set(
    proofreads
      .jobs(docId)
      .filter((j) => j.status === "ready")
      .map(
        (j) =>
          currentOf(
            j.id,
            all.filter((s) => s.jobId === j.id),
          )?.id,
      ),
  );
  const open = hovered ?? caret;
  const stateOf = (s: Suggestion) =>
    cn(
      currents.has(s.id) && "current",
      (pointed === s.id || open === s.id) && "pointed",
    );
  const mark = (s: Suggestion, from: number, to: number): DiffMark => ({
    id: s.id,
    from,
    to,
    ...(view.kind === "source"
      ? { replacement: s.replacement, syntax: s.syntax }
      : asRead(s)),
    state: stateOf(s),
  });
  if (view.kind === "source")
    return { marks: list.map((s) => mark(s, s.from, s.to)), behind };
  const editor = view.editor;
  if (editor.isDestroyed || !list.length) return { marks: [], behind };
  const map = editorMap(editor, markdown);
  const marks: DiffMark[] = [];
  for (const s of list) {
    const from = map.pos(s.from, 1);
    const to = map.pos(s.to, -1);
    if (from === null || to === null || to < from) {
      const found = loosely(map, s);
      if (found) marks.push(mark(s, found.from, found.to));
      continue;
    }
    const read = asRead(s);
    if (
      !read.syntax &&
      editor.state.doc.textBetween(from, to, "\n", "￼") !== read.original
    )
      continue;
    marks.push(mark(s, from, to));
  }
  return { marks, behind };
}

/**
 * Where a suggestion is in the visual editor when the editor shows its
 * paragraph differently from how the Markdown reads (a stray `*` the
 * editor shows as a character, say): its words, without their syntax,
 * found as whole words exactly once among the paragraphs the editor
 * doesn't share with the Markdown there. Else nowhere: the card still
 * has it.
 */
const letter = /[\p{L}\p{N}\p{M}'’]/u;
function loosely(map: ReturnType<typeof editorMap>, s: Suggestion) {
  const words = s.original.replace(/[*_`~\\]/g, "").trim();
  const place = map.places.toReading(s.from, 1);
  if (!words || !place) return null;
  let found: { e: number; at: number } | null = null;
  for (let e = 0; e < map.blocks.length; e++) {
    const r = map.align[e];
    if (r >= 0 && r < place.block) {
      found = null;
      continue;
    }
    if (r >= 0) break;
    const text = map.blocks[e].text;
    for (
      let at = text.indexOf(words);
      at >= 0;
      at = text.indexOf(words, at + 1)
    ) {
      const whole =
        !(letter.test(words[0]) && letter.test(text[at - 1] ?? "")) &&
        !(
          letter.test(words[words.length - 1]) &&
          letter.test(text[at + words.length] ?? "")
        );
      if (!whole) continue;
      if (found) return null;
      found = { e, at };
    }
  }
  if (!found) return null;
  const b = map.blocks[found.e];
  return { from: b.at[found.at], to: b.at[found.at + words.length] };
}

type SourceMarks = typeof import("./proofreadSourceMarks");
let sourceMarks: SourceMarks | null = null;
/** The source view's diff couldn't be loaded (offline, say). */
let sourceFailed = false;

/**
 * The open document's suggestions in the text: the diff, and a popover at
 * the suggestion the writer points at (or puts the caret in, by keyboard
 * or a tap) with its kind, its reason, Accept and Reject. Typing goes on
 * as usual; a suggestion whose words change goes away.
 */
export function ReviewMarks({
  docId,
  markdown,
  view,
}: {
  docId: string;
  markdown: string;
  view: ProofreadView | null;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const drawn = useRef("");
  const drawnCount = useRef(0);
  const rootOf = (v: ProofreadView | null) =>
    !v
      ? null
      : v.kind === "visual"
        ? v.editor.isDestroyed
          ? null
          : v.editor.view.dom
        : (anchor.current
            ?.closest(".proofread-layer")
            ?.parentElement?.querySelector<HTMLElement>(".cm-editor") ?? null);
  // The editor's element, once the layer is on the page.
  const [root, setRoot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const now = rootOf(view);
    if (now !== root) setRoot(now);
  });
  shown = view && root ? { view, markdown, root } : null;
  const retries = useRef(0);

  // The diff. Finding places in the editor costs time in proportion to
  // the text, so it is built only when the suggestions or their marks
  // change, not on each keystroke: while the writer types, the editors
  // move it themselves, as they move their other marks.
  useLayoutEffect(() => {
    if (!view || !root) return;
    const what = JSON.stringify([
      docId,
      proofreads.suggestions(docId).map((s) => [s.id, s.replacement]),
      pointed,
      hovered,
      caret,
      [...reviews.values()].map((r) => [r.current, r.index]),
    ]);
    const lost =
      view.kind === "visual" && diffCount(view.editor) !== drawnCount.current;
    if (what === drawn.current && !lost) return;
    const { marks, behind } = marksOf(view, docId, markdown);
    // Not caught up with the text yet: built again in a moment.
    drawn.current = behind ? "" : what;
    if (!behind) retries.current = 0;
    else if (retries.current++ < 20) requestAnimationFrame(() => notify());
    if (view.kind === "visual")
      drawnCount.current = showDiff(view.editor, marks);
    else if (sourceMarks) sourceMarks.showSourceDiff(root, marks);
    else if (marks.length && !sourceFailed)
      void import("./proofreadSourceMarks").then(
        (part) => {
          sourceMarks = part;
          drawn.current = "";
          notify();
        },
        () => {
          // The card still has every suggestion, and says so.
          sourceFailed = true;
          notify();
        },
      );
  });
  // Gone with the editor it was drawn in.
  useEffect(
    () => () => {
      drawn.current = "";
      drawnCount.current = 0;
      hovered = caret = pointed = null;
      if (view?.kind === "visual") hideDiff(view.editor);
      else if (root && sourceMarks) sourceMarks.showSourceDiff(root, []);
    },
    [view, root],
  );

  // The editor's text replaced under the diff (another file opened in the
  // same editor, say): drawn again. Counting is cheap; finding places isn't.
  useEffect(() => {
    if (view?.kind !== "visual" || view.editor.isDestroyed) return;
    const editor = view.editor;
    const check = () => {
      if (diffCount(editor) !== drawnCount.current) notify();
    };
    editor.on("update", check);
    return () => void editor.off("update", check);
  }, [view]);

  // Pointing at a suggestion in the text, and the caret in one.
  useEffect(() => {
    if (!view || !root) return;
    let hide = 0;
    const idAt = (target: EventTarget | null) =>
      (target instanceof Element &&
        target.closest<HTMLElement>("[data-suggestion]")?.dataset.suggestion) ||
      null;
    const over = (event: MouseEvent) => {
      const id = idAt(event.target);
      if (!id) return;
      clearTimeout(hide);
      set("hovered", id);
    };
    const out = (event: MouseEvent) => {
      if (!idAt(event.target) || idAt(event.relatedTarget)) return;
      clearTimeout(hide);
      hide = window.setTimeout(() => {
        if (!pop.current?.matches(":hover")) set("hovered", null);
      }, 300);
    };
    let frame = 0;
    const follow = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const active = document.activeElement;
        const inside = root.contains(active) || !!pop.current?.contains(active);
        set("caret", inside ? caretIn(view, docId) : null);
      });
    };
    root.addEventListener("mouseover", over);
    root.addEventListener("mouseout", out);
    document.addEventListener("selectionchange", follow);
    document.addEventListener("focusin", follow);
    document.addEventListener("focusout", follow);
    // The visual editor takes a new selection a moment after the page's.
    if (view.kind === "visual") view.editor.on("selectionUpdate", follow);
    return () => {
      if (view.kind === "visual") view.editor.off("selectionUpdate", follow);
      clearTimeout(hide);
      cancelAnimationFrame(frame);
      root.removeEventListener("mouseover", over);
      root.removeEventListener("mouseout", out);
      document.removeEventListener("selectionchange", follow);
      document.removeEventListener("focusin", follow);
      document.removeEventListener("focusout", follow);
    };
  }, [view, root, docId]);

  const openId = hovered ?? caret;
  const s = openId
    ? proofreads.suggestions(docId).find((x) => x.id === openId)
    : undefined;

  // The popover sits just above the suggestion, or below it where there
  // is no room above.
  useLayoutEffect(() => {
    const el = pop.current;
    const layer = el?.parentElement;
    if (!el || !layer || !root || !s) return;
    const parts = [
      ...root.querySelectorAll<HTMLElement>(`[data-suggestion="${s.id}"]`),
    ].map((p) => p.getBoundingClientRect());
    if (!parts.length) {
      el.style.visibility = "hidden";
      return;
    }
    const top = Math.min(...parts.map((p) => p.top));
    const bottom = Math.max(...parts.map((p) => p.bottom));
    const left = Math.min(...parts.map((p) => p.left));
    const box = layer.getBoundingClientRect();
    const scroller = root.closest(".document-scroll")?.getBoundingClientRect();
    const above = top - el.offsetHeight - 6;
    const y = above < (scroller?.top ?? 0) + 4 ? bottom + 6 : above;
    const x = Math.max(
      4,
      Math.min(left - box.left - 8, layer.clientWidth - el.offsetWidth - 4),
    );
    el.style.top = `${y - box.top}px`;
    el.style.left = `${x}px`;
    el.style.visibility = "";
  });

  return (
    <>
      <span ref={anchor} hidden />
      {s && (
        <div
          ref={pop}
          className="proofread-pop"
          role="group"
          aria-label="AI suggestion"
          onMouseEnter={() => set("hovered", s.id)}
          onMouseLeave={() => {
            if (hovered === s.id) set("hovered", null);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            hovered = caret = null;
            notify();
            focusWriting();
          }}
        >
          <p>
            <strong>{KIND[s.kind] ?? s.kind}</strong> {s.reason}
          </p>
          <div className="proofread-actions">
            <Act
              className="proofread-action primary"
              onClick={() => {
                const back = pop.current?.contains(document.activeElement);
                void accept(s).then(() => {
                  if (!back) return;
                  focusWriting();
                });
              }}
            >
              <Check size={13} aria-hidden />
              Accept
            </Act>
            <Act
              className="proofread-action"
              onClick={() => {
                const back = pop.current?.contains(document.activeElement);
                reject(s);
                if (!back) return;
                focusWriting();
              }}
            >
              <X size={13} aria-hidden />
              Reject
            </Act>
          </div>
        </div>
      )}
    </>
  );
}

/** The suggestion the caret is in (or at the edge of), if no text is
 *  selected. */
function caretIn(view: ProofreadView, docId: string): string | null {
  if (view.kind === "source") {
    const { from, to } = view.source.getSelection();
    if (from !== to) return null;
    return (
      proofreads.suggestions(docId).find((s) => s.from <= from && from <= s.to)
        ?.id ?? null
    );
  }
  const { editor } = view;
  if (editor.isDestroyed || !editor.state.selection.empty) return null;
  return diffAt(editor, editor.state.selection.from);
}
