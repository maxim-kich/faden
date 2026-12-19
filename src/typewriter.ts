// Typewriter scrolling: keeps the line being written at a steady height.
//
// Editors call `followCaret` only when they would otherwise scroll the
// selection into view (typing, keyboard movement, undo), never for mouse
// clicks or selections, so a click or a wheel scroll is left where it is
// until the writer types again.

import { roomForBar } from "./phoneBars";

/** The html class that turns typewriter scrolling on. */
// Named before the rename to Faden and kept on purpose: a writer's custom
// CSS can target it. Never rename it; tests/kept-names.test.js pins it.
export const TYPEWRITER_CLASS = "margin-typewriter";
/** Fired on window when typewriter scrolling is turned on or off. */
export const TYPEWRITER_EVENT = "faden:typewriter";
/** Where the caret line rests, as a share of the visible writing area. */
export const TYPEWRITER_LINE = 0.5;
/** Time constant of the glide; a line's move settles in about 0.25 s. */
const GLIDE_MS = 80;

export const typewriterOn = () =>
  document.documentElement.classList.contains(TYPEWRITER_CLASS);

const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** The scrolling element that holds the writing. */
export function writingScroller(from: Element): HTMLElement | null {
  const known = from.closest<HTMLElement>(".document-scroll");
  if (known) return known;
  for (let el = from.parentElement; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if (/(auto|scroll)/.test(overflowY) && el.scrollHeight > el.clientHeight)
      return el;
  }
  return null;
}

/**
 * The part of the scroller the writer can see: on phones the formatting bar
 * lies over its end, and the on-screen keyboard can cover the bottom of the
 * layout viewport.
 */
function visibleArea(scroller: HTMLElement) {
  const rect = scroller.getBoundingClientRect();
  const end = rect.bottom - roomForBar(scroller);
  let top = rect.top;
  let bottom = end;
  const vv = window.visualViewport;
  if (vv) {
    top = Math.max(top, vv.offsetTop);
    bottom = Math.min(bottom, vv.offsetTop + vv.height);
  }
  if (bottom - top < 40) return { top: rect.top, bottom: end };
  return { top, bottom };
}

type Glide = {
  /**
   * `recheck` measures again where the glide should end; it runs once when
   * the glide settles, for text whose layout settled meanwhile.
   */
  to(top: number, smooth: boolean, recheck?: () => number | null): void;
  stop(): void;
  target(): number | null;
};
const glides = new WeakMap<HTMLElement, Glide>();

/**
 * Wheel events closer together than this belong to one stream. Coasting
 * comes every frame, but a slow keystroke in a long text can hold the next
 * event back for a while.
 */
const WHEEL_STREAM_GAP = 250;
/** The longest pause in a stream when a keystroke falls inside it. */
const TYPED_GAP = 600;
/** The hold ends once the page has been still this long. */
const HOLD_QUIET = 100;
/** How long after typing a coasting wheel stream is held off. */
const TYPED_RECENTLY = 1000;

/**
 * One glide per scroller. Each frame closes a fixed share of the remaining
 * distance, so a new target while typing fast bends the motion instead of
 * restarting it: no jitter, no overshoot.
 *
 * Typing while a trackpad flick is still coasting (macOS sends the coasting
 * as more wheel events) means the writer is done with that scroll: the glide
 * holds the caret line until the coasting ends, instead of handing over to
 * it. A fresh swipe still takes over at once.
 */
function glideFor(scroller: HTMLElement): Glide {
  const known = glides.get(scroller);
  if (known) return known;
  let frame = 0;
  let pos = 0;
  let goal = 0;
  let last = 0;
  let written = -1;
  /** When the writer last typed (or moved the caret) here. */
  let typedAt = -Infinity;
  // The wheel stream, timed by the events themselves, so a busy main thread
  // doesn't split one stream into two.
  let streamStart = -Infinity;
  let wheelStamp = -Infinity;
  let wheelDelta = 0;
  /** Holding the line against a coasting wheel stream. */
  let holding = false;
  /** When the page last moved under the glide, or a wheel event came. */
  let movedAt = -Infinity;
  /** Whether a wheel event continues its stream and dies down, as coasting does. */
  const coasting = (event: WheelEvent) => {
    const d = event.deltaY;
    const gap = event.timeStamp - wheelStamp;
    // A keystroke in between can hold the next event back longer.
    const acrossTyping =
      wheelStamp < typedAt && event.timeStamp >= typedAt && gap < TYPED_GAP;
    const inStream = gap < WHEEL_STREAM_GAP || acrossTyping;
    const continues =
      inStream &&
      (d === 0 ||
        (Math.sign(d) === Math.sign(wheelDelta) &&
          Math.abs(d) <= Math.abs(wheelDelta) + 2));
    if (!inStream) streamStart = event.timeStamp;
    wheelStamp = event.timeStamp;
    if (d) wheelDelta = d;
    return continues;
  };
  // While holding, coasting is cancelled where the browser allows it (Safari);
  // elsewhere the glide puts the line back each frame.
  const hold = (event: WheelEvent) => {
    if (coasting(event)) {
      movedAt = performance.now();
      if (event.cancelable) event.preventDefault();
      return;
    }
    takeOver(event);
  };
  const release = () => {
    if (!holding) return;
    holding = false;
    scroller.removeEventListener("wheel", hold);
  };
  // WebKit on macOS scrolls for a wheel event before the page hears of it,
  // and the glide's next write of scrollTop cancels that scroll: the writer's
  // wheel would be dropped. While gliding, a wheel listener that isn't
  // passive makes WebKit wait for the page, which stops the glide first; only
  // while gliding, so plain scrolling never waits. Even so, WebKit can still
  // drop the wheel event that stops a fast glide, so `takeOver` checks.
  let waitsForPage = false;
  const letPageGoFirst = () => {};
  const blockWheel = (on: boolean) => {
    if (on === waitsForPage) return;
    waitsForPage = on;
    if (on)
      scroller.addEventListener("wheel", letPageGoFirst, { passive: false });
    else scroller.removeEventListener("wheel", letPageGoFirst);
  };
  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    blockWheel(false);
    release();
  };
  /**
   * The writer's wheel stopped the glide: the page must follow it. If the
   * browser hasn't moved the page two frames later, it dropped the scroll,
   * and it is done here instead.
   */
  const takeOver = (event: WheelEvent) => {
    const wasGliding = frame !== 0;
    stop();
    // A pinch on a trackpad comes as a wheel event with ctrlKey: a zoom.
    if (!wasGliding || event.ctrlKey || !event.deltaY) return;
    const from = scroller.scrollTop;
    const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE;
    const pages = event.deltaMode === WheelEvent.DOM_DELTA_PAGE;
    const by = event.deltaY * (lines ? 16 : pages ? scroller.clientHeight : 1);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (event.defaultPrevented || frame) return;
        if (Math.abs(scroller.scrollTop - from) < 1) scroller.scrollBy(0, by);
      }),
    );
  };
  const run = () => {
    if (frame) return;
    pos = scroller.scrollTop;
    written = -1;
    last = performance.now();
    blockWheel(true);
    frame = requestAnimationFrame(tick);
  };
  const tick = (now: number) => {
    const moved = written >= 0 && Math.abs(scroller.scrollTop - written) > 2;
    // The writer taking over (wheel, touch, scrollbar, a click, focus
    // moving to find or a heading) stops the glide through its own event.
    // Anything else that moves the page is layout: the source view keeping
    // its place as it measures lines, an image loading. The glide follows
    // the text there; while holding, the move is the coasting it holds off.
    if (moved && holding) movedAt = now;
    else if (moved) {
      const shift = scroller.scrollTop - written;
      pos += shift;
      goal = clamp(goal + shift);
    }
    const dt = Math.min(64, Math.max(0, now - last));
    last = now;
    pos = smoothMotion
      ? pos + (goal - pos) * (1 - Math.exp(-dt / GLIDE_MS))
      : goal;
    if (Math.abs(goal - pos) < 0.5) pos = goal;
    scroller.scrollTop = pos;
    written = scroller.scrollTop;
    // The hold ends once the wheel events stop and nothing moves the page
    // any more (browsers finish each wheel step with a short animation).
    if (holding && now - movedAt > HOLD_QUIET) release();
    const settled = pos === goal && !holding && !corrected();
    frame = settled ? 0 : requestAnimationFrame(tick);
    if (settled) blockWheel(false);
  };
  let smoothMotion = true;
  let recheck: (() => number | null) | undefined;
  const clamp = (top: number) =>
    Math.min(
      Math.max(0, scroller.scrollHeight - scroller.clientHeight),
      Math.max(0, top),
    );
  /** A new goal from the recheck, if the line has moved since. */
  const corrected = () => {
    const measure = recheck;
    recheck = undefined;
    const top = measure?.();
    if (top == null || Math.abs(clamp(top) - goal) <= 1) return false;
    goal = clamp(top);
    return true;
  };
  // A wheel or touch hands scrolling back to the writer at once, unless it
  // is the coasting of a flick the writer has since typed through.
  scroller.addEventListener(
    "wheel",
    (event) => {
      if (holding) return; // `hold` decides.
      const coast = coasting(event);
      if (
        coast &&
        streamStart < typedAt &&
        performance.now() - typedAt < TYPED_RECENTLY
      ) {
        holding = true;
        movedAt = performance.now();
        scroller.addEventListener("wheel", hold, { passive: false });
        run();
        return;
      }
      takeOver(event);
    },
    { passive: true },
  );
  scroller.addEventListener("touchstart", stop, { passive: true });
  scroller.addEventListener("pointerdown", stop, { passive: true });
  const glide: Glide = {
    to(top, smooth, check) {
      goal = clamp(top);
      recheck = check;
      typedAt = performance.now();
      smoothMotion = smooth;
      if (!smooth) {
        scroller.scrollTop = goal;
        pos = goal;
        written = scroller.scrollTop;
        if (holding) return;
        stop();
        // Reduced motion: the recheck lands at once, a frame later.
        requestAnimationFrame(() => {
          if (!frame && corrected()) scroller.scrollTop = pos = goal;
        });
        return;
      }
      if (frame) return;
      if (Math.abs(goal - scroller.scrollTop) < 1 && !corrected()) return;
      run();
    },
    stop,
    target: () => (frame ? goal : null),
  };
  glides.set(scroller, glide);
  return glide;
}

export type CaretBox = { top: number; bottom: number };

/**
 * Scrolls so the caret line sits at the typewriter line. `measure` runs in
 * the next frame, after the editor has updated its text, and calls made in
 * the same frame are merged.
 */
const pending = new Map<
  HTMLElement,
  { measure: () => CaretBox | null; smooth: boolean }
>();
let scheduled = 0;
export function followCaret(
  scroller: HTMLElement,
  measure: () => CaretBox | null,
  { smooth = true } = {},
) {
  const previous = pending.get(scroller);
  pending.set(scroller, {
    measure,
    smooth: smooth && (previous?.smooth ?? true),
  });
  if (scheduled) return;
  scheduled = requestAnimationFrame(() => {
    scheduled = 0;
    const jobs = [...pending];
    pending.clear();
    for (const [el, job] of jobs) {
      if (!el.isConnected) continue;
      let box: CaretBox | null = null;
      try {
        box = job.measure();
      } catch {
        box = null;
      }
      if (!box) continue;
      const deltaOf = (caret: CaretBox) => {
        const area = visibleArea(el);
        const line = area.top + (area.bottom - area.top) * TYPEWRITER_LINE;
        return (caret.top + caret.bottom) / 2 - line;
      };
      const delta = deltaOf(box);
      const recheck = () => {
        try {
          const again = job.measure();
          return again && el.isConnected ? el.scrollTop + deltaOf(again) : null;
        } catch {
          return null;
        }
      };
      const glide = glideFor(el);
      // Already gliding to this line: keep going without a new start.
      if (
        glide.target() !== null &&
        Math.abs(el.scrollTop + delta - glide.target()!) < 1
      )
        continue;
      if (Math.abs(delta) < 1 && glide.target() === null) continue;
      glide.to(el.scrollTop + delta, job.smooth && !reducedMotion(), recheck);
    }
  });
}

/**
 * Stops typewriter scrolling in this scroller, now and for measures still
 * waiting. Called when the writing loses focus: whatever took it (find, a
 * jump to a heading) may scroll on its own, and a glide still running would
 * cancel that scroll.
 */
export function stopFollowing(scroller: HTMLElement | null) {
  if (!scroller) return;
  pending.delete(scroller);
  glides.get(scroller)?.stop();
}

/**
 * Puts the caret line at the typewriter line at once, in this task: as
 * hyper focus starts with focus mode, whose move then carries the line
 * from where it was to the middle in one go.
 */
export function centerNow(scroller: HTMLElement, caret: CaretBox) {
  stopFollowing(scroller);
  const area = visibleArea(scroller);
  const line = area.top + (area.bottom - area.top) * TYPEWRITER_LINE;
  scroller.scrollTop += (caret.top + caret.bottom) / 2 - line;
}
