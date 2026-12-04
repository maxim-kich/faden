/**
 * A button marked `data-confirm` does something that shouldn't happen by
 * accident, and may appear just where the button that asked for it was. The
 * second click or tap of a double one there doesn't press it, or move focus
 * to it.
 */
export function guardConfirmButtons() {
  let touch = false;
  let last = { at: -Infinity, x: 0, y: 0 };
  let fileChosen = -Infinity;
  const guard = (event: MouseEvent) => {
    // Some browsers report a double tap as two single clicks. The first can
    // also have been in the system's file picker, which the page never sees:
    // then it counts from when a file was chosen, wherever the tap lands.
    // (A click from the keyboard or from code has a detail of 0. It is never
    // one of these, and doesn't replace the last tap.)
    const again =
      event.detail > 1 ||
      (touch &&
        event.detail === 1 &&
        (event.timeStamp - fileChosen < 500 ||
          (event.timeStamp - last.at < 500 &&
            Math.hypot(event.clientX - last.x, event.clientY - last.y) < 30)));
    if (event.type === "click" && event.detail)
      last = { at: event.timeStamp, x: event.clientX, y: event.clientY };
    if (
      again &&
      event.target instanceof Element &&
      event.target.closest("[data-confirm]")
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  document.addEventListener(
    "pointerdown",
    (event) => (touch = event.pointerType === "touch"),
    true,
  );
  document.addEventListener(
    "change",
    (event) => {
      if (
        event.target instanceof HTMLInputElement &&
        event.target.type === "file"
      )
        fileChosen = event.timeStamp;
    },
    true,
  );
  document.addEventListener("mousedown", guard, true);
  document.addEventListener("click", guard, true);
}
