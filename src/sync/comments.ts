// The comments of a file that two devices have: joined by their ids, and
// their replies one by one in the same way, never as a whole list.
import type { Comment, CommentReply } from "../types";
import {
  changedOn,
  commonComment,
  copyId,
  fingerprint,
  replyId,
  type CommonComment,
} from "./units";

type Reply = CommentReply & { id: string };
const repliesOf = (c: Comment): Reply[] =>
  c.replies.map((r, i) => ({ ...r, id: replyId(c, i) }));
const byId = <T extends { id: string }>(list: readonly T[] = []) =>
  new Map(list.map((x) => [x.id, x]));

/** Whether something was written in `c` since: its text, or a reply. */
function wroteIn(c: Comment, common: CommonComment) {
  const had = byId(common.replies);
  return (
    fingerprint(c.text) !== common.text ||
    repliesOf(c).some((r) => had.get(r.id)?.text !== fingerprint(r.text))
  );
}

/** `first`, and what only `second` has after it. */
const inOrder = <T extends { id: string }>(first: T[], second: T[]) => {
  const had = byId(first);
  return [...first, ...second.filter((x) => !had.has(x.id))];
};

function joinReplies(
  common: CommonComment | undefined,
  here: Comment,
  there: Comment,
  rev: number,
): Reply[] {
  const had = byId(common?.replies);
  const mine = byId(repliesOf(here));
  const theirs = byId(repliesOf(there));
  const joined: Reply[] = [];
  const copies: Reply[] = [];
  for (const { id } of inOrder([...theirs.values()], [...mine.values()])) {
    const h = mine.get(id);
    const t = theirs.get(id);
    const was = had.get(id)?.text;
    if (h && t) {
      const side = changedOn(was, fingerprint(h.text), fingerprint(t.text));
      joined.push(side === "here" ? h : t);
      // Worded differently on both: both stay.
      if (side === "both")
        copies.push({ ...h, id: copyId([here.id, id], h.text, rev) });
    } else {
      // On one side only: new, or deleted on the other. A deletion counts
      // only for a reply that wasn't changed since.
      const only = (h ?? t)!;
      if (was !== fingerprint(only.text)) joined.push(only);
    }
  }
  return oldestFirst(inOrder(joined, copies));
}
/** Replies from before dates were kept come first. */
const oldestFirst = (replies: Reply[]) => {
  const at = (r: Reply) => Date.parse(r.created ?? "") || 0;
  return [...replies].sort((a, b) => at(a) - at(b));
};

function joinComment(
  common: CommonComment | undefined,
  here: Comment,
  there: Comment,
  textFrom: "here" | "there",
  rev: number,
): Comment {
  const side = changedOn(
    common?.text,
    fingerprint(here.text),
    fingerprint(there.text),
  );
  const hereIsLater = Date.parse(here.updated) > Date.parse(there.updated);
  const [stands, other] =
    side === "here" || (side === "both" && hereIsLater)
      ? [here, there]
      : [there, here];
  let replies = joinReplies(common, here, there, rev);
  if (side === "both" && other.text.trim())
    replies = oldestFirst(
      inOrder(replies, [
        {
          id: copyId([other.id], other.text, rev),
          author: other.author,
          text: other.text,
          created: other.updated,
        },
      ]),
    );
  // Without anything in common, a comment is resolved only if both say so.
  const resolved =
    changedOn(common?.resolved ?? true, here.resolved, there.resolved) ===
    "here"
      ? here.resolved
      : there.resolved;
  // A reply reopens a comment, as it does in the app: also one written while
  // the other device resolved it.
  const reopened = [here, there].some(
    (c) =>
      !c.resolved &&
      repliesOf(c).some((r) => !common?.replies.some((x) => x.id === r.id)),
  );
  // Where the passage is follows the text that stands.
  const { orphaned: _, ...rest } = stands;
  const place = textFrom === "here" ? here : there;
  return {
    ...rest,
    anchor: place.anchor,
    ...(place.orphaned ? { orphaned: true } : {}),
    resolved: resolved && !reopened,
    replies,
    updated: hereIsLater ? here.updated : there.updated,
  };
}

/**
 * The comments of a file both devices have. New ones from both sides stay.
 * One deleted on one side stays if something was written in it on the other
 * since. `textFrom`: the side whose text of the file stands. `rev`: the
 * server's version number of what came in.
 */
export function joinComments(
  common: readonly CommonComment[] | undefined,
  here: readonly Comment[],
  there: readonly Comment[],
  textFrom: "here" | "there",
  rev: number,
): Comment[] {
  const had = byId(common);
  const mine = byId(here);
  const theirs = byId(there);
  const joined: Comment[] = [];
  for (const { id } of inOrder([...there], [...here])) {
    const h = mine.get(id);
    const t = theirs.get(id);
    const was = had.get(id);
    if (h && t) joined.push(joinComment(was, h, t, textFrom, rev));
    else {
      const only = (h ?? t)!;
      if (!was || wroteIn(only, was)) joined.push(only);
    }
  }
  return joined;
}

/** Whether two lists of comments say the same. Where each comment stands in
 *  the text doesn't count: that is found anew as a file opens. */
export function sameComments(a: readonly Comment[], b: readonly Comment[]) {
  const said = (list: readonly Comment[]) =>
    JSON.stringify(
      list.map(commonComment).sort((x, y) => (x.id < y.id ? -1 : 1)),
    );
  return said(a) === said(b);
}
