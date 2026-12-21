import { memo, useEffect, useState, type RefObject } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { SCROLL_FILE } from "./core/scrollFiles";

type Section = { level: number; text: string };

/** Each heading with text, in order, and where it is: in a Scroll only
 *  those of `file`. */
function headings(doc: PMNode, file?: string) {
  const found: (Section & { pos: number })[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === SCROLL_FILE) return node.attrs.docId === file;
    if (node.type.name === "heading") {
      const text = node.textContent.trim();
      if (text) found.push({ level: Number(node.attrs.level) || 1, text, pos });
      return false;
    }
    // Headings live at the top level or inside quotes and lists.
    return node.isBlock;
  });
  return found;
}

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
 * In a Scroll, `file` is the id of the file the caret is in: only its
 * headings have marks. Kept as it is (`memo`) when the app around it draws
 * again: every mark is a tooltip, and a long text has hundreds.
 */
export default memo(function SectionNav({
  editor,
  scroller,
  file,
}: {
  editor: Editor;
  scroller: RefObject<HTMLElement | null>;
  file?: string;
}) {
  // Without their positions, which every key press above them moves: the rail
  // is drawn again only when a heading changes. Whoever needs a position
  // looks it up.
  const sections =
    useEditorState({
      editor,
      selector: ({ editor: e }): Section[] =>
        !e || e.isDestroyed
          ? []
          : headings(e.state.doc, file).map(({ level, text }) => ({
              level,
              text,
            })),
    }) ?? [];
  const [active, setActive] = useState(0);

  useEffect(() => {
    const element = scroller.current;
    if (!element || editor.isDestroyed) return;
    const update = () => {
      if (editor.isDestroyed) return;
      const top = element.getBoundingClientRect().top + 96;
      let current = 0;
      headings(editor.state.doc, file).forEach(({ pos }, index) => {
        const dom = editor.view.nodeDOM(pos);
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
    // A new line moves the headings below it without a scroll.
    const resized = new ResizeObserver(update);
    resized.observe(editor.view.dom);
    return () => {
      element.removeEventListener("scroll", update);
      resized.disconnect();
    };
  }, [editor, scroller, sections, file]);

  if (sections.length < 2) return null;
  const top = Math.min(...sections.map((s) => s.level));
  return (
    <nav className="section-nav" aria-label="Sections">
      {sections.map((section, index) => (
        <Tooltip key={index} delayDuration={0}>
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
                const pos = headings(view.state.doc, file)[index]?.pos;
                const node = pos !== undefined && view.state.doc.nodeAt(pos);
                if (!node) return;
                // The caret lands at the end of the heading, ready to write.
                view.dispatch(
                  view.state.tr.setSelection(
                    TextSelection.create(
                      view.state.doc,
                      pos + node.nodeSize - 1,
                    ),
                  ),
                );
                view.focus();
                const dom = view.nodeDOM(pos);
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
});
