import { useEffect, useState } from "react";

/** How long the formatting bar and Exit focus stay after the mouse last
    moved. */
const REST_MS = 3000;

/** With a mouse, the formatting bar (and in focus mode, Exit focus) fades
    out once the mouse has rested for a few seconds, and comes back as soon
    as it moves. Each stays while the pointer is over it or the focus is in
    it (writingFocus.css). Entering focus mode puts them away at once.
    Touch screens keep them in view. */
export function useResting(focus: boolean) {
  const [resting, setResting] = useState(false);
  useEffect(() => {
    if (!matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    let timer = 0;
    const rest = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => setResting(true), REST_MS);
    };
    const wake = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      // Not the moves a browser makes up as the page scrolls under a
      // mouse that is still.
      if (event.type === "pointermove" && !event.movementX && !event.movementY)
        return;
      setResting(false);
      rest();
    };
    if (focus) setResting(true);
    else rest();
    window.addEventListener("pointermove", wake, { passive: true });
    window.addEventListener("pointerdown", wake, { passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("pointerdown", wake);
      setResting(false);
    };
  }, [focus]);
  return resting;
}
