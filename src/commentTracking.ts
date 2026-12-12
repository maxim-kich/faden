import { useEffect, useMemo, useRef } from "react";
import type { Editor } from "@tiptap/react";
import {
  applyScan,
  attachComments,
  scanDoc,
  scrollBodies,
  type CommentTracker,
} from "./commentMark";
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

/**
 * A Scroll's, while comments are on: each file's comments follow their
 * passages in that file's own text, so their places stay those of the
 * file opened alone. Passages are put back where they belong as each file
 * is read (readForScroll in ui/editorContent.ts), so a Scroll opened with
 * comments off leaves them to that, and its typing is as it always was.
 * `docs`: every file, as it is now.
 */
export function useScrollCommentTracking(
  docs: () => readonly WritingDoc[],
  patchComments: PatchComments,
): CommentTracker {
  const latest = useRef({ docs, patchComments });
  latest.current = { docs, patchComments };
  return useMemo(
    () => ({
      scanned: (editor) => {
        const { docs, patchComments } = latest.current;
        const byId = new Map(docs().map((d) => [d.id, d]));
        const doc = editor.state.doc;
        for (const body of scrollBodies(doc)) {
          const file = byId.get(body.id);
          if (!file?.comments?.length) continue;
          const scan = scanDoc(doc, body);
          if (applyScan(file.comments, scan) !== file.comments)
            patchComments(body.id, (cs) => applyScan(cs, scan));
        }
      },
    }),
    [],
  );
}
