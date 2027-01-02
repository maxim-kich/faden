// The trash's window: the deleted files, each with Bring back and Delete now
// (core/trash.ts, platform/trash.ts). Opened from the file panel.
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Panel } from "../Panel";
import { TRASH_DAYS, trashDaysLeft, type TrashedFile } from "../core/trash";
import {
  refreshTrash,
  removeForGood,
  storedInTrash,
  trash,
} from "../platform/trash";
import type { WritingDoc } from "../types";
import { bringBack } from "../core/bringBack";
import type { Session } from "../core/session";
import { checkTrashed, makeDoc } from "../workspace";
import { useTrash } from "./TrashRow";

const row =
  "flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 py-2.5";
/** Red words on the error surface, as in a dialog's footer (dialogs.css). */
const calmRed =
  "bg-(--error-surface) text-destructive hover:bg-(--error-surface) hover:shadow-[inset_0_0_0_1px_var(--destructive)]";
const name = "text-sm [overflow-wrap:anywhere]";

export default function TrashWindow({
  docs,
  session,
  flushTyping,
  onOpen,
  onClose,
}: {
  docs: WritingDoc[];
  session: Session;
  /** Applies typing still held back. */
  flushTyping: () => void;
  /** Opens a file in the writing, once this window is closed. */
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const trashed = useTrash(docs);
  // The files brought back from here keep their rows until the window closes,
  // each saying where it is, while it is there.
  const [back, setBack] = useState<{ file: TrashedFile; doc: WritingDoc }[]>(
    [],
  );
  const there = back.filter(({ doc }) => docs.some((d) => d.id === doc.id));
  const files = Array.isArray(trashed)
    ? [
        ...trashed.filter((file) => !there.some((b) => b.file.id === file.id)),
        ...there.map((b) => b.file),
      ].sort((a, b) => b.deletedAt - a.deletedAt)
    : trashed;
  const bringing = useRef(new Set<string>());
  const opening = useRef(false);
  // Another tab may have deleted something since.
  useEffect(() => void refreshTrash(), []);
  // The row that opened it, which goes with the last file.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  // The file whose row asks whether to delete it for good; `asked` keeps the
  // last one, for the focus to go back to its Delete now.
  const [asking, setAsking] = useState("");
  const asked = useRef("");
  const ask = (id: string) => {
    if (id) asked.current = id;
    setAsking(id);
  };
  const panel = useRef<HTMLDivElement>(null);
  // Why the last press didn't work. It takes the focus.
  const [problem, setProblem] = useState("");
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => message.current?.focus(), [problem]);
  const putBack = async (file: TrashedFile) => {
    // A double-click is one press.
    if (bringing.current.has(file.id)) return;
    bringing.current.add(file.id);
    try {
      flushTyping();
      const doc = await bringBack(file.id, {
        session,
        trash,
        stored: storedInTrash,
        check: checkTrashed,
        makeDoc,
      });
      setBack((old) => [...old, { file, doc }]);
      setProblem("");
    } catch (e) {
      setProblem((e as Error).message);
    }
    bringing.current.delete(file.id);
  };
  const deleteNow = async (file: TrashedFile) => {
    ask("");
    // Its row goes: the focus stays in the window, on none of the others'
    // buttons, where a second Enter would press one.
    panel.current?.focus();
    const deleted = await removeForGood(file.id).then(
      () => true,
      () => false,
    );
    setProblem(deleted ? "" : `“${file.title}” couldn’t be deleted.`);
  };
  const now = Date.now();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Panel
        ref={panel}
        title="Trash"
        className="trash-window"
        onEscapeKeyDown={(event) => {
          // The question first, then the window.
          if (!asking) return;
          event.preventDefault();
          ask("");
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (opening.current) return;
          const to =
            opener?.isConnected && opener !== document.body
              ? opener
              : (document.querySelector<HTMLElement>(
                  '.tree-name[aria-current="page"]',
                ) ??
                document.querySelector<HTMLElement>(".tree-name") ??
                // The panel is closed: the strip's button that lists the files.
                document.querySelector<HTMLElement>(
                  '.files-strip [aria-label^="Browse files"]',
                ));
          to?.focus();
        }}
      >
        <div className="panel-body">
          <p className="text-xs text-muted-foreground">
            Deleted files stay here for {TRASH_DAYS} days. The trash isn’t part
            of a backup.
          </p>
          {problem && (
            <p
              ref={message}
              tabIndex={-1}
              role="alert"
              className="panel-error outline-none"
            >
              {problem}
            </p>
          )}
          {files === "error" ? (
            <p className="panel-error">The trash can’t be opened.</p>
          ) : (
            files &&
            !files.length && (
              <p className="py-6 text-center text-sm text-muted-foreground">
                The trash is empty.
              </p>
            )
          )}
          {Array.isArray(files) && files.length > 0 && (
            <ul className="divide-y" aria-label="Deleted files">
              {files.map((file) => {
                const days = trashDaysLeft(file.deletedAt, now);
                const doc = there.find((b) => b.file.id === file.id)?.doc;
                if (doc)
                  return (
                    <li key={file.id} className={row}>
                      <div className="grid min-w-0 gap-0.5">
                        <span className={name}>{doc.title}</span>
                        <span role="status" className="text-xs">
                          {doc.folder
                            ? `Back in “${doc.folder}”`
                            : `Back at the top level${file.folder ? `, as its folder “${file.folder}” is gone` : ""}`}
                        </span>
                      </div>
                      <Button
                        // The focus was on Bring back, which is gone.
                        autoFocus
                        variant="outline"
                        size="sm"
                        aria-label={`Open “${doc.title}”`}
                        onClick={() => {
                          opening.current = true;
                          onOpen(doc.id);
                        }}
                      >
                        Open
                      </Button>
                    </li>
                  );
                if (asking === file.id)
                  return (
                    <li key={`${file.id} asking`} className={row}>
                      <div className="grid min-w-0 gap-0.5">
                        <span className={name}>{file.title}</span>
                        <span id="trash-question" className="text-xs">
                          Delete for good? It can’t be brought back.
                        </span>
                      </div>
                      {/* Cancel is where Delete now was, and has the focus: a
                          second press of either kind deletes nothing. */}
                      <span className="flex gap-1.5">
                        <Button
                          variant="destructive"
                          size="sm"
                          className={calmRed}
                          aria-label={`Delete “${file.title}” for good`}
                          onClick={() => void deleteNow(file)}
                        >
                          Delete for good
                        </Button>
                        <Button
                          autoFocus
                          variant="ghost"
                          size="sm"
                          aria-describedby="trash-question"
                          onClick={() => ask("")}
                        >
                          Cancel
                        </Button>
                      </span>
                    </li>
                  );
                return (
                  <li key={file.id} className={row}>
                    <div className="grid min-w-0 gap-0.5">
                      <span className={name}>{file.title}</span>
                      <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums [overflow-wrap:anywhere]">
                        {file.folder && <span>{file.folder}</span>}
                        <span>
                          {days === 1 ? "1 day left" : `${days} days left`}
                        </span>
                      </span>
                    </div>
                    <span className="flex gap-1.5">
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Bring back “${file.title}”`}
                        onClick={() => void putBack(file)}
                      >
                        Bring back
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Delete now “${file.title}”`}
                        // The question is answered with Cancel: back here.
                        autoFocus={asked.current === file.id}
                        onClick={() => ask(file.id)}
                      >
                        Delete now
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Panel>
    </Dialog>
  );
}
