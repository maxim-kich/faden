import { useLayoutEffect, useRef, type RefObject } from "react";

/** About --motion-base and --motion-slow, with --motion-ease: out, gently. */
const MOTION = { duration: 200, easing: "cubic-bezier(0.2, 0, 0, 1)" };

/** Where things were: the writing area's centre, the file tray's width,
    and whether the version history card showed. */
type Place = { centre: number; tray: number; card: boolean };

function measure(app: HTMLElement | null): Place | null {
  const main = app?.querySelector<HTMLElement>(":scope > .main");
  if (!app || !main) return null;
  const box = main.getBoundingClientRect();
  const tray = app.querySelector<HTMLElement>(
    ":scope > .sidebar, :scope > .files-strip",
  );
  return {
    centre: box.left + box.width / 2,
    tray: tray?.offsetWidth ?? 0,
    card: !!app.querySelector(":scope > .history-strip"),
  };
}

const fadeIn = (el: Element) =>
  el.animate([{ opacity: 0 }, { opacity: 1 }], MOTION);

/**
 * The new look: a side panel opening or closing glides instead of jumping.
 * The file tray slides and narrows (or widens), what is in it fades in,
 * and the header and sheet glide to their new centre. Only transforms and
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
  // Measured while rendering, before the change reaches the page: the one
  // moment the old places can still be read.
  if (on && last.current !== null && last.current !== shown && !before.current)
    before.current = measure(app.current);
  useLayoutEffect(() => {
    const was = before.current;
    const changed = last.current !== null && last.current !== shown;
    before.current = null;
    last.current = shown;
    if (!on || !was || !changed) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const page = app.current;
    const now = measure(page);
    if (!page || !now) return;
    const shift = was.centre - now.centre;
    if (Math.abs(shift) >= 1)
      page
        .querySelector(":scope > .main")
        ?.animate(
          [{ translate: `${shift}px 0` }, { translate: "0 0" }],
          MOTION,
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
    const card = page.querySelector(":scope > .history-strip");
    if (card && !was.card) fadeIn(card);
  }, [shown, on]);
}
