/**
 * The new look draws keyboard rings only while the writer moves the focus
 * with keys: Tab and Shift+Tab, the arrows, Home, End and the page keys
 * mark it, and a pointer press ends it. Other keys (Shift, Enter, Space,
 * Esc) leave it as it is, so a writer on the keyboard keeps the ring when
 * they open or close something, and one who clicked gets none when Esc
 * closes what the click opened. controls.css reads the mark.
 */
export function markKeyboardMoves(
  root: HTMLElement = document.documentElement,
) {
  window.addEventListener(
    "keydown",
    (event) => {
      if (/^(Tab|Arrow|Home|End|Page)/.test(event.key))
        root.setAttribute("data-keys", "");
    },
    true,
  );
  window.addEventListener(
    "pointerdown",
    () => root.removeAttribute("data-keys"),
    true,
  );
}
