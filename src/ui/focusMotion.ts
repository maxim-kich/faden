import { useLayoutEffect, useRef, type RefObject } from "react";

/** Going in, things leave and the sheet glides: eased in and out. Coming
    back, what returns arrives quickly and settles, so the change shows at
    once. */
const MOTION = {
  in: { duration: 460, easing: "cubic-bezier(0.4, 0, 0.2, 1)" },
  out: { duration: 420, easing: "cubic-bezier(0.2, 0, 0, 1)" },
};
type Motion = (typeof MOTION)[keyof typeof MOTION];

/** Marks the animations made here, so a change can take over from them. */
const ID = "focus-motion";

/** What focus mode moves off the screen, and which way each goes. The
    right-hand panels go with the views card. */
const AROUND = [
  [":scope > .sidebar", "left"],
  [":scope > .files-strip", "left"],
  [":scope > .views-card", "right"],
  [":scope > .main > .topbar", "up"],
  [":scope > .main > .formatbar", "down"],
  [":scope > .main > .history-panel", "right"],
  [":scope > .main > .document-find", "right"],
  [":scope > .main > .comments-panel", "right"],
  [":scope > .main > .proofread-panel", "right"],
] as const;
type Way = (typeof AROUND)[number][1];

const PANELS =
  ".history-panel, .document-find, .comments-panel, .proofread-panel";
const isPanel = (el: Element) => el.matches(PANELS);

const SHEET = ":scope > .main > .document-scroll > :not([hidden])";

/** How things were just before the change. */
type Before = {
  sheet: DOMRect | null;
  /** The writing's scroller, which cuts the sheet off where it scrolls. */
  view: DOMRect | null;
  /** Where the sheet's writing starts, from the sheet's top edge. */
  inside: number;
  shadow: string;
  around: { el: HTMLElement; box: DOMRect; way: Way; parent: Element | null }[];
};

const ours = (el: Element) => el.getAnimations().filter((a) => a.id === ID);

/** How far into the sheet its writing starts: focus mode leaves more room
    above it. */
const inside = (sheet: Element | null) =>
  sheet?.firstElementChild
    ? sheet.firstElementChild.getBoundingClientRect().top -
      sheet.getBoundingClientRect().top
    : 0;

/** When the writing's scroller keeps its place again. */
let anchoring: ReturnType<typeof setTimeout> | undefined;

function measure(app: HTMLElement): Before {
  const sheet = app.querySelector(SHEET);
  // The header coming or going mustn't scroll the writing to keep its
  // place (Firefox does): the move shows where it goes. Back after it.
  // Without the move, the writing keeps its place as usual.
  const scroller = sheet?.parentElement;
  if (scroller && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    scroller.style.overflowAnchor = "none";
    clearTimeout(anchoring);
    anchoring = setTimeout(() => (scroller.style.overflowAnchor = ""), 700);
  }
  return {
    sheet: sheet?.getBoundingClientRect() ?? null,
    view: sheet?.parentElement?.getBoundingClientRect() ?? null,
    inside: inside(sheet),
    shadow: sheet ? getComputedStyle(sheet).boxShadow : "none",
    around: AROUND.flatMap(([selector, way]) => {
      const el = app.querySelector<HTMLElement>(selector);
      return el
        ? [
            {
              el,
              box: el.getBoundingClientRect(),
              way,
              parent: el.parentElement,
            },
          ]
        : [];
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

/** The window-sized paper, cut down to the part of `box` that shows, with
    the sheet's round corners where they show. */
function onto(box: DOMRect, radius: number, view: DOMRect | null = null) {
  // What shows of it: the part within the writing's scroller and the window.
  const topEdge = Math.max(0, view?.top ?? 0);
  const bottomEdge = Math.min(innerHeight, view?.bottom ?? innerHeight);
  const top = Math.max(topEdge, box.top);
  const left = Math.max(0, box.left);
  const right = Math.max(0, innerWidth - box.right);
  const bottom = Math.max(0, innerHeight - Math.min(bottomEdge, box.bottom));
  const above = box.top < topEdge ? 0 : radius;
  const below = box.bottom > bottomEdge ? 0 : radius;
  return `inset(${top}px ${right}px ${bottom}px ${left}px round ${above}px ${above}px ${below}px ${below}px)`;
}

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
    const sheet = page.querySelector(SHEET);
    for (const el of [
      main,
      sheet,
      sheet?.parentElement,
      ...(sheet?.children ?? []),
      page.querySelector(".exit-focus"),
      main?.querySelector(":scope > .section-nav"),
    ])
      if (el) ours(el).forEach((a) => a.cancel());
    if (!on || !was || !main) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Played once what the change sets off has settled, still before the
    // page is drawn: side panels close as focus mode starts (App.tsx), and
    // the sheet's new place is the one without them.
    queueMicrotask(() => {
      if (last.current === focus && page.isConnected) play(page, main, was);
    });
  }, [focus, on]);

  function play(page: HTMLElement, main: HTMLElement, was: Before) {
    const sheet = page.querySelector<HTMLElement>(SHEET);
    const motion: Motion = focus ? MOTION.in : MOTION.out;
    // A box taking the focus while it is still past the edge (find, as it
    // comes in) would scroll the whole app to it: it stays put.
    const still = () => page.scrollTo(0, 0);
    page.addEventListener("scroll", still);
    setTimeout(
      () => page.removeEventListener("scroll", still),
      motion.duration + 100,
    );
    const move = (el: Element, keyframes: Keyframe[], fill?: FillMode) =>
      Object.assign(el.animate(keyframes, { ...motion, fill }), { id: ID });
    const keep = (copy: HTMLElement, made: Animation) => {
      copies.current.push(copy);
      const done = () => {
        copy.remove();
        copies.current = copies.current.filter((c) => c !== copy);
      };
      made.onfinish = done;
      made.oncancel = done;
    };

    // What left, or is on its way out: a copy slides on out from where it
    // was, and the real one, while it stays, stays unseen.
    for (const { el, box, way, parent } of was.around) {
      const leaving = el.isConnected && el.classList.contains("leaving");
      if (el.isConnected && !leaving) continue;
      const copy = el.cloneNode(true) as HTMLElement;
      copy.querySelectorAll("[id]").forEach((x) => x.removeAttribute("id"));
      copy.removeAttribute("id");
      copy.inert = true;
      copy.setAttribute("aria-hidden", "true");
      copy.classList.add("focus-copy");
      Object.assign(copy.style, {
        position: "fixed",
        left: "0px",
        top: "0px",
        right: "auto",
        bottom: "auto",
        width: `${box.width}px`,
        height: `${box.height}px`,
        margin: "0",
        animation: "none",
        transition: "none",
      });
      (parent?.isConnected ? parent : page).append(copy);
      // Placed where it was, whatever box it is placed in.
      const origin = copy.getBoundingClientRect();
      copy.style.left = `${box.left - origin.left}px`;
      copy.style.top = `${box.top - origin.top}px`;
      if (leaving) move(el, [{ opacity: 0 }, { opacity: 0 }], "forwards");
      keep(
        copy,
        move(
          copy,
          [{ translate: "0 0" }, { translate: away(box, way) }],
          "forwards",
        ),
      );
    }
    // What came back slides in from past the edge; what stayed (the
    // formatting bar, away from phones) glides to its new place.
    for (const [selector, way] of AROUND) {
      // Not the copies just made, which share the class.
      const el = page.querySelector<HTMLElement>(
        `${selector}:not(.focus-copy)`,
      );
      if (!el || el.classList.contains("leaving")) continue;
      ours(el).forEach((a) => a.cancel());
      const box = el.getBoundingClientRect();
      // A panel opened from focus mode, which it ends, comes in with the
      // views card.
      const then = isPanel(el)
        ? undefined
        : was.around.find((x) => x.el === el)?.box;
      const dx = then ? then.left - box.left : 0;
      const dy = then ? then.top - box.top : 0;
      if (!then)
        move(el, [{ translate: away(box, way) }, { translate: "0 0" }]);
      else if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1)
        move(el, [{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }]);
    }

    // The sheet glides from where it was to where it is now, and the
    // writing on it from where it started on it (focus mode leaves more room
    // above).
    const now = sheet?.getBoundingClientRect() ?? null;
    const scroller = sheet?.parentElement;
    const view = scroller?.getBoundingClientRect() ?? null;
    if (sheet && now && was.sheet && scroller && view && was.view) {
      // The writing's scroller starts where the header ends. Its top edge
      // moves with the header, so text is never cut off (or shown) under
      // the header before it has come (or gone): going in, it is opened up
      // as the header leaves; coming back, the scroller still reaches the
      // window's top through the move, and is closed off as the header
      // comes, then put in its place.
      const rise = was.view.top - view.top;
      if (rise < 0) scroller.style.marginTop = `${rise}px`;
      const placed = rise < 0 ? sheet.getBoundingClientRect() : now;
      const clip = (top: number) => `inset(${Math.max(0, top)}px 0 0 0)`;
      if (Math.abs(rise) >= 1) {
        const edge = move(scroller, [
          { clipPath: clip(rise) },
          { clipPath: clip(-rise) },
        ]);
        if (rise < 0)
          edge.onfinish = edge.oncancel = () => (scroller.style.marginTop = "");
      }
      const dx = was.sheet.left - placed.left;
      const dy = was.sheet.top - placed.top;
      const end = now.top - placed.top;
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1 || Math.abs(end) >= 1)
        move(sheet, [
          { translate: `${dx}px ${dy}px` },
          { translate: `0 ${end}px` },
        ]);
      const down = was.inside - inside(sheet);
      if (Math.abs(down) >= 1)
        // Not what lies over the writing by a place of its own (the
        // proofreading notes), which is placed anew.
        for (const part of sheet.children)
          if (getComputedStyle(part).position !== "absolute")
            move(part, [{ translate: `0 ${down}px` }, { translate: "0 0" }]);
    }

    // The sheet itself grows to fill the window, or shrinks back: its
    // paper is drawn for the while by a window-sized layer under everything
    // (so the file tray and the views card slide over it), cut to the
    // sheet's growing or shrinking edges and round corners. The sheet's own
    // paper steps aside meanwhile, and its shadow fades out as it starts to
    // grow, or in once it is back in place.
    if (!sheet || !was.sheet || !now) return;
    const look = getComputedStyle(sheet);
    const radius = parseFloat(look.borderTopLeftRadius) || 0;
    const shadow = look.boxShadow;
    const paper = document.createElement("div");
    paper.className = "focus-paper";
    paper.setAttribute("aria-hidden", "true");
    Object.assign(paper.style, {
      position: "fixed",
      inset: "0",
      zIndex: "0",
      pointerEvents: "none",
      background: look.backgroundColor,
    });
    page.prepend(paper);
    const whole = new DOMRect(0, 0, innerWidth, innerHeight);
    const [from, to] = focus ? [was.sheet, whole] : [whole, now];
    keep(
      paper,
      move(
        paper,
        [
          {
            clipPath: focus ? onto(from, radius, was.view) : onto(from, 0),
          },
          {
            clipPath: focus ? onto(to, 0) : onto(to, radius, view),
          },
        ],
        "forwards",
      ),
    );
    const bare = { backgroundColor: "transparent" };
    move(
      sheet,
      focus
        ? [
            { ...bare, boxShadow: was.shadow },
            { ...bare, boxShadow: "none", offset: 0.3 },
            { ...bare, boxShadow: "none" },
          ]
        : [
            { ...bare, boxShadow: "none" },
            { ...bare, boxShadow: "none", offset: 0.7 },
            { ...bare, boxShadow: shadow },
          ],
    );
    // The writing area's own paper waits for the spread one to arrive.
    if (focus)
      move(main, [
        { backgroundColor: "transparent" },
        { backgroundColor: "transparent" },
      ]);
    // The section marks beside the writing come back as it settles.
    const marks = main.querySelector(":scope > .section-nav");
    if (marks && !focus)
      move(marks, [
        { opacity: 0 },
        { opacity: 0, offset: 0.5 },
        { opacity: 1 },
      ]);
    const exit = page.querySelector(".exit-focus");
    if (exit)
      move(exit, [{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }]);
  }
}
