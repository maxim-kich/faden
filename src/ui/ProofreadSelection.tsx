// The proofread button beside selected text. Loaded with the writer's first
// selection (App.tsx), the proofreading screen on first use (proofreadHub.ts).
import { useEffect, useRef, useState } from "react";
import { roomForBar } from "../phoneBars";
import { cn } from "@/lib/utils";
import {
  OFFLINE,
  prefetchProofreading as prefetch,
  startProofreading as start,
  useOnline,
  useProofreading,
  type ProofreadView,
} from "./proofreadHub";
import { useShortcutLabel, withShortcut } from "../useKeybindings";
import { ProofreadIcon } from "./ProofreadButtons";
import "./proofread.css";

const PHONE = "(max-width: 759px), (pointer: coarse)";

/**
 * The proofread button beside selected text, placed as the comment button
 * is: in the margin level with the selection's first line, below the
 * comment button when that shows too; on phones and touch screens larger,
 * at the text's edge just below the selection. The press keeps the
 * selection. Works in the visual editor and the source view.
 */
export default function ProofreadSelection({
  view,
  docId,
  markdown,
  selection,
  besideComment,
  hidden,
}: {
  view: ProofreadView | null;
  docId: string;
  markdown: string;
  /** The selected text: a change places the button anew. */
  selection: string;
  /** The comment button shows beside selections too. */
  besideComment: boolean;
  hidden: boolean;
}) {
  const screen = useProofreading();
  // A model on this computer needs no internet connection.
  const online = useOnline();
  const probe = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ top: number; phone: boolean } | null>(null);
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!view) {
      setAt(null);
      return;
    }
    let frame = 0;
    const article = probe.current?.closest("article.document");
    const scroller = article?.closest(".document-scroll");
    const place = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        redraw((n) => n + 1);
        const visual = view.kind === "visual" ? view.editor : null;
        if (visual?.isDestroyed || !article) return setAt(null);
        const range = visual
          ? visual.state.selection
          : view.kind === "source"
            ? view.source.getSelection()
            : null;
        const focused =
          (visual
            ? visual.view.hasFocus()
            : view.kind === "source" && view.source.hasFocus()) ||
          document.activeElement === button.current;
        if (!range || range.from === range.to || !focused) return setAt(null);
        const origin = article.getBoundingClientRect().top;
        const lines = visual
          ? {
              top: visual.view.coordsAtPos(range.from, 1).top,
              bottom: visual.view.coordsAtPos(range.to, -1).bottom,
            }
          : view.kind === "source"
            ? view.source.lines(range.from, range.to)
            : null;
        if (!lines) return setAt(null);
        const phone = !!window.matchMedia?.(PHONE).matches;
        if (phone) {
          // Near the bottom it stays above the formatting bar.
          const lowest = scroller
            ? scroller.getBoundingClientRect().bottom -
              roomForBar(scroller) -
              40
            : Infinity;
          setAt({ top: Math.min(lines.bottom + 10, lowest) - origin, phone });
          prefetch();
          return;
        }
        setAt({ top: lines.top - origin, phone });
      });
    };
    const blur = () => requestAnimationFrame(place);
    const visual = view.kind === "visual" ? view.editor : null;
    visual?.on("selectionUpdate", place);
    visual?.on("focus", place);
    visual?.on("blur", blur);
    article?.addEventListener("focusin", place);
    article?.addEventListener("focusout", blur);
    window.addEventListener("resize", place);
    scroller?.addEventListener("scroll", place, { passive: true });
    place();
    return () => {
      cancelAnimationFrame(frame);
      visual?.off("selectionUpdate", place);
      visual?.off("focus", place);
      visual?.off("blur", blur);
      article?.removeEventListener("focusin", place);
      article?.removeEventListener("focusout", blur);
      window.removeEventListener("resize", place);
      scroller?.removeEventListener("scroll", place);
    };
  }, [view, selection]);
  const shown = at && !hidden;
  // Once loaded, the screen knows when no connection is needed: for a
  // model on this computer.
  const reason = !shown
    ? null
    : screen
      ? screen.selectionRefusal(docId, markdown, view, online)
      : online
        ? null
        : OFFLINE;
  const beside = besideComment && view?.kind === "visual";
  const shortcut = useShortcutLabel("proofread");
  const title = reason ?? withShortcut("Proofread", shortcut);
  return (
    <>
      <span ref={probe} hidden />
      {shown && (
        <button
          ref={button}
          type="button"
          className={cn(
            "proofread-add",
            at.phone && "phone",
            beside && "beside",
          )}
          style={{ top: at.top }}
          aria-label="Proofread the selection"
          aria-description={reason ?? undefined}
          aria-disabled={reason ? true : undefined}
          title={title}
          onPointerEnter={prefetch}
          onMouseDown={(event) => event.preventDefault()}
          onBlur={() => setAt(null)}
          onClick={() => {
            if (reason) return;
            setAt(null);
            start(false, docId);
          }}
        >
          <ProofreadIcon size={at.phone ? 18 : 15} aria-hidden />
        </button>
      )}
    </>
  );
}
