// The review of a proofread's suggestions in Approve mode: the diff in the
// text (proofreadMarks.ts, proofreadSourceMarks.ts), a small popover at a
// suggestion the writer points at or puts the caret in, and the review
// card beside the text with previous / next, each suggestion's Accept and
// Reject, and Accept all and Reject all. Edits go through the screen's one
// path (`apply` in proofreadScreen.tsx), one undoable step each. An
// accepted suggestion that is undone doesn't come back: its text is the
// writer's again. Loaded with the proofreading screen.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Minus, X } from "lucide-react";
import type { ProofreadJob, Suggestion } from "../core/proofreadJobs";
import {
  addNotice,
  apply,
  endedByView,
  focusWriting,
  notify,
  openSourceView,
  partFailure,
  proofreads,
  type ProofreadNotice,
} from "./proofreadScreen";
import { ProofreadIcon } from "./ProofreadButtons";
import {
  blockElement,
  editorMap,
  placeableInEditor,
  plainPlaces,
  whyNotPlaced,
} from "./proofreadPlaces";
import {
  diffAt,
  diffCount,
  hideDiff,
  INVISIBLE,
  blank as blankText,
  graphemes,
  partsOf,
  showDiff,
  withSigns,
  type DiffMark,
} from "./proofreadMarks";
import type { ProofreadView } from "./proofreadHub";
import { droppedText as leftOutText } from "../core/proofreadWords";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

/** How the writer's review of one proofread goes, and its tally: every
 *  line the writer reads about it is made from this. */
type Review = {
  /** The proofread, as last seen: its suggestions go with it. */
  job: ProofreadJob;
  /** Its suggestions still waiting, as last counted. */
  known: Set<string>;
  /** The suggestion walked to, and its place in the list. */
  current: string | null;
  index: number;
  accepted: number;
  rejected: number;
  /** Not made: their place in the editor couldn't be confirmed. */
  left: number;
  /** Dropped by the engine because the text changed. */
  stale: number;
  /** Of those, the ones dropped before the answer arrived. */
  readyStale: number;
  /** Changes the model made that weren't offered (too big, beside a
   *  formatting mark and the like): said on the card and in the tally. */
  dropped: number;
  /** A decision is being made: what goes meanwhile is counted by it. */
  busy: boolean;
  /** An accept is still waiting for the editor to take its edits: the
   *  card says so, and Accept is not pressed again meanwhile. */
  applying: boolean;
  /** The text from before the first accept is kept as a version. */
  kept: boolean;
  /** An edit that couldn't be made, to say so on the card. */
  problem: string;
  /** What to say about the last decision, if anything. */
  note: string;
  /** Folded to a tab for now by the writer; the marks stay in the text. */
  hidden: boolean;
};
const reviews = new Map<string, Review>();
const idsOf = (job: { docId: string; id: string }) =>
  new Set(
    proofreads
      .suggestions(job.docId)
      .filter((s) => s.jobId === job.id)
      .map((s) => s.id),
  );
const reviewOf = (job: ProofreadJob, stale = 0, dropped = 0) => {
  let r = reviews.get(job.id);
  if (!r) {
    r = {
      job,
      known: idsOf(job),
      current: null,
      index: 0,
      accepted: 0,
      rejected: 0,
      left: 0,
      stale,
      readyStale: stale,
      dropped,
      busy: false,
      applying: false,
      kept: false,
      problem: "",
      note: "",
      hidden: false,
    };
    reviews.set(job.id, r);
  }
  return r;
};

/** Folds a review to its tab, or opens it again. */
function hide(job: ProofreadJob) {
  reviewOf(job).hidden = true;
  notify();
}
function show(job: ProofreadJob) {
  reviewOf(job).hidden = false;
  notify();
}

/** A comment card is open in the margin: the reviews and the items of
 *  finished proofreads step aside, the marks staying in the text, and come
 *  back as the writer left them once it closes. */
let commentOpen = false;
/** Whether a comment card is open: proofreads' items step aside too. */
export const commentIsOpen = () => commentOpen;
export function commentCardOpen(open: boolean) {
  if (open === commentOpen) return;
  commentOpen = open;
  notify();
}

/** A proofread's suggestions arrived in Approve mode: its review starts,
 *  counting those already left out because the text changed. */
export function startReview(job: ProofreadJob, stale: number, dropped = 0) {
  reviewOf(job, stale, dropped);
}

const TALLY = ["accepted", "rejected", "left", "stale", "readyStale"] as const;

/** What of a review is kept with its proofread across a reload. */
export function reviewKept(jobId: string) {
  const r = reviews.get(jobId);
  if (!r) return null;
  return {
    ...Object.fromEntries(TALLY.map((k) => [k, r[k]])),
    kept: r.kept,
  };
}

/**
 * A proofread kept before a reload is back: its review goes on with the
 * tally it had (`stale`: left out before it was ready), and `dropped`, the suggestions whose words changed while
 * the page was closed, count as gone because the text changed. With none
 * left (`open` false), it closes at once and says so.
 */
export function restoreReview(
  job: ProofreadJob,
  stale: number,
  kept: unknown,
  dropped: number,
  open: boolean,
) {
  const r = reviewOf(job, stale);
  const tally = (kept && typeof kept === "object" ? kept : {}) as Record<
    string,
    unknown
  >;
  for (const k of TALLY) {
    const n = tally[k];
    if (typeof n === "number" && Number.isInteger(n) && n >= 0) r[k] = n;
  }
  r.kept = tally.kept === true;
  r.stale += dropped;
  if (!open) close(r);
  else if (dropped) proofreads.keep(job.id);
}

/**
 * The document's suggestions changed. Those that went without a decision
 * were dropped by the engine because the text changed; when none is
 * left, the review closes, however its last suggestion went.
 */
export function reviewChanged(docId: string) {
  for (const r of [...reviews.values()])
    if (r.job.docId === docId && !r.busy && recount(r))
      proofreads.keep(r.job.id);
}

function recount(r: Review) {
  const now = idsOf(r.job);
  let lost = 0;
  for (const id of r.known) if (!now.has(id)) lost++;
  r.stale += lost;
  r.known = now;
  const job = proofreads.jobs(r.job.docId).find((j) => j.id === r.job.id);
  if (job) r.job = job;
  else if (endedByView(r.job.id)) reviews.delete(r.job.id);
  else close(r);
  return lost;
}

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/**
 * What the review came to, in the writer's words. Counts that are zero are
 * left out. When the writer decided nothing, it says what became of the
 * proofread's suggestions instead, and that the text is as it was.
 */
function tally(r: {
  accepted: number;
  rejected: number;
  left: number;
  stale: number;
  dropped: number;
}) {
  const told = tallyOf(r);
  return r.dropped ? `${told} ${leftOutText(r.dropped)}` : told;
}

function tallyOf(r: {
  accepted: number;
  rejected: number;
  left: number;
  stale: number;
}) {
  const { accepted, rejected, left, stale } = r;
  const again = "To try again, proofread it in the Markdown source view.";
  if (!accepted && !rejected) {
    const n = left + stale;
    const found = `The proofread made ${plural(n, "suggestion", "suggestions")}`;
    const one = n === 1;
    if (!stale)
      return `${found}, but ${one ? "it" : "they"} couldn’t be placed exactly in your text, so nothing was changed. ${again}`;
    if (!left)
      return `${found}, but the text changed before you decided, so ${one ? "it" : "they"} went away and nothing was changed.`;
    return `${found}: ${left} couldn’t be placed exactly in your text, and ${stale} went away because the text changed, so nothing was changed. ${again}`;
  }
  const said = [
    `${[accepted && `${accepted} accepted`, rejected && `${rejected} rejected`]
      .filter(Boolean)
      .join(", ")}.`,
  ];
  if (left)
    said.push(
      `${plural(left, "suggestion", "suggestions")} couldn’t be placed exactly in your text, so ${left === 1 ? "it wasn’t" : "they weren’t"} made.`,
    );
  if (stale)
    said.push(
      `${plural(stale, "suggestion", "suggestions")} went away because the text changed.`,
    );
  if (!accepted) said.push("Your text wasn’t changed.");
  return said.join(" ");
}

/** The card goes, with the tally in its place. After Accept all, the
 *  closing line offers Undo for what it made. */
function close(
  r: Review,
  made?: Pick<ProofreadNotice, "count" | "undo" | "closed">,
) {
  if (reviews.get(r.job.id) !== r) return;
  reviews.delete(r.job.id);
  addNotice(r.job, {
    kind: "reviewed",
    message: tally(r),
    // What wasn't made, so the note stays until closed.
    left: r.left,
    stale: r.stale,
    dropped: r.dropped,
    ...made,
  });
}

const waiting = (s: Suggestion) =>
  proofreads.suggestions(s.docId).some((x) => x.id === s.id);

const CANT_PLACE =
  "This edit can’t be made in the visual editor here, so the text is as it was. You can accept it in the Markdown source view.";
const droppedText = (n: number) =>
  `${n === 1 ? "Another suggestion" : `${n} other suggestions`} no longer fit the text after that edit, so ${n === 1 ? "it was" : "they were"} dropped.`;
const frame = () => new Promise((done) => requestAnimationFrame(done));

/** How long an accept may take before the card says it is applying, in
 *  milliseconds: the editor may not be ready to take the edits yet. */
const APPLYING_AFTER = 300;

/** Says "Applying…" on the card if the accept that starts now is still
 *  going after a moment. Gives what ends it. */
function sayApplying(r: Review) {
  const timer = window.setTimeout(() => {
    if (!r.busy) return;
    r.applying = true;
    notify();
  }, APPLYING_AFTER);
  return () => {
    clearTimeout(timer);
    r.applying = false;
  };
}

/** Makes one suggestion, the one the button was drawn with, if it still
 *  waits. One that can't be made exactly here stays waiting. */
async function accept(s: Suggestion) {
  const job = proofreads.jobs(s.docId).find((j) => j.id === s.jobId);
  if (!job || !waiting(s)) return;
  const r = reviewOf(job);
  if (r.applying) return;
  r.busy = true;
  const done = sayApplying(r);
  try {
    const result = await apply(s.docId, s.jobId, s.id, !r.kept);
    r.problem = r.note = "";
    if (!result.ok) r.problem = result.message;
    else if (result.changes.length) {
      r.kept = true;
      r.accepted += result.changes.length;
      r.known.delete(s.id);
      // The editor's own Markdown reaches the app a moment later; what it
      // takes away then went with this edit.
      await frame();
      await frame();
    } else if (result.left) r.problem = CANT_PLACE;
  } finally {
    r.busy = false;
    done();
  }
  if (caret === s.id) caret = null;
  if (hovered === s.id) hovered = null;
  const lost = recount(r);
  if (lost && reviews.has(r.job.id)) r.note = droppedText(lost);
  proofreads.keep(r.job.id);
  notify();
}

function reject(s: Suggestion) {
  const job = proofreads.jobs(s.docId).find((j) => j.id === s.jobId);
  if (!job || !waiting(s)) return;
  const r = reviewOf(job);
  r.busy = true;
  const done = proofreads.reject(s.id);
  r.busy = false;
  if (done) {
    r.rejected++;
    r.known.delete(s.id);
  }
  r.problem = r.note = "";
  recount(r);
  proofreads.keep(r.job.id);
  notify();
}

function rejectAll(job: ProofreadJob) {
  const r = reviewOf(job);
  r.busy = true;
  const n = proofreads.rejectAll(job.docId, job.id);
  r.busy = false;
  r.rejected += n;
  r.known = idsOf(job);
  recount(r);
  notify();
}

/** Makes every suggestion still waiting, as one step; the closing line
 *  adds them to the tally and offers Undo for them. */
async function acceptAll(job: ProofreadJob) {
  const r = reviewOf(job);
  if (r.applying) return;
  const before = r.known.size;
  r.busy = true;
  const done = sayApplying(r);
  let result;
  try {
    result = await apply(job.docId, job.id, undefined, !r.kept);
  } finally {
    r.busy = false;
    done();
  }
  if (!result.ok) {
    r.problem = result.message;
    notify();
    return;
  }
  const made = result.changes.length;
  r.accepted += made;
  r.left += result.left;
  r.stale += Math.max(0, before - made - result.left);
  r.known = idsOf(job);
  if (made) r.kept = true;
  if (!r.known.size)
    close(r, {
      count: made,
      undo: made ? result.undo : null,
      closed: result.closed,
    });
  else recount(r);
  proofreads.keep(r.job.id);
  notify();
}

/** The suggestion pointed at in the card, in the text, and the one the
 *  caret is in. Only the open document's. */
let pointed: string | null = null;
let hovered: string | null = null;
let caret: string | null = null;
/** The suggestion whose popover Escape closed: it stays closed until the
 *  caret leaves that suggestion. */
let dismissed: string | null = null;
function set(which: "pointed" | "hovered" | "caret", id: string | null) {
  const old =
    which === "pointed" ? pointed : which === "hovered" ? hovered : caret;
  if (old === id) return;
  if (which === "pointed") pointed = id;
  else if (which === "hovered") hovered = id;
  else {
    caret = id;
    if (id !== dismissed) dismissed = null;
  }
  notify();
}

/** A paragraph marked for a moment, gone to from the card for a
 *  suggestion not drawn in it (editor positions). */
let flash: { from: number; to: number } | null = null;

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
  grammar: "Grammar",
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

/** Whether only spaces, line breaks or other characters you can't see
 *  change. */
const spacesOnly = (s: Suggestion) =>
  s.original !== s.replacement &&
  s.original.replace(INVISIBLE, "") === s.replacement.replace(INVISIBLE, "");

/** How much a spaces-only change shares at its start and end, so only
 *  the spaces that change are marked in the text. */
function sharedEnds(a: string, b: string) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  return { start, end };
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
  const r = reviewOf(job);
  r.current = s.id;
  r.index = suggestionsOf(job).findIndex((x) => x.id === s.id);
  reveal(s);
  notify();
}

/**
 * The editor's paragraph a suggestion belongs to, when its own place can't
 * be found: the one the Markdown's paragraph is matched with, or else the
 * only unmatched one between the matched paragraphs around it.
 */
function paragraphOf(map: ReturnType<typeof editorMap>, s: Suggestion) {
  const place = map.places.toReading(s.from, 1);
  if (!place) return null;
  const e = map.byReading.get(place.block);
  if (e !== undefined) return map.blocks[e];
  const between: number[] = [];
  for (let i = 0; i < map.blocks.length; i++) {
    const r = map.align[i];
    if (r >= 0 && r < place.block) between.length = 0;
    else if (r > place.block) break;
    else if (r < 0) between.push(i);
  }
  return between.length === 1 ? map.blocks[between[0]] : null;
}

/** Brings a suggestion into view in the writing's scroll area, unless it
 *  is already in clear view. */
function reveal(s: Suggestion) {
  if (!shown) return;
  const { view, markdown, root } = shown;
  let box: { top: number; bottom: number } | null = null;
  if (view.kind === "source") box = view.source.lines(s.from, s.to);
  else if (
    !view.editor.isDestroyed &&
    root.querySelector(`[data-suggestion="${s.id}"]`)
  )
    // Drawn: where it is drawn.
    box = root
      .querySelector(`[data-suggestion="${s.id}"]`)!
      .getBoundingClientRect();
  else if (!view.editor.isDestroyed) {
    const map = editorMap(view.editor, markdown);
    const pos = notInText.has(s.id) ? null : map.pos(s.from, 1);
    try {
      if (pos !== null) box = view.editor.view.coordsAtPos(pos);
      else {
        // Not drawn in the text: its paragraph, when that is known, is
        // brought into view and marked for a moment.
        const block = paragraphOf(map, s);
        const el = block && blockElement(view.editor, block.pos + 1);
        if (block && el) {
          box = el.getBoundingClientRect();
          const at = { from: block.pos, to: block.pos + block.node.nodeSize };
          flash = at;
          notify();
          setTimeout(() => {
            if (flash !== at) return;
            flash = null;
            notify();
          }, 1600);
        }
      }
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
  decides,
  unavailable,
  tip,
  tabIndex,
  className,
  onClick,
  children,
}: {
  label?: string;
  /** Its hover text, when shorter than its name. */
  tip?: string;
  act?: string;
  /** Accepts or rejects: the second click of a double click, which would
   *  land on whatever moved into its place, is ignored. */
  decides?: boolean;
  /** Why it can't be used now; it stays focusable and says so on hover. */
  unavailable?: string;
  tabIndex?: number;
  className: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className={className}
      aria-label={label}
      title={unavailable ?? tip ?? label}
      aria-disabled={unavailable ? true : undefined}
      aria-description={unavailable}
      data-act={act}
      tabIndex={tabIndex}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        if (unavailable || (decides && event.detail > 1)) return;
        onClick();
      }}
    >
      {children}
    </button>
  );
}

/** A button at the card's foot: the primary one, or the quiet one beside
 *  it, as in dialogs and on comment cards. It keeps the caret in the text,
 *  and the second click of a double click is ignored, as it would land on
 *  whatever moved into its place. */
function FootButton({
  primary,
  busy,
  onClick,
  children,
}: {
  primary?: boolean;
  /** Its action is under way: it says so and does nothing meanwhile. */
  busy?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={primary ? "default" : "ghost"}
      className="flex-1"
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        if (!busy && event.detail <= 1) onClick();
      }}
    >
      {children}
    </Button>
  );
}

/** Opens or closes why a suggestion can't be made in this view. */
function WhyButton({
  open,
  toggle,
}: {
  open: boolean;
  /** `keys`: pressed from the keyboard, so the explanation takes the
   *  focus; with a pointer, the focus stays where it is. */
  toggle: (keys: boolean) => void;
}) {
  return (
    <button
      type="button"
      className="proofread-review-whybutton"
      aria-expanded={open}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => toggle(event.detail === 0)}
    >
      Why?
    </button>
  );
}

/** Why each of `list` can't be made in the visual editor, as plain text
 *  to read, select or copy: worked out only when opened. */
function whyText(list: readonly Suggestion[]) {
  if (!shown || shown.view.kind !== "visual" || shown.view.editor.isDestroyed)
    return "";
  const { editor } = shown.view;
  const { markdown } = shown;
  return list
    .map((s) => {
      const reason = whyNotPlaced(editor, markdown, {
        from: s.from,
        to: s.to,
        insert: s.replacement,
      });
      const lines = [`${said(s)}`];
      if (!reason) lines.push("  It can be made now.");
      else {
        lines.push(`  ${reason.rule}`);
        if (reason.editor !== null) lines.push(`  Editor:   ${reason.editor}`);
        if (reason.markdown !== null)
          lines.push(`  Markdown: ${reason.markdown}`);
      }
      return lines.join("\n");
    })
    .join("\n\n");
}

function Why({ list }: { list: readonly Suggestion[] }) {
  const [text] = useState(() => whyText(list));
  const [copied, setCopied] = useState<"" | "copied" | "select">("");
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(""), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <div className="proofread-review-explain" role="region" aria-label="Why">
      <pre ref={box} tabIndex={0}>
        {text}
      </pre>
      <div className="proofread-review-explain-foot">
        <small>This stays on your device.</small>
        <button
          type="button"
          className="proofread-action"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            // Where the page may not copy, the text is selected instead,
            // for the writer's own copy.
            const select = () => {
              const range = document.createRange();
              if (box.current) range.selectNodeContents(box.current);
              getSelection()?.removeAllRanges();
              getSelection()?.addRange(range);
              setCopied("select");
            };
            if (!navigator.clipboard) return select();
            navigator.clipboard
              .writeText(text)
              .then(() => setCopied("copied"), select);
          }}
        >
          {copied === "copied"
            ? "Copied"
            : copied === "select"
              ? "Selected: copy it"
              : "Copy"}
        </button>
      </div>
    </div>
  );
}

/** A kind's name, and its class for the coloured dot. */
const kindOf = (s: Suggestion) => ({
  word: KIND[s.kind] ?? s.kind,
  dot: `k-${s.kind}`,
});

/** Text for the card. Where what changes is only spaces, a drawn sign for
 *  each space and a written one for each other character you can't see;
 *  spaces inside a change of words stay spaces. */
function signed(text: string) {
  if (!blankText(text)) return text;
  return [...text].map((c, i) =>
    c === " " ? (
      <span key={i} className="proofread-sp" role="img" aria-label="space" />
    ) : (
      withSigns(c)
    ),
  );
}

/** How much unchanged text a closed row keeps on each side of a change,
 *  so its one line always shows the change itself. */
const CONTEXT = 8;
const shortened = (text: string, where: "start" | "middle" | "end") => {
  const chars = graphemes(text);
  if (where === "start" && chars.length > CONTEXT)
    return `…${chars.slice(-CONTEXT).join("")}`;
  if (where === "end" && chars.length > CONTEXT)
    return `${chars.slice(0, CONTEXT).join("")}…`;
  if (where === "middle" && chars.length > 2 * CONTEXT)
    return `${chars.slice(0, CONTEXT).join("")}…${chars.slice(-CONTEXT).join("")}`;
  return text;
};

/** The suggestion as only its changed letters, as the text shows it; in a
 *  closed row (`compact`) with long unchanged stretches shortened. The
 *  whole change in words is beside it for screen readers. */
function Letters({ s, compact }: { s: Suggestion; compact?: boolean }) {
  const read = spacesOnly(s)
    ? { original: s.original, replacement: s.replacement, syntax: false }
    : asRead(s);
  const parts = partsOf(read.original, read.replacement);
  return (
    <>
      <span className={cn("proofread-word", read.syntax && "mono")} aria-hidden>
        {parts.map((p, i) =>
          p.kind === "same" ? (
            <span key={i}>
              {compact
                ? shortened(
                    p.text,
                    i === 0
                      ? "start"
                      : i === parts.length - 1
                        ? "end"
                        : "middle",
                  )
                : p.text}
            </span>
          ) : p.kind === "del" ? (
            <del key={i}>{signed(p.text)}</del>
          ) : (
            <ins key={i}>{signed(p.text)}</ins>
          ),
        )}
      </span>
      <span className="sr-only">{said(s)}</span>
    </>
  );
}

/** A kind's coloured dot, with its name for whoever can't see the colour. */
function Dot({
  kind,
  named = true,
}: {
  kind: { word: string; dot: string };
  /** False beside the kind's name in words, which says it already. */
  named?: boolean;
}) {
  return named ? (
    <span
      className={cn("proofread-dot", kind.dot)}
      role="img"
      aria-label={kind.word}
      title={kind.word}
    />
  ) : (
    <span className={cn("proofread-dot", kind.dot)} aria-hidden />
  );
}

/** A suggestion that waits: the change's place in the visual editor. */
const blockedOf = (s: Suggestion) => placing.get(s.id)?.made === false;

/**
 * The card beside a ready proofread's text in Approve mode, kept in view
 * while the page scrolls: where the review is ("3 of 7"), previous and
 * next, and Hide. Each suggestion is a row of its changed letters and a
 * dot for its kind; the current one opens with its kind in words (and a
 * reason, for one kept from an earlier version that gave them), and
 * Accept and Reject. Accept all and Reject all stay at the
 * foot. Hidden, it folds to a tab that says how many wait.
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
  const blocked = list.filter(blockedOf);
  // The explanation open: one suggestion's, or all of them ("all").
  const [why, setWhy] = useState<string | null>(null);
  // An explanation for all of them opens at the list's top: shown, and
  // its text focused.
  useEffect(() => {
    if (why !== "all") return;
    const ul = listRef.current;
    if (ul) ul.scrollTop = 0;
    if (byKeys.current)
      ul?.querySelector<HTMLElement>(".proofread-review-explain pre")?.focus();
  }, [why]);
  const byKeys = useRef(false);
  // The row the arrow keys are on: the one Tab comes back to.
  const [roving, setRoving] = useState<string | null>(null);
  const none = list.length > 0 && blocked.length === list.length;
  const stale = r?.readyStale ?? 0;
  const step = (delta: number) => {
    if (!list.length) return;
    walkTo(job, list[(at + delta + list.length) % list.length]);
  };

  // The row the text points at, or the current one, stays in view in the
  // list.
  const shownId =
    (hovered && list.some((s) => s.id === hovered) && hovered) || current?.id;
  useEffect(() => {
    const ul = listRef.current;
    const li = ul?.querySelector<HTMLElement>(`[data-id="${shownId}"]`);
    if (!ul || !li) return;
    // Measured from the list's own top, not the card's.
    const top =
      li.getBoundingClientRect().top -
      ul.getBoundingClientRect().top +
      ul.scrollTop;
    if (top < ul.scrollTop) ul.scrollTop = top;
    else if (top + li.offsetHeight > ul.scrollTop + ul.clientHeight)
      ul.scrollTop = top + li.offsetHeight - ul.clientHeight;
  }, [shownId, list.length, r?.hidden, commentOpen]);

  if (commentOpen) return null;
  if (r?.hidden)
    return (
      <div
        ref={(el) => {
          card.current = el;
          itemRef(el);
        }}
        className="proofread-item review folded"
        data-job={job.id}
      >
        <button
          type="button"
          className="proofread-tab"
          aria-label={`Show the ${plural(list.length, "suggestion", "suggestions")}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const had = card.current?.contains(document.activeElement);
            show(job);
            if (had)
              requestAnimationFrame(() =>
                document
                  .querySelector<HTMLElement>(
                    `.proofread-review[data-job="${job.id}"] .current .proofread-row-main`,
                  )
                  ?.focus(),
              );
          }}
        >
          <ProofreadIcon size={14} />
          <span>{plural(list.length, "suggestion", "suggestions")}</span>
        </button>
      </div>
    );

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
      // Escape closes an open explanation, else goes back to the writing.
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        if (why) {
          // Back to the "Why?" that opened it.
          const opener = card.current?.querySelector<HTMLElement>(
            '.proofread-review-whybutton[aria-expanded="true"]',
          );
          setWhy(null);
          opener?.focus();
        } else focusWriting();
      }}
    >
      <div className="proofread-review-head">
        <span className="proofread-review-count" aria-live="polite">
          {at + 1} of {list.length}
          <span className="sr-only"> suggestions</span>
        </span>
        <Act
          label="Previous suggestion"
          className="proofread-icon"
          onClick={() => step(-1)}
        >
          <ChevronLeft size={15} />
        </Act>
        <Act
          label="Next suggestion"
          className="proofread-icon"
          onClick={() => step(1)}
        >
          <ChevronRight size={15} />
        </Act>
        <span className="proofread-review-sep" aria-hidden />
        <Act
          label="Hide for now"
          className="proofread-icon"
          onClick={() => {
            const had = card.current?.contains(document.activeElement);
            hide(job);
            if (had)
              requestAnimationFrame(() =>
                document
                  .querySelector<HTMLElement>(
                    `.proofread-item.folded[data-job="${job.id}"] button`,
                  )
                  ?.focus(),
              );
          }}
        >
          <Minus size={15} />
        </Act>
      </div>
      {(part ||
        stale > 0 ||
        !!r?.dropped ||
        r?.applying ||
        r?.problem ||
        r?.note ||
        (sourceFailed && shown?.view.kind === "source")) && (
        <div className="proofread-review-notes">
          {part && <small className="proofread-review-note">{part}</small>}
          {stale > 0 && (
            <small className="proofread-review-note">
              {plural(stale, "suggestion was", "suggestions were")} left out
              because the text changed while the proofread ran.
            </small>
          )}
          {!!r?.dropped && (
            <small className="proofread-review-note">
              {leftOutText(r.dropped)}
            </small>
          )}
          {sourceFailed && shown?.view.kind === "source" && (
            <small className="proofread-review-note">
              The suggestions can’t be shown in the text here. They are all in
              the list below.
            </small>
          )}
          {r?.applying && (
            <small className="proofread-review-note" role="status">
              Applying…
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
        </div>
      )}
      <ul
        ref={listRef}
        className="proofread-review-list"
        // The rows are one stop for Tab; the arrows go between them.
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          const mains = [
            ...event.currentTarget.querySelectorAll<HTMLElement>(
              ".proofread-row-main",
            ),
          ];
          const at = mains.indexOf(document.activeElement as HTMLElement);
          if (at < 0) return;
          const next =
            mains[
              Math.max(
                0,
                Math.min(
                  mains.length - 1,
                  at + (event.key === "ArrowDown" ? 1 : -1),
                ),
              )
            ];
          setRoving(next?.closest("li")?.dataset.id ?? null);
          event.preventDefault();
          mains[
            Math.max(
              0,
              Math.min(
                mains.length - 1,
                at + (event.key === "ArrowDown" ? 1 : -1),
              ),
            )
          ]?.focus();
        }}
      >
        {why === "all" && (
          <li className="proofread-review-explain-row">
            <Why list={blocked} />
          </li>
        )}
        {list.map((s) => {
          const isCurrent = s.id === current?.id;
          const kind = kindOf(s);
          const stuck = blockedOf(s);
          const p = placing.get(s.id);
          return (
            <li
              key={s.id}
              data-id={s.id}
              className={cn(
                "proofread-row",
                isCurrent && "current",
                stuck && "blk",
                (hovered === s.id || caret === s.id) && "marked",
              )}
              onPointerEnter={() => set("pointed", s.id)}
              onPointerLeave={() => set("pointed", null)}
              onFocus={() => set("pointed", s.id)}
              onBlur={() => set("pointed", null)}
            >
              {/* Always first, so a row opened from the keyboard keeps
                  its focus. */}
              <Act
                label={`${kind.word}: ${said(s)}${
                  stuck ? " (can’t be made in this view)" : ""
                }`}
                className="proofread-row-main"
                tabIndex={
                  (list.some((x) => x.id === roving) ? roving : current?.id) ===
                  s.id
                    ? 0
                    : -1
                }
                onClick={() => walkTo(job, s)}
              >
                {!isCurrent && <Dot kind={kind} />}
                <Letters s={s} compact={!isCurrent} />
                {!isCurrent && (
                  <ChevronRight
                    size={14}
                    className="proofread-go"
                    aria-hidden
                  />
                )}
              </Act>
              {isCurrent && (
                <>
                  <span className="proofread-kindline">
                    <Dot kind={kind} named={false} />
                    {kind.word}
                  </span>
                  {(spacesOnly(s) || s.reason) && (
                    <span className="proofread-review-why">
                      {spacesOnly(s) && "Only spaces change. "}
                      {s.reason}
                    </span>
                  )}
                  {stuck && (
                    <span className="proofread-srcnote">
                      Only in the Markdown source
                      <span className="sr-only">: {BLOCKED_TIP}</span>{" "}
                      <WhyButton
                        open={why === s.id}
                        toggle={() => setWhy(why === s.id ? null : s.id)}
                      />
                    </span>
                  )}
                  {p && !stuck && (
                    <span className="proofread-review-why">
                      {placingText(p)}
                    </span>
                  )}
                  {why === s.id && <Why list={[s]} />}
                  <div className="proofread-decide">
                    <Act
                      label={`Accept: ${said(s)}${
                        stuck ? " (can’t be made in this view)" : ""
                      }`}
                      tip="Accept"
                      act="accept"
                      decides
                      unavailable={
                        stuck
                          ? BLOCKED_TIP
                          : r?.applying
                            ? "Applying…"
                            : undefined
                      }
                      className="proofread-decide-icon"
                      onClick={() => {
                        keepFocus(card.current, "accept", () => accept(s));
                      }}
                    >
                      <Check size={14} aria-hidden />
                    </Act>
                    <Act
                      label={`Reject: ${said(s)}`}
                      tip="Reject"
                      act="reject"
                      decides
                      className="proofread-decide-icon"
                      onClick={() => {
                        keepFocus(card.current, "reject", () => reject(s));
                      }}
                    >
                      <X size={14} aria-hidden />
                    </Act>
                  </div>
                </>
              )}
            </li>
          );
        })}
      </ul>
      <div className="proofread-review-foot">
        {blocked.length > 0 && !none && (
          <div className="proofread-review-fnote">
            <span>
              {blocked.length} can only be made in the Markdown source.
            </span>
            <button
              type="button"
              className="proofread-link"
              onMouseDown={(event) => event.preventDefault()}
              onClick={openSourceView}
            >
              Open
            </button>
            <WhyButton
              open={why === "all"}
              toggle={(keys) => {
                byKeys.current = keys;
                setWhy(why === "all" ? null : "all");
              }}
            />
          </div>
        )}
        {none ? (
          <>
            <div className="proofread-review-fnote">
              <span>
                {list.length === 1
                  ? "This one can’t be made in this view."
                  : "None of these can be made in this view."}
              </span>
              <WhyButton
                open={why === "all"}
                toggle={(keys) => {
                  byKeys.current = keys;
                  setWhy(why === "all" ? null : "all");
                }}
              />
            </div>
            <FootButton primary onClick={openSourceView}>
              Open in Markdown source
            </FootButton>
            <FootButton
              onClick={() =>
                keepFocus(card.current, "none", () => rejectAll(job))
              }
            >
              Reject all
            </FootButton>
          </>
        ) : (
          <div className="proofread-review-frow">
            <FootButton
              primary
              busy={r?.applying}
              onClick={() =>
                keepFocus(card.current, "none", () => acceptAll(job))
              }
            >
              Accept all
            </FootButton>
            <FootButton
              onClick={() =>
                keepFocus(card.current, "none", () => rejectAll(job))
              }
            >
              Reject all
            </FootButton>
          </div>
        )}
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
  // Not the caret's suggestion: drawing it anew under the caret would
  // put the editor's selection out of step with the page's.
  const stateOf = (s: Suggestion) =>
    cn(
      currents.has(s.id) && "current",
      (pointed === s.id || hovered === s.id) && "pointed",
    );
  const mark = (s: Suggestion, from: number, to: number): DiffMark => {
    const read =
      view.kind === "source"
        ? { original: s.original, replacement: s.replacement, syntax: s.syntax }
        : asRead(s);
    const shown =
      view.kind === "source"
        ? markdown.slice(from, to)
        : view.editor.state.doc.textBetween(from, to, "\n", "￼");
    return {
      id: s.id,
      from,
      to,
      ...read,
      state: stateOf(s),
      exact: shown === read.original,
    };
  };
  if (view.kind === "source")
    return { marks: list.map((s) => mark(s, s.from, s.to)), behind };
  const editor = view.editor;
  if (editor.isDestroyed || !list.length) return { marks: [], behind };
  const map = editorMap(editor, markdown);
  // A change of plain words is drawn where making it would type it (the
  // same rule, asked of the code that makes it), so what is drawn is what
  // Accept changes; others where their block is shown as the Markdown
  // reads it. A suggestion with no confirmed place is in the card only.
  const typed = plainPlaces(
    editor,
    markdown,
    list.map((s) => ({ from: s.from, to: s.to, insert: s.replacement })),
  );
  const marks: DiffMark[] = [];
  list.forEach((s, i) => {
    const place = typed[i];
    if (place) {
      marks.push(mark(s, place.from, place.to));
      return;
    }
    const from = map.pos(s.from, 1);
    const to = map.pos(s.to, -1);
    if (from === null || to === null || to < from) return;
    const read = asRead(s);
    if (
      !read.syntax &&
      editor.state.doc.textBetween(from, to, "\n", "￼") !== read.original
    )
      return;
    marks.push(mark(s, from, to));
  });
  return { marks, behind };
}

let madeCache: {
  key: string;
  doc: unknown;
  markdown: string;
  made: boolean[];
} | null = null;

/**
 * For the visual editor: the suggestions that aren't drawn, or that Accept
 * can't make here (asked of the code that makes them), and whether their
 * paragraph is known. The source view shows and makes every one.
 */
function placingOf(
  view: ProofreadView,
  docId: string,
  markdown: string,
  marks: readonly DiffMark[],
) {
  const out = new Map<string, Placing>();
  if (view.kind !== "visual" || view.editor.isDestroyed) return out;
  const list = proofreads.suggestions(docId);
  if (!list.length) return out;
  // Whether Accept can make each: the same until the suggestions or the
  // editor's text change, so not asked again when only marks move.
  const key = list.map((s) => `${s.id}:${s.from}`).join();
  const doc = view.editor.state.doc;
  if (
    madeCache?.key !== key ||
    madeCache.doc !== doc ||
    madeCache.markdown !== markdown
  )
    madeCache = {
      key,
      doc,
      markdown,
      made:
        placeableInEditor(
          view.editor,
          markdown,
          list.map((s) => ({ from: s.from, to: s.to, insert: s.replacement })),
        ) ?? list.map(() => true),
    };
  const { made } = madeCache;
  let map: ReturnType<typeof editorMap> | null = null;
  list.forEach((s, i) => {
    const drawn = marks.some((m) => m.id === s.id);
    if (drawn && made[i]) return;
    map ??= editorMap(view.editor, markdown);
    out.set(s.id, {
      drawn: drawn && made[i],
      made: made[i],
      paragraph: !!paragraphOf(map, s),
    });
  });
  return out;
}

type SourceMarks = typeof import("./proofreadSourceMarks");
let sourceMarks: SourceMarks | null = null;
/** The source view's diff couldn't be loaded (offline, say); it is tried
 *  again with the next change of the suggestions. */
let sourceFailed = false;
/**
 * The open document's suggestions that the visual editor can't show or
 * make as they are, and why; those not in it are drawn and Accept makes
 * them.
 */
type Placing = {
  /** Drawn in the text. */
  drawn: boolean;
  /** Accept can make it in this view. */
  made: boolean;
  /** Its paragraph is known, to go to. */
  paragraph: boolean;
};
let placing = new Map<string, Placing>();
const notInText = {
  has: (id: string) => !!placing.get(id) && !placing.get(id)!.drawn,
};

const BLOCKED_TIP =
  "Can’t be made in the visual editor here. Accept it in the Markdown source view.";

/** One item's short line about where it can be made. */
function placingText(p: Placing) {
  if (p.made) return "Not shown in the text; Accept still makes it.";
  return "Can’t be made here; accept it in the source view.";
}

/** A suggestion in words, for a button's name: “this → This”. */
const said = (s: Suggestion) =>
  spacesOnly(s)
    ? spacesInWords(s)
    : `${asRead(s).original} → ${asRead(s).replacement}`;

const NUMBERS = [
  "no",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
];
const KINDS: [RegExp, string, string][] = [
  [/ /g, "space", "spaces"],
  [/\u00a0/g, "non-breaking space", "non-breaking spaces"],
  [/\t/g, "tab", "tabs"],
  [/\r?\n/g, "line break", "line breaks"],
];

/** The invisible characters of `text` in words: “three spaces and a tab”,
 *  or “nothing”. */
function invisibleInWords(text: string) {
  const parts: string[] = [];
  let rest = text;
  for (const [pattern, one, many] of KINDS) {
    const n = rest.match(pattern)?.length ?? 0;
    rest = rest.replace(pattern, "");
    if (n) parts.push(n === 1 ? `one ${one}` : `${NUMBERS[n] ?? n} ${many}`);
  }
  const other = rest.match(INVISIBLE)?.length ?? 0;
  if (other)
    parts.push(
      other === 1
        ? "one invisible character"
        : `${NUMBERS[other] ?? other} invisible characters`,
    );
  return parts.length ? parts.join(" and ") : "nothing";
}

/** A change of spaces only in words, for a screen reader and a button's
 *  name: “three spaces to one space”. Only what changes is named. */
function spacesInWords(s: Suggestion) {
  const { start, end } = sharedEnds(s.original, s.replacement);
  const cut = (t: string) => t.slice(start, t.length - end);
  return `${invisibleInWords(cut(s.original))} to ${invisibleInWords(cut(s.replacement))}`;
}

/**
 * The open document's suggestions in the text: the diff, and a popover at
 * the suggestion the writer points at (or puts the caret in, by keyboard
 * or a tap) with its kind, Accept and Reject. Typing goes on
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
      flash,
      [...reviews.values()].map((r) => [r.current, r.index]),
    ]);
    const lost =
      view.kind === "visual" && diffCount(view.editor) !== drawnCount.current;
    if (what === drawn.current && !lost) return;
    const built = marksOf(view, docId, markdown);
    const { behind } = built;
    let { marks } = built;
    // Not caught up with the text yet: built again in a moment.
    drawn.current = behind ? "" : what;
    if (!behind) retries.current = 0;
    else if (retries.current++ < 20) requestAnimationFrame(() => notify());
    if (!behind) {
      const now = placingOf(view, docId, markdown, marks);
      // One Accept would refuse is not drawn as if it could be made.
      marks = marks.filter((m) => now.get(m.id)?.made !== false);
      if (JSON.stringify([...now]) !== JSON.stringify([...placing])) {
        placing = now;
        requestAnimationFrame(() => notify());
      }
    }
    if (view.kind === "visual")
      drawnCount.current = showDiff(view.editor, marks, flash);
    else if (sourceMarks) sourceMarks.showSourceDiff(root, marks);
    else if (marks.length)
      void import("./proofreadSourceMarks").then(
        (part) => {
          sourceMarks = part;
          sourceFailed = false;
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

  // What the visual editor can make depends on the whole text (a stray
  // `*` deleted elsewhere can let a paragraph line up again): checked
  // anew once the writer pauses, not on each keystroke.
  useEffect(() => {
    if (view?.kind !== "visual" || !proofreads.suggestions(docId).length)
      return;
    const timer = window.setTimeout(() => {
      drawn.current = "";
      notify();
    }, 400);
    return () => clearTimeout(timer);
  }, [markdown, view, docId]);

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
      // A caret that leaves the suggestion Escape closed, even for a
      // moment, opens it again when it comes back.
      if (dismissed && caretIn(view, docId) !== dismissed) {
        dismissed = null;
        notify();
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const active = document.activeElement;
        const inside = root.contains(active) || !!pop.current?.contains(active);
        set("caret", inside ? caretIn(view, docId) : null);
      });
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (!hovered && (!caret || caret === dismissed)) return;
      event.preventDefault();
      event.stopPropagation();
      closePopover();
    };
    root.addEventListener("mouseover", over);
    root.addEventListener("mouseout", out);
    root.addEventListener("keydown", escape, true);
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
      root.removeEventListener("keydown", escape, true);
      document.removeEventListener("selectionchange", follow);
      document.removeEventListener("focusin", follow);
      document.removeEventListener("focusout", follow);
    };
  }, [view, root, docId]);

  const openId = hovered ?? (caret !== dismissed ? caret : null);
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
            event.preventDefault();
            closePopover();
            focusWriting();
          }}
        >
          <p>
            <strong>{KIND[s.kind] ?? s.kind}</strong>
            {s.reason && ` ${s.reason}`}
          </p>
          <div className="proofread-actions">
            <Act
              decides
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
              decides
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

/** Escape: the popover closes, and one opened by the caret stays closed
 *  until the caret leaves that suggestion. */
function closePopover() {
  if (caret) dismissed = caret;
  hovered = null;
  notify();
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
