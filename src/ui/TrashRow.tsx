import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { inWriting } from "../core/trash";
import { onTrashChange, trashShown } from "../platform/trash";
import type { WritingDoc } from "../types";

/** The deleted files that aren't in the writing too, newest first; "error"
 *  if the trash can't be opened, null until it is read. */
export function useTrash(docs: readonly WritingDoc[]) {
  const files = useSyncExternalStore(onTrashChange, trashShown);
  return Array.isArray(files)
    ? files.filter((file) => !inWriting(docs, file))
    : files;
}

/** Opens the trash's window and says how many files are in it: a row at the
 *  foot of the file panel, or at the end of the file list the closed panel's
 *  strip opens. Only while there are any, or when the trash can't be opened:
 *  a problem never looks like an empty trash. */
export function TrashRow({
  docs,
  open,
  mobile,
  inList,
}: {
  docs: readonly WritingDoc[];
  open: () => void;
  mobile?: boolean;
  inList?: boolean;
}) {
  const files = useTrash(docs);
  if (!files?.length) return null;
  const count = files === "error" ? 0 : files.length;
  const label = count
    ? `Trash, ${count === 1 ? "1 file" : `${count} files`}`
    : "Trash";
  const number = "text-xs tabular-nums";
  if (inList)
    return (
      // In view while a long list scrolls over it, down to the edge the
      // list's own 6px of room leave.
      <div
        className="sticky border-t bg-popover pt-0.5"
        style={{ bottom: -6, margin: "6px 0 -6px", paddingBottom: 6 }}
      >
        <div className="tree-row">
          <Button
            variant="ghost"
            className="tree-name justify-start"
            aria-label={label}
            onClick={open}
          >
            {/* As wide as a file's icon, so the word starts where the names
                do. */}
            <i className="flex-none" style={{ width: 24 }} />
            <span className="flex-1 text-xs">Trash</span>
            {count > 0 && <span className={cn(number, "pr-1")}>{count}</span>}
          </Button>
        </div>
      </div>
    );
  // Quieter than the rows around it. As wide as the panel, whose sides are
  // 11px, under a line like the bottom row's. The word starts over the
  // account's avatar, and the count stands over the last button there.
  return (
    <Button
      variant="ghost"
      className="sidebar-trash flex-none justify-start font-normal hover:bg-sidebar-row-hover"
      style={{
        height: mobile ? 48 : 40,
        margin: "0 -11px",
        padding: "0 11px 0 19px",
        borderTop: "1px solid var(--line)",
        borderRadius: 0,
        color: "var(--muted-foreground)",
        fontSize: mobile ? 13 : 12,
        outlineOffset: -2,
      }}
      aria-label={label}
      onClick={open}
    >
      <span className="flex-1 text-left">Trash</span>
      {count > 0 && (
        <span
          className={cn(number, "text-center")}
          style={{ minWidth: mobile ? 44 : 31 }}
        >
          {count}
        </span>
      )}
    </Button>
  );
}
