// A window over the on-screen keyboard scrolls as a whole (waitlist.css). This
// brings the field that has the focus into view there, with its label, and the
// buttons too if there is room for both.
import { useEffect, useState } from "react";

const GAP = 10;

function keepFieldInView(panel: HTMLElement) {
  /** Scrolls no further than it takes; the top counts more than the bottom. */
  const show = (top: number, bottom: number) => {
    const from = panel.getBoundingClientRect().top + panel.clientTop;
    const above = top - GAP - from;
    const below = bottom - from - panel.clientHeight;
    if (above < 0) panel.scrollTop += above;
    else if (below > 0) panel.scrollTop += Math.min(above, below);
  };
  const showField = () => {
    const field = document.activeElement;
    if (!panel.hasAttribute("data-keyboard")) return;
    if (!(field instanceof HTMLInputElement) || !panel.contains(field)) return;
    // Its label is beside it.
    const own = (field.parentElement ?? field).getBoundingClientRect();
    const end = panel
      .querySelector(".panel-footer")
      ?.getBoundingClientRect().bottom;
    const isNear = end && end - own.top + GAP <= panel.clientHeight;
    show(own.top, isNear ? end : own.bottom + GAP);
  };
  const said = new MutationObserver((changes) => {
    if (!panel.hasAttribute("data-keyboard")) return;
    for (const { addedNodes } of changes)
      for (const node of addedNodes)
        if (
          node instanceof HTMLElement &&
          node.getAttribute("role") === "alert"
        ) {
          const { top, bottom } = node.getBoundingClientRect();
          show(top, bottom + GAP);
        }
  });
  showField();
  said.observe(panel, { childList: true, subtree: true });
  panel.addEventListener("focusin", showField);
  // Until then the window isn't in its place.
  panel.addEventListener("animationend", showField);
  window.visualViewport?.addEventListener("resize", showField);
  return () => {
    said.disconnect();
    panel.removeEventListener("focusin", showField);
    panel.removeEventListener("animationend", showField);
    window.visualViewport?.removeEventListener("resize", showField);
  };
}

/** Gives the ref for the window. */
export function useFieldInView() {
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  // The window itself has measured the keyboard by then.
  useEffect(() => (panel ? keepFieldInView(panel) : undefined), [panel]);
  return setPanel;
}
