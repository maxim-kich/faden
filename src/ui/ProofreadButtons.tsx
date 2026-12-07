// The formatting bar's proofread button and the file panel's mark: there
// from the first load. The button beside a selection loads with the first
// selection (ProofreadSelection.tsx), the rest on first use (proofreadHub.ts).
import { useEffect, useState, type ComponentProps } from "react";
import { SpellCheck } from "lucide-react";
import {
  LOAD_FAILED,
  OFFLINE,
  loadFailed,
  prefetchProofreading as prefetch,
  startProofreading as start,
  useOnline,
  useProofreading,
} from "./proofreadHub";
import { Tool } from "./Tool";

/**
 * The formatting bar's button: proofreads the whole page. Always shown;
 * with no key it opens Settings → AI. Disabled while it can't start, with
 * the reason on hover.
 */
export function ProofreadTool({
  docId,
  markdown,
}: {
  docId: string;
  markdown: string;
}) {
  const screen = useProofreading();
  const online = useOnline();
  // Once loaded, the screen knows when no connection is needed: for a
  // model on this computer.
  const reason = screen
    ? screen.refusal(docId, markdown, null, online)
    : online
      ? null
      : OFFLINE;
  // A failed load leaves the button working: a click tries again.
  const title =
    reason ??
    (!screen && loadFailed()
      ? LOAD_FAILED
      : (screen?.wholeTitle() ?? "Proofread the whole page with AI"));
  return (
    <Tool
      title={title}
      label="Proofread the whole page with AI"
      aria-disabled={reason ? true : undefined}
      className="aria-disabled:cursor-default aria-disabled:opacity-50"
      onPointerEnter={prefetch}
      onFocus={prefetch}
      onClick={() => {
        if (!reason) start(true, docId);
      }}
    >
      <SpellCheck size={16} />
    </Tool>
  );
}

/** A file's mark in the file panel: a moving icon while a proofread runs
 *  in it, a dot when one ended while it wasn't open. */
export function ProofreadMark({ docId }: { docId: string }) {
  const screen = useProofreading();
  if (!screen) return null;
  if (screen.running(docId))
    return (
      <span
        className="tree-proofread running"
        role="img"
        aria-label="AI proofread in progress"
        title="AI proofread in progress"
      >
        <SpellCheck size={13} aria-hidden />
      </span>
    );
  if (screen.finished(docId))
    return (
      <span
        className="tree-proofread finished"
        role="img"
        aria-label="AI proofread finished"
        title="AI proofread finished"
      />
    );
  return null;
}

type Selection = typeof import("./ProofreadSelection").default;
let loadedSelection: Selection | null = null;

/**
 * The button beside a selection, loaded with the first selection. A failed
 * load (offline before it was kept for offline use, say) shows no button
 * and never takes the page down; the next selection tries again.
 */
export function ProofreadSelectionButton(props: ComponentProps<Selection>) {
  const [Part, setPart] = useState(() => loadedSelection);
  const wanted = !Part && !!props.selection;
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    import("./ProofreadSelection").then(
      (part) => {
        loadedSelection = part.default;
        if (live) setPart(() => part.default);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [wanted, props.selection]);
  return Part ? <Part {...props} /> : null;
}
