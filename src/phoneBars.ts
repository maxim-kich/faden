// The formatting bar and the top bar on phones: above the on-screen keyboard,
// off the line being written, and out of the way while typing.
import { useSyncExternalStore } from "react";
import { followVisibleArea } from "./visibleArea";

/** Phones, upright or sideways. The same query as in phoneBars.css. */
const PHONE = "(max-width: 759px), (max-height: 500px) and (pointer: coarse)";
export const onPhone = () => !!window.matchMedia?.(PHONE).matches;
export const usePhone = () =>
  useSyncExternalStore((changed) => {
    const list = window.matchMedia?.(PHONE);
    list?.addEventListener("change", changed);
    return () => list?.removeEventListener("change", changed);
  }, onPhone);

/** How far the writer scrolls by hand before a tucked bar comes back. */
const UNTUCK = 24;
const GAP = 8;

type Box = { top: number; bottom: number };

/**
 * How much of the bottom of the writing to keep the caret out of: the
 * formatting bar and a little space. Nothing on larger screens, where the
 * editors keep their own distance.
 */
export function roomForBar(from: Element): number {
  const scroller = from.closest(".document-scroll");
  if (!scroller || !onPhone()) return 0;
  const { bottom, height } = scroller.getBoundingClientRect();
  const bar = scroller.parentElement?.querySelector(".formatbar");
  const top = bar?.getBoundingClientRect().top || bottom;
  // Always leaves a line's worth of space to write in.
  return Math.max(GAP, Math.min(bottom - top + GAP, height - 40));
}

/**
 * For phones only. Fits the app to the part of the screen above the keyboard (phoneBars.css
 * says when), keeps the caret's line in view as that changes, and sets
 * `data-tucked` on the app while the writer types, until they scroll by hand.
 * phoneBars.css says what that tucks away. Returns a function that stops it.
 */
export function followPhoneBars(
  app: HTMLElement,
  scroller: HTMLElement,
  caret: () => Box | null | undefined,
): () => void {
  const stop = followVisibleArea(app, { zoomed: true });

  let { clientWidth: width, clientHeight: height } = scroller;
  const resized = new ResizeObserver(() => {
    const before = { width, height };
    ({ clientWidth: width, clientHeight: height } = scroller);
    if (!scroller.contains(document.activeElement)) return;
    const at = caret();
    if (!at) return;
    const box = scroller.getBoundingClientRect();
    // A writer who has scrolled away from the caret stays there, unless
    // turning the phone has laid the text out again.
    const seen = at.bottom > box.top && at.top < box.top + before.height;
    if (!seen && width === before.width) return;
    const under = at.bottom - (box.bottom - roomForBar(scroller));
    const over = box.top + GAP - at.top;
    if (under > 0) scroller.scrollTop += under;
    else if (over > 0) scroller.scrollTop -= over;
  });
  resized.observe(scroller);

  // Only scrolling by hand brings a bar back: the editors also scroll, to
  // follow the caret.
  let byHand = false;
  let moved = 0;
  let last = scroller.scrollTop;
  const tuck = (event: Event) => {
    if (
      !(event.target as Element).closest?.(".document-scroll, .document-find")
    )
      return;
    byHand = false;
    moved = 0;
    app.setAttribute("data-tucked", "");
  };
  const hand = () => {
    byHand = true;
  };
  const scrolled = () => {
    if (byHand) moved += Math.abs(scroller.scrollTop - last);
    last = scroller.scrollTop;
    if (moved >= UNTUCK) app.removeAttribute("data-tucked");
  };
  const typing = ["focusin", "click", "input"];
  for (const type of typing) app.addEventListener(type, tuck);
  scroller.addEventListener("touchmove", hand, { passive: true });
  scroller.addEventListener("wheel", hand, { passive: true });
  scroller.addEventListener("scroll", scrolled, { passive: true });
  return () => {
    stop();
    app.style.removeProperty("--visible-top");
    app.style.removeProperty("--visible-height");
    app.removeAttribute("data-keyboard");
    app.removeAttribute("data-tucked");
    resized.disconnect();
    for (const type of typing) app.removeEventListener(type, tuck);
    scroller.removeEventListener("touchmove", hand);
    scroller.removeEventListener("wheel", hand);
    scroller.removeEventListener("scroll", scrolled);
  };
}
