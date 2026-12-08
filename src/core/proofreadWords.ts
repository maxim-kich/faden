// What a finished proofread's item beside the text says
// (src/ui/proofreadScreen.tsx): what was made, what was left out and why,
// and where the way back is when the item has no Undo.

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

export function noticeText(
  n: {
    /** Edits made. */
    count: number;
    /** Made while the file was closed. */
    closed: boolean;
    /** Not made: their place couldn't be confirmed. */
    left: number;
    /** Left out because the text changed while it ran. */
    stale: number;
    /** Changes the model made that weren't offered (too big, beside a
     *  formatting mark, in an address): said only when nothing else is. */
    dropped?: number;
  },
  /** The item offers Undo. */
  canUndo: boolean,
) {
  const said: string[] = [];
  if (n.count)
    said.push(
      `${plural(n.count, "edit", "edits")} made${
        n.closed ? " while this file was closed" : ""
      }.`,
    );
  else
    said.push(
      n.left || n.stale
        ? "No edits made."
        : n.dropped
          ? "The model’s changes were too large to place, so none are shown."
          : "No slips found.",
    );
  if (n.left)
    said.push(
      `${plural(n.left, "suggestion", "suggestions")} couldn’t be made here.`,
    );
  if (n.stale)
    said.push(
      `${plural(n.stale, "suggestion was", "suggestions were")} left out because the text changed while the proofread ran.`,
    );
  if (n.count && !canUndo) said.push("The text from before is in History.");
  return said.join(" ");
}
