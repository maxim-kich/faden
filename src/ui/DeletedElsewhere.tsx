// The open file was deleted in another tab or on another device: the line above its
// text, which stays on the page, and what "Keep it" does. Loaded with the
// first writing taken over from another tab (`otherTabs` in App.tsx).
import { useRef, type Ref } from "react";
import { X } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { bringBack, withFileBack } from "../core/bringBack";
import type { Session } from "../core/session";
import { isTrashEntry, TRASH_DAYS } from "../core/trash";
import { storedInTrash, trash } from "../platform/trash";
import type { WritingDoc } from "../types";
import { checkTrashed, makeDoc } from "../workspace";
import { Tool } from "./Tool";

/** Puts `file` back in the writing: from the trash, or as it is on the page
 *  if the trash hasn't got it, has only an older text, or can't be read. */
async function keepFile(file: WritingDoc, session: Session) {
  const entry = (await storedInTrash().catch((): unknown[] => []))
    .filter(isTrashEntry)
    .filter((e) => e.doc.id === file.id && e.doc.updated >= file.updated)
    .sort((a, b) => b.deletedAt - a.deletedAt)[0];
  if (entry)
    await bringBack(entry.id, {
      session,
      trash,
      stored: storedInTrash,
      check: checkTrashed,
      makeDoc,
      // If it is in the writing now, only saving failed, which the app says.
    }).catch(() => {});
  const w = session.get()!;
  if (w.docs.some((d) => d.id === file.id)) return;
  session.set(withFileBack(w, file, makeDoc).workspace);
}

export default function DeletedElsewhere({
  ref,
  file,
  session,
  on,
  onKeep,
  onClose,
}: {
  ref: Ref<HTMLDivElement>;
  file: WritingDoc;
  session: Session;
  /** The device it was deleted on, in words, if not this one. */
  on?: string;
  /** Just before the file is put back. */
  onKeep: () => void;
  onClose: () => void;
}) {
  const pressed = useRef(false);
  return (
    <Alert
      ref={ref}
      role="status"
      className="restore-banner flex items-center gap-3"
    >
      <AlertDescription className="flex-1">
        {on
          ? `This file was deleted ${on}. It’s in Trash for ${TRASH_DAYS} days.`
          : "This file was deleted in another tab or window."}
      </AlertDescription>
      <Button
        variant="ghost"
        onClick={() => {
          // A double-click is one press.
          if (pressed.current) return;
          pressed.current = true;
          onKeep();
          void keepFile(file, session);
        }}
      >
        Keep it
      </Button>
      <Tool title="Dismiss message" quiet onClick={onClose}>
        <X size={15} />
      </Tool>
    </Alert>
  );
}
