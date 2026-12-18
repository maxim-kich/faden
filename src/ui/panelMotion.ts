import { useLayoutEffect, useRef, type RefObject } from "react";

/** About --motion-base and --motion-slow, with --motion-ease: out, gently. */
const MOTION = { duration: 200, easing: "cubic-bezier(0.2, 0, 0, 1)" };

/** Marks the animations made here, so a change can take over from them. */
const ID = "panel-motion";

/** How far a right-hand panel travels as it comes and goes: from the
    views card's side towards the sheet. */
const TRAVEL = 14;

/** The right-hand panels, by kind. */
const SIDE = {
  find: ":scope > .main > .document-find",
  history: ":scope > .main > .history-panel",
} as const;
type Side = keyof typeof SIDE;

/** Where a right-hand panel was, as it showed then: its corner within the
    writing area (which glides by itself), how opaque it was, and whether
    it was on its way out. */
type Panel = { x: number; y: number; opacity: number; leaving: boolean };

/** Where things were: the writing area's centre, the sheet's, the file
    tray's width, and the right-hand panels. */
type Place = {
  centre: number;
  sheet: number;
  tray: number;
  side: Partial<Record<Side, Panel>>;
};

const ours = (el: Element) => el.getAnimations().filter((a) => a.id === ID);

function panel(el: HTMLElement, area: DOMRect): Panel {
  const box = el.getBoundingClientRect();
  return {
    x: box.left - area.left,
    y: box.top - area.top,
    // Only read while one of ours plays: otherwise it is fully shown.
    opacity: ours(el).length ? Number(getComputedStyle(el).opacity) : 1,
    leaving: el.classList.contains("leaving"),
  };
}

function measure(app: HTMLElement | null, sides = true): Place | null {
  const main = app?.querySelector<HTMLElement>(":scope > .main");
  if (!app || !main) return null;
  const box = main.getBoundingClientRect();
  const tray = app.querySelector<HTMLElement>(
    ":scope > .sidebar, :scope > .files-strip",
  );
  const sheet = main
    .querySelector(".document-scroll > :not([hidden])")
    ?.getBoundingClientRect();
  const side: Place["side"] = {};
  for (const kind of sides ? (Object.keys(SIDE) as Side[]) : []) {
    const el = app.querySelector<HTMLElement>(SIDE[kind]);
    if (el) side[kind] = panel(el, box);
  }
  return {
    centre: box.left + box.width / 2,
    sheet: sheet ? sheet.left + sheet.width / 2 : box.left + box.width / 2,
    tray: tray?.offsetWidth ?? 0,
    side,
  };
}

const glide = (el: Element, keyframes: Keyframe[], fill?: FillMode) =>
  Object.assign(el.animate(keyframes, { ...MOTION, fill }), { id: ID });

/**
 * Version history and find, beside the sheet. Each comes in from the
 * views card's side as it fades in, goes back that way as it fades out,
 * and glides to its new place when the other one comes or goes above or
 * below it. Each starts from where and how it showed a moment ago, so a
 * quick toggle takes over from the last move instead of jumping, and only
 * a panel on its way out is left faded (until it is gone).
 */
function moveSide(page: HTMLElement, was: Place["side"]) {
  const main = page.querySelector(":scope > .main");
  if (!main) return;
  for (const kind of Object.keys(SIDE) as Side[]) {
    const el = page.querySelector<HTMLElement>(SIDE[kind]);
    if (!el) continue;
    const then = was[kind];
    const leaving = el.classList.contains("leaving");
    // Already on its way out, and staying so: let it finish.
    if (then?.leaving && leaving) continue;
    ours(el).forEach((a) => a.cancel());
    const now = panel(el, main.getBoundingClientRect());
    // Not there a moment ago: it comes from the card's side, unseen.
    const from = then ?? { ...now, x: now.x + TRAVEL, opacity: 0 };
    const dx = from.x - now.x;
    const dy = from.y - now.y;
    const start = { translate: `${dx}px ${dy}px`, opacity: from.opacity };
    if (leaving)
      glide(
        el,
        [start, { translate: `${TRAVEL}px 0`, opacity: 0 }],
        "forwards",
      );
    else if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1 || from.opacity < 1)
      glide(el, [start, { translate: "0 0", opacity: 1 }]);
  }
}

const fadeIn = (el: Element) =>
  el.animate([{ opacity: 0 }, { opacity: 1 }], MOTION);

/**
 * A side panel opening or closing glides instead of jumping.
 * The file tray slides and narrows (or widens), what is in it fades in,
 * and the header and sheet glide to their new centre, as they do when
 * version history or find opens beside the sheet. Only transforms and
 * opacity change from frame to frame, so the writing isn't laid out again
 * as it moves. With reduced motion, everything just takes its place.
 *
 * `panels` says which panels are open; `on` whether the strips show.
 */
export function usePanelMotion(
  app: RefObject<HTMLElement | null>,
  panels: readonly boolean[],
  on: boolean,
) {
  const shown = panels.join();
  const last = useRef<string | null>(null);
  const before = useRef<Place | null>(null);
  // Whether the strips showed last time: as they come back (leaving focus
  // mode), focusMotion.ts brings everything in, panels included.
  const wasOn = useRef(on);
  // Measured while rendering, before the change reaches the page: the one
  // moment the old places can still be read.
  if (
    on &&
    wasOn.current &&
    last.current !== null &&
    last.current !== shown &&
    !before.current
  )
    before.current = measure(app.current);
  useLayoutEffect(() => {
    const was = before.current;
    const changed = last.current !== null && last.current !== shown;
    before.current = null;
    last.current = shown;
    wasOn.current = on;
    const page = app.current;
    if (!page || !changed) return;
    // Whatever happens next, a panel shown again doesn't keep the faded
    // end of its way out, even when nothing is to move now.
    for (const kind of Object.keys(SIDE) as Side[]) {
      const el = page.querySelector(SIDE[kind]);
      if (el && !el.classList.contains("leaving"))
        ours(el).forEach((a) => a.cancel());
    }
    if (!on || !was) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Measured afresh, without the last change's moves: each new one starts
    // from where the last left things.
    for (const el of page.querySelectorAll(
      ":scope > .main, :scope > .main > .document-scroll",
    ))
      ours(el).forEach((a) => a.cancel());
    moveSide(page, was.side);
    const now = measure(page, false);
    if (!now) return;
    const shift = was.centre - now.centre;
    if (Math.abs(shift) >= 1)
      page
        .querySelectorAll(":scope > .main")
        .forEach((el) =>
          glide(el, [{ translate: `${shift}px 0` }, { translate: "0 0" }]),
        );
    // Version history or find taking room beside the sheet: it moves aside
    // within the writing area (the header follows by itself).
    const aside = was.sheet - now.sheet - shift;
    if (Math.abs(aside) >= 1)
      page
        .querySelectorAll(":scope > .main > .document-scroll")
        .forEach((el) =>
          glide(el, [{ translate: `${aside}px 0` }, { translate: "0 0" }]),
        );
    const strip = page.querySelector(":scope > .files-strip");
    const sidebar = page.querySelector<HTMLElement>(":scope > .sidebar");
    if (strip && was.tray > now.tray) {
      // Closed: the tray slides back to the strip's edge.
      const width = `${was.tray}px`;
      strip.querySelector(".files-strip-tray")?.animate(
        [
          { width, translate: "0 0" },
          { width, translate: `${now.tray - was.tray}px 0` },
        ],
        MOTION,
      );
      strip
        .querySelectorAll(".panel-strip-group, .panel-strip-foot")
        .forEach(fadeIn);
    } else if (sidebar && was.tray < now.tray) {
      // Opened: the tray slides out from the strip, its contents fading in.
      sidebar.animate(
        [{ translate: `${was.tray - now.tray}px 0` }, { translate: "0 0" }],
        MOTION,
      );
      Array.from(sidebar.children).forEach(fadeIn);
    }
  }, [shown, on]);
}
