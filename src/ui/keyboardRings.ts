/**
 * The new look draws keyboard rings only while the writer moves the focus
 * with keys: Tab and Shift+Tab, the arrows, Home, End and the page keys.
 * Any other key, or a pointer press, ends that, so the focus that a menu or
 * popover moves when it opens or closes (after a click, Esc or Enter)
 * lands without a ring. controls.css reads the mark.
 */
export function markKeyboardMoves(
  root: HTMLElement = document.documentElement,
) {
  const mark = (on: boolean) => root.toggleAttribute("data-keys", on);
  window.addEventListener(
    "keydown",
    (event) => mark(/^(Tab|Arrow|Home|End|Page)/.test(event.key)),
    true,
  );
  window.addEventListener("pointerdown", () => mark(false), true);
}
