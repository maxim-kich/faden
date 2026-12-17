import { useLayoutEffect, useRef, type RefObject } from "react";

/** Slower than a panel's glide: the whole screen changes. */
const MOTION = { duration: 460, easing: "cubic-bezier(0.4, 0, 0.2, 1)" };

/** Marks the animations made here, so a change can take over from them. */
const ID = "focus-motion";

/** What focus mode moves off the screen, and which way each goes. */
const AROUND = [
  [":scope > .sidebar", "left"],
  [":scope > .files-strip", "left"],
  [":scope > .views-card", "right"],
  [":scope > .main > .topbar", "up"],
  [":scope > .main > .formatbar", "down"],
] as const;
type Way = (typeof AROUND)[number][1];

const SHEET = ":scope > .main > .document-scroll > :not([hidden])";

/** How things were just before the change. */
type Before = {
  main: DOMRect;
  sheet: DOMRect | null;
  around: { el: HTMLElement; box: DOMRect; way: Way }[];
};

const ours = (el: Element) => el.getAnimations().filter((a) => a.id === ID);

function measure(app: HTMLElement): Before | null {
  const main = app.querySelector<HTMLElement>(":scope > .main");
  if (!main) return null;
  return {
    main: main.getBoundingClientRect(),
    sheet: app.querySelector(SHEET)?.getBoundingClientRect() ?? null,
    around: AROUND.flatMap(([selector, way]) => {
      const el = app.querySelector<HTMLElement>(selector);
      return el ? [{ el, box: el.getBoundingClientRect(), way }] : [];
    }),
  };
}

/** From where it is to just past the window's edge, the way it goes. */
function away(box: DOMRect, way: Way) {
  const gap = 24;
  if (way === "left") return `${-box.right - gap}px 0`;
  if (way === "right") return `${innerWidth - box.left + gap}px 0`;
  if (way === "up") return `0 ${-box.bottom - gap}px`;
  return `0 ${innerHeight - box.top + gap}px`;
}

const move = (el: Element, keyframes: Keyframe[], fill?: FillMode) =>
  Object.assign(el.animate(keyframes, { ...MOTION, fill }), { id: ID });

/** The part of `box` inside `area`, relative to it, as a background's
    position and size. */
function within(box: DOMRect, area: DOMRect) {
  const left = Math.max(box.left, area.left);
  const top = Math.max(box.top, area.top);
  const right = Math.min(box.right, area.right);
  const bottom = Math.min(box.bottom, area.bottom);
  return {
    backgroundPosition: `${left - area.left}px ${top - area.top}px`,
    backgroundSize: `${Math.max(0, right - left)}px ${Math.max(0, bottom - top)}px`,
  };
}

/**
 * Focus mode comes as one move: the file tray slides off to the left, the
 * views card to the right, the header up and the formatting bar down,
 * while the sheet glides to the middle and its paper spreads to fill the
 * window. Leaving it, everything comes back the same way. What has left
 * the page is shown by a still copy for as long as it moves (inert, and
 * hidden from assistive technology), so the app itself is done at once.
 * With reduced motion, everything just takes its place.
 */
export function useFocusMotion(
  app: RefObject<HTMLElement | null>,
  focus: boolean,
  on: boolean,
) {
  const last = useRef<boolean | null>(null);
  const before = useRef<Before | null>(null);
  const copies = useRef<HTMLElement[]>([]);
  // Measured while rendering, before the change reaches the page: the one
  // moment the old places can still be read.
  if (on && last.current !== null && last.current !== focus && !before.current)
    before.current = app.current && measure(app.current);
  useLayoutEffect(() => {
    const was = before.current;
    const changed = last.current !== null && last.current !== focus;
    before.current = null;
    last.current = focus;
    const page = app.current;
    if (!page || !changed) return;
    // A quick second change takes over: the last one's copies go.
    copies.current.forEach((copy) => copy.remove());
    copies.current = [];
    const main = page.querySelector<HTMLElement>(":scope > .main");
    const sheet = page.querySelector<HTMLElement>(SHEET);
    for (const el of [main, sheet, page.querySelector(".exit-focus")])
      if (el) ours(el).forEach((a) => a.cancel());
    if (!on || !was || !main) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    // What left: a copy slides on out from where it was.
    for (const { el, box, way } of was.around) {
      if (el.isConnected) continue;
      const copy = el.cloneNode(true) as HTMLElement;
      copy.querySelectorAll("[id]").forEach((x) => x.removeAttribute("id"));
      copy.inert = true;
      copy.setAttribute("aria-hidden", "true");
      copy.classList.add("focus-copy");
      Object.assign(copy.style, {
        position: "fixed",
        left: "0px",
        top: "0px",
        width: `${box.width}px`,
        height: `${box.height}px`,
        margin: "0",
      });
      (way === "up" || way === "down" ? main : page).append(copy);
      // Placed where it was, whatever box it is placed in.
      const origin = copy.getBoundingClientRect();
      copy.style.left = `${box.left - origin.left}px`;
      copy.style.top = `${box.top - origin.top}px`;
      copies.current.push(copy);
      const motion = move(copy, [
        { translate: "0 0" },
        { translate: away(box, way) },
      ]);
      const done = () => {
        copy.remove();
        copies.current = copies.current.filter((c) => c !== copy);
      };
      motion.onfinish = done;
      motion.oncancel = done;
    }
    // What came back slides in from past the edge; what stayed (the
    // formatting bar, away from phones) glides to its new place.
    for (const [selector, way] of AROUND) {
      // Not the copies just made, which share the class.
      const el = page.querySelector<HTMLElement>(
        `${selector}:not(.focus-copy)`,
      );
      if (!el) continue;
      ours(el).forEach((a) => a.cancel());
      const box = el.getBoundingClientRect();
      const then = was.around.find((x) => x.el === el)?.box;
      const dx = then ? then.left - box.left : 0;
      const dy = then ? then.top - box.top : 0;
      if (!then)
        move(el, [{ translate: away(box, way) }, { translate: "0 0" }]);
      else if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1)
        move(el, [{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }]);
    }

    // The sheet glides from where it was to where it is now.
    const now = sheet?.getBoundingClientRect();
    if (sheet && now && was.sheet) {
      const dx = was.sheet.left - now.left;
      const dy = was.sheet.top - now.top;
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1)
        move(sheet, [{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }]);
    }

    // The paper: drawn as the writing area's background, it spreads from
    // the sheet to the whole area, or draws back to the sheet.
    const area = main.getBoundingClientRect();
    const from = focus ? was.sheet : was.main;
    const to = focus ? area : now;
    if (!sheet || !from || !to) return;
    const paper = getComputedStyle(sheet).backgroundColor;
    const base = {
      backgroundColor: "transparent",
      backgroundImage: `linear-gradient(${paper}, ${paper})`,
      backgroundRepeat: "no-repeat",
    };
    move(main, [
      { ...base, ...within(from, area) },
      { ...base, ...within(to, area) },
    ]);
    const exit = page.querySelector(".exit-focus");
    if (exit)
      move(exit, [{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }]);
  }, [focus, on]);
}
