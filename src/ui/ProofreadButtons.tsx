// The formatting bar's proofread button and the file panel's mark: there
// from the first load. The button beside a selection loads with the first
// selection (ProofreadSelection.tsx), the rest on first use (proofreadHub.ts).
import { useEffect, useState, type ComponentProps } from "react";
import { createLucideIcon } from "lucide-react";
import {
  LOAD_FAILED,
  buttonTitle,
  OFFLINE,
  loadFailed,
  prefetchProofreading as prefetch,
  showProofreadPanel,
  startProofreading as start,
  useAiOn,
  useOnline,
  useProofreadPanelShown,
  useProofreading,
} from "./proofreadHub";
import { Tool } from "./Tool";
import type { View } from "./PanelStrips";

/** Proofreading's icon: a line of text, a wavy slip mark and a tick,
 *  drawn on the app's 24-unit grid. Its moving form, for a proofread that
 *  runs, is proofreadScreen.tsx's RunningIcon. */
export const ProofreadIcon = createLucideIcon("proofread", [
  [
    "path",
    {
      d: "M3 5.5h18M2.5 15q1.42-5 2.83 0t2.83 0t2.84 0M14 15.5l2.75 2.75 5-5.5",
      key: "p",
    },
  ],
]);

/**
 * The formatting bar's button: proofreads the whole page. Shown while AI
 * proofreading is on in Settings → AI; with no key it opens Settings → AI.
 * Disabled while it can't start, with the reason on hover.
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
  const on = useAiOn();
  // Once loaded, the screen knows when no connection is needed: for a
  // model on this computer.
  const reason = screen
    ? screen.refusal(docId, markdown, null, online)
    : online
      ? null
      : OFFLINE;
  // A failed load leaves the button working: a click tries again.
  const failed = !screen && loadFailed();
  if (!on) return null;
  return (
    <Tool
      title={buttonTitle(reason, failed)}
      label="Proofread the page"
      aria-description={reason ?? (failed ? LOAD_FAILED : undefined)}
      aria-disabled={reason ? true : undefined}
      className="aria-disabled:cursor-default aria-disabled:opacity-50"
      onPointerEnter={prefetch}
      onFocus={prefetch}
      onClick={() => {
        if (!reason) start(true, docId);
      }}
    >
      <ProofreadIcon size={16} aria-hidden />
    </Tool>
  );
}

/**
 * The Proofreading button in the views card: shows or puts away
 * proofreading's panel while the file has notes or suggestions there, and
 * otherwise proofreads the whole page, as the formatting bar's button
 * does. It says how many suggestions wait, as Comments does with its open
 * ones: after a reload the panel is closed, as every panel is. Absent while
 * AI proofreading is off and nothing waits.
 */
export function useProofreadView(docId: string, markdown: string): View | null {
  const screen = useProofreading();
  const online = useOnline();
  const on = useAiOn();
  const shown = useProofreadPanelShown();
  const items = !!docId && !!screen?.hasItems(docId);
  if (!docId || (!on && !items)) return null;
  const reason = items
    ? null
    : screen
      ? screen.refusal(docId, markdown, null, online)
      : online
        ? null
        : OFFLINE;
  const waiting = screen?.waitingCount(docId) ?? 0;
  return {
    title: waiting ? `Proofreading, ${waiting} waiting` : "Proofreading",
    icon: <ProofreadIcon size={16} aria-hidden />,
    // Pressed while a proofread runs or its suggestions wait, not for a
    // note that only reports.
    on: shown && !!screen?.hasWork(docId),
    count: waiting,
    blocked: reason ?? undefined,
    failed: !screen && loadFailed() ? LOAD_FAILED : undefined,
    toggle: () => {
      if (items) showProofreadPanel(!shown);
      else {
        prefetch();
        start(true, docId);
      }
    },
  };
}

/** A file's mark in the file panel, drawn by the proofreading screen once
 *  it is loaded (there is nothing to mark before). */
export function ProofreadMark({ docId }: { docId: string }) {
  const screen = useProofreading();
  return screen ? <screen.TreeMark docId={docId} /> : null;
}

type Selection = typeof import("./ProofreadSelection").default;
let loadedSelection: Selection | null = null;

/**
 * The button beside a selection, loaded with the first selection while AI
 * proofreading is on. A failed
 * load (offline before it was kept for offline use, say) shows no button
 * and never takes the page down; the next selection tries again.
 */
export function ProofreadSelectionButton(props: ComponentProps<Selection>) {
  const [Part, setPart] = useState(() => loadedSelection);
  const on = useAiOn();
  const wanted = on && !Part && !!props.selection;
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
  return Part && on ? <Part {...props} /> : null;
}
