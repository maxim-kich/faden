// While codes and keys are on screen, the writer's custom CSS is off: a style
// that came from elsewhere could read what stands in a field, or cover a word
// that matters.
import { useLayoutEffect } from "react";
import { CUSTOM_CSS_ID } from "../../applyAppearance";

let open = 0;
/** By `media`, which stays when the look is applied again. */
function apply() {
  let style = document.getElementById(CUSTOM_CSS_ID) as HTMLStyleElement | null;
  if (!style && open) {
    style = document.createElement("style");
    style.id = CUSTOM_CSS_ID;
    document.head.append(style);
  }
  if (open) style?.setAttribute("media", "not all");
  else style?.removeAttribute("media");
}

export function useWithoutCustomCss() {
  useLayoutEffect(() => {
    open++;
    apply();
    return () => {
      open--;
      apply();
    };
  }, []);
}
