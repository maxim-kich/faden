import { useEffect, useMemo, useState, type RefObject } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

type Section = { level: number; text: string; pos: number };

const SCROLL_MS = 450;
const MARGIN = 32;
let running = 0;

/** A short eased scroll; native smooth scrolling is too slow for jumping. */
export function scrollToSection(scroller: HTMLElement, heading: HTMLElement) {
  const start = scroller.scrollTop;
  const target = Math.max(
    0,
    Math.min(
      start +
        heading.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top -
        MARGIN,
      scroller.scrollHeight - scroller.clientHeight,
    ),
  );
  cancelAnimationFrame(running);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    scroller.scrollTop = target;
    return;
  }
  const began = performance.now();
  const step = (now: number) => {
    const t = Math.min(1, (now - began) / SCROLL_MS);
    scroller.scrollTop = start + (target - start) * (1 - (1 - t) ** 3);
    if (t < 1) running = requestAnimationFrame(step);
  };
  running = requestAnimationFrame(step);
}

/**
 * A quiet rail of marks, one per heading. A mark grows on hover and names its
 * section; clicking moves the caret there. The current section stays darker.
 * In a Scroll, `range` is the file the caret is in: only its headings have
 * marks.
 */
export default function SectionNav({
  editor,
  scroller,
  range,
}: {
  editor: Editor;
  scroller: RefObject<HTMLElement | null>;
  range?: { from: number; to: number };
}) {
  const all =
    useEditorState({
      editor,
      selector: ({ editor: e }) => {
        if (!e || e.isDestroyed) return [];
        const found: Section[] = [];
        e.state.doc.descendants((node, pos) => {
          if (node.type.name === "heading") {
            found.push({
              level: Number(node.attrs.level) || 1,
              text: node.textContent.trim(),
              pos,
            });
            return false;
          }
          // Headings live at the top level or inside quotes and lists.
          return node.isBlock;
        });
        return found.filter((s) => s.text);
      },
    }) ?? [];
  const from = range?.from,
    to = range?.to;
  const sections = useMemo(
    () =>
      from === undefined || to === undefined
        ? all
        : all.filter((s) => s.pos >= from && s.pos < to),
    [all, from, to],
  );
  const [active, setActive] = useState(0);

  useEffect(() => {
    const element = scroller.current;
    if (!element || editor.isDestroyed) return;
    const update = () => {
      const top = element.getBoundingClientRect().top + 96;
      let current = 0;
      sections.forEach((section, index) => {
        const dom = editor.view.nodeDOM(section.pos);
        if (
          dom instanceof HTMLElement &&
          dom.getBoundingClientRect().top <= top
        )
          current = index;
      });
      setActive(current);
    };
    update();
    element.addEventListener("scroll", update, { passive: true });
    return () => element.removeEventListener("scroll", update);
  }, [editor, scroller, sections]);

  if (sections.length < 2) return null;
  const top = Math.min(...sections.map((s) => s.level));
  return (
    <nav className="section-nav" aria-label="Sections">
      {sections.map((section, index) => (
        <Tooltip key={`${section.pos}-${index}`} delayDuration={0}>
          <TooltipTrigger asChild>
            <button
              type="button"
              className="section-mark"
              data-depth={Math.min(section.level - top, 2)}
              aria-label={section.text}
              aria-current={index === active ? "location" : undefined}
              // Keep the caret in the text until the click lands.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                const { view } = editor;
                const node = view.state.doc.nodeAt(section.pos);
                if (!node) return;
                // The caret lands at the end of the heading, ready to write.
                view.dispatch(
                  view.state.tr.setSelection(
                    TextSelection.create(
                      view.state.doc,
                      section.pos + node.nodeSize - 1,
                    ),
                  ),
                );
                view.focus();
                const dom = view.nodeDOM(section.pos);
                if (dom instanceof HTMLElement && scroller.current)
                  scrollToSection(scroller.current, dom);
              }}
            >
              <span />
            </button>
          </TooltipTrigger>
          {/* A plain box a few pixels from the mark, which is narrower
              than its button. */}
          <TooltipContent side="right" sideOffset={-4} arrow={false}>
            {section.text}
          </TooltipContent>
        </Tooltip>
      ))}
    </nav>
  );
}
