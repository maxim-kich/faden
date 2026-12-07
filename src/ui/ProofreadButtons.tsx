// The formatting bar's proofread button and the file panel's mark: there
// from the first load. The button beside a selection loads with the first
// selection (ProofreadSelection.tsx), the rest on first use (proofreadHub.ts).
import { useEffect, useState, type ComponentProps } from "react";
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

/** Proofreading's icon: a line of text, a wavy slip mark and a tick. While
 *  a proofread runs (`running`), the mark draws in, then the tick
 *  (proofread.css). Drawn on the app's 24-unit grid. */
export function ProofreadIcon({
  size,
  running,
  className,
}: {
  size: number;
  running?: boolean;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={running ? `proofread-running ${className ?? ""}` : className}
    >
      <path d="M3 5.5h18" />
      <path
        className="proofread-wave"
        pathLength={1}
        d="M2.5 15q1.42-5 2.83 0t2.83 0t2.84 0"
      />
      <path
        className="proofread-tick"
        pathLength={1}
        d="m14 15.5 2.75 2.75 5-5.5"
      />
    </svg>
  );
}
import { useShortcutLabel, withShortcut } from "../useKeybindings";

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
  const shortcut = useShortcutLabel("proofread");
  const reason = !online
    ? OFFLINE
    : (screen?.refusal(docId, markdown, null, online) ?? null);
  // A failed load leaves the button working: a click tries again.
  const title =
    reason ??
    (!screen && loadFailed()
      ? LOAD_FAILED
      : withShortcut("Proofread", shortcut));
  return (
    <Tool
      title={title}
      label="Proofread the page"
      aria-disabled={reason ? true : undefined}
      className="aria-disabled:cursor-default aria-disabled:opacity-50"
      onPointerEnter={prefetch}
      onFocus={prefetch}
      onClick={() => {
        if (!reason) start(true, docId);
      }}
    >
      <ProofreadIcon size={16} />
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
        <ProofreadIcon size={13} running />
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
