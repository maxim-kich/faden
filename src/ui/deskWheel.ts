import { useEffect, type RefObject } from "react";

/** A line and a page of wheel movement, for wheels that count in those. */
const LINE = 16;

/**
 * The new look: the writing's scroll area ends just right of the sheet, so
 * its scrollbar runs beside it. The bare desk right of it isn't part of the
 * scroll area, so a wheel or trackpad there is handed on to the writing,
 * which scrolls as if the pointer were over it.
 */
export function useDeskWheel(
  app: RefObject<HTMLElement | null>,
  scroller: RefObject<HTMLElement | null>,
  on: boolean,
) {
  useEffect(() => {
    const main = app.current?.querySelector<HTMLElement>(":scope > .main");
    if (!on || !main) return;
    const wheel = (e: WheelEvent) => {
      // Only the desk itself: panels, the header and the writing scroll
      // (or not) by themselves.
      const area = scroller.current;
      if (e.target !== main || !area || e.ctrlKey) return;
      const scale =
        e.deltaMode === 1 ? LINE : e.deltaMode === 2 ? area.clientHeight : 1;
      area.scrollBy({ top: e.deltaY * scale, behavior: "instant" });
    };
    main.addEventListener("wheel", wheel, { passive: true });
    return () => main.removeEventListener("wheel", wheel);
  }, [app, scroller, on]);
}
