import { useEffect, useMemo, useRef } from "react";
import type { Editor } from "@tiptap/react";
import { applyScan, attachComments, type CommentTracker } from "./commentMark";
import type { Comment, WritingDoc } from "./types";

/** Changes the comments of one file. */
export type PatchComments = (
  docId: string,
  update: (comments: Comment[]) => Comment[],
) => void;

/**
 * Keeps each comment on its passage as the text changes, shown or not: with
 * comments turned off (flags.ts), the passages are still followed, so
 * turning them on later shows every comment where it belongs. The interface
 * (Comments.tsx) builds on this.
 */
export function useCommentTracking({
  doc,
  editor,
  patchComments,
  dropUnwritten,
}: {
  doc: WritingDoc | undefined;
  editor: Editor | null;
  patchComments: PatchComments;
  /** Removes notes that were never written when a file opens. Only for
   *  the interface that starts them; hidden comments all stay. */
  dropUnwritten: boolean;
}): CommentTracker {
  const docId = doc?.id;
  const latest = useRef({ comments: doc?.comments ?? [], docId });
  latest.current = { comments: doc?.comments ?? [], docId };
  const patchRef = useRef(patchComments);
  patchRef.current = patchComments;

  // A new editor (another file, back from the source view, a restore):
  // put the marks back.
  useEffect(() => {
    if (!editor || editor.isDestroyed || !docId) return;
    const { comments } = latest.current;
    const kept = dropUnwritten
      ? comments.filter((c) => c.text.trim() || c.replies.length)
      : comments;
    const next = attachComments(editor, kept);
    if (next !== comments) patchRef.current(docId, () => next);
  }, [editor]);

  return useMemo(() => {
    // One per file, so a closing editor's last scan lands on its own file.
    const id = docId;
    return {
      scanned: (_editor, scan) => {
        if (!id) return;
        if (
          id === latest.current.docId &&
          applyScan(latest.current.comments, scan) === latest.current.comments
        )
          return;
        patchRef.current(id, (cs) => applyScan(cs, scan));
      },
    };
  }, [docId]);
}
