import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

type Moves = typeof import("./focusMoves");
/** The moves, once loaded: until then, focus mode just takes its place. */
let moves: Moves | null = null;

/**
 * Focus mode comes as one move: the file tray slides off to the left, the
 * views card and any panel beside the sheet to the right, the header up
 * and the formatting bar down, while the sheet glides to the middle and
 * the sheet grows to fill the window. Leaving it, everything comes back
 * the same way. What has left the page is shown by a still copy for as
 * long as it moves (inert, and hidden from assistive technology), so the
 * app itself is done at once. Only positions, the growing paper's edges,
 * and the shadow change from frame to frame, so the writing isn't laid out
 * again as it moves. With reduced motion, everything just takes its place.
 */
export function useFocusMotion(
  app: RefObject<HTMLElement | null>,
  focus: boolean,
  on: boolean,
) {
  const last = useRef<boolean | null>(null);
  const before = useRef<import("./focusMoves").Before | null>(null);
  const copies = useRef<HTMLElement[]>([]);
  useEffect(() => {
    if (on && !moves) void import("./focusMoves").then((m) => (moves = m));
  }, [on]);
  // Measured while rendering, before the change reaches the page: the one
  // moment the old places can still be read.
  if (
    moves &&
    on &&
    last.current !== null &&
    last.current !== focus &&
    !before.current
  )
    before.current = app.current && moves.measure(app.current);
  useLayoutEffect(() => {
    const was = before.current;
    const changed = last.current !== null && last.current !== focus;
    before.current = null;
    last.current = focus;
    const page = app.current;
    if (!page || !changed || !moves) return;
    // A quick second change takes over.
    const main = moves.settle(page, copies);
    if (!on || !was || !main) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Played once what the change sets off has settled, still before the
    // page is drawn: side panels close as focus mode starts (App.tsx), and
    // the sheet's new place is the one without them.
    const { play } = moves;
    queueMicrotask(() => {
      if (last.current === focus && page.isConnected)
        play(page, main, was, focus, copies);
    });
  }, [focus, on]);
}
