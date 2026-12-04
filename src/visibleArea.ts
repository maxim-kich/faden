/**
 * Keeps track of the part of the screen you can see, as `--visible-top` and
 * `--visible-height` on an element. With the on-screen keyboard up, phone
 * browsers shrink only the visual viewport and leave the page's layout as it
 * was, so anything that reaches the bottom would be under the keyboard.
 * Zoomed in, the variables go and the element keeps its full size, unless
 * `zoomed` is set: then, with the keyboard up, the element still covers just
 * what you can see. Returns a function that stops it.
 */
export function followVisibleArea(
  el: HTMLElement,
  { zoomed = false } = {},
): () => void {
  const vv = window.visualViewport;
  if (!vv) return () => {};
  const fit = () => {
    const zoom = vv.scale > 1.01 ? vv.scale : 1;
    // Zooming in shrinks innerHeight in some browsers.
    const full =
      zoom > 1 ? document.documentElement.clientHeight : window.innerHeight;
    // The height above the keyboard, as it is without zoom: only to tell
    // whether there is a keyboard.
    const room = Math.min(vv.height * zoom, full);
    if (!full || (zoom > 1 && (!zoomed || full - room < 8))) {
      el.style.removeProperty("--visible-top");
      el.style.removeProperty("--visible-height");
      el.removeAttribute("data-keyboard");
      return;
    }
    // Clamped: some iOS versions leave offsetTop above 0 after the
    // keyboard has gone.
    const height = Math.min(vv.height, full);
    const top = Math.min(Math.max(vv.offsetTop, 0), full - height);
    el.style.setProperty("--visible-top", `${top}px`);
    el.style.setProperty("--visible-height", `${height}px`);
    el.toggleAttribute("data-keyboard", full - room > 100);
  };
  fit();
  vv.addEventListener("resize", fit);
  vv.addEventListener("scroll", fit);
  return () => {
    vv.removeEventListener("resize", fit);
    vv.removeEventListener("scroll", fit);
  };
}
