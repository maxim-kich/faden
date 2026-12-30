import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import type { Editor } from "@tiptap/react";
import { MessageSquare, MessageSquarePlus } from "lucide-react";
import { uid } from "./id";
import { lazyPart } from "./lazyPart";
import { useLeaving } from "./useLeaving";
import { useShortcutLabel, withShortcut } from "./useKeybindings";
import {
  COMMENT_META,
  commentElement,
  markSelection,
  removeCommentMark,
  selectedBody,
  type CommentHub,
  type CommentTracker,
} from "./commentMark";
import { COMMENT_MAX, inTextOrder, openComments } from "./commentAnchors";
import type { PatchComments } from "./commentTracking";
import type { Comment, WritingDoc } from "./types";
import { roomForBar } from "./phoneBars";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import "./commentHighlight.css";
import "./ui/commentsMargin.css";

/**
 * Comments on passages: highlights in the text, cards in the margin beside
 * it when there is room, and a panel listing every comment in text order.
 * App.tsx holds only the hook and the three pieces it places. All of it is
 * behind the "comments" flag and loads only when that is on (flagged.ts).
 * The cards and panel (CommentsUI.tsx) load once a file has comments or one
 * is added. Following each passage as the text changes isn't part of this:
 * it goes on with the flag off too (commentTracking.ts).
 */
const loadUI = () => import("./CommentsUI");
const name = "Comments";
const LazyMargin = lazyPart(
  () => loadUI().then((m) => ({ default: m.CommentMargin })),
  { name },
);
const LazyPanel = lazyPart(
  () => loadUI().then((m) => ({ default: m.CommentsPanel })),
  { name },
);
const LazyPhone = lazyPart(
  () => loadUI().then((m) => ({ default: m.PhoneComments })),
  { name },
);

/** Width of a margin card and the space kept between it and the text. */
const CARD = 248;
const GAP = 28;
const NONE: Comment[] = [];
const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export type CommentsState = ReturnType<typeof useComments>;

/**
 * Phones get their own design: a tap on a passage shows a small icon
 * beside it, and the icon opens that one thread full screen; the list of
 * every comment is a full-screen view too. It is used where the window is
 * narrow (under 760 px, where the side panel would leave too little of
 * the text), and on touch screens (a coarse main pointer, so tablets) when
 * there is no room for the margin beside the text. Everywhere else the
 * margin card and the side panel stay as they are.
 */
const NARROW = "(max-width: 759px)";
const COARSE = "(pointer: coarse)";
function useMedia(query: string) {
  return useSyncExternalStore(
    (changed) => {
      const list = window.matchMedia?.(query);
      list?.addEventListener("change", changed);
      return () => list?.removeEventListener("change", changed);
    },
    () => !!window.matchMedia?.(query).matches,
  );
}
/** Where a full-screen thread was opened from, so back returns there. */
export type PhoneThread = { id: string; from: "text" | "list" };
/** How long a passage flashes after going back to it from its thread. */
const FLASH_MS = 1400;

export function useComments({
  doc,
  scroll,
  editor,
  usingSource,
  previewing,
  focusMode,
  findOpen,
  historyOpen,
  closeHistory,
  scroller,
  patchComments,
  tracker,
}: {
  doc: WritingDoc | undefined;
  /** A Scroll open in place of `doc`: its files in page order, each with
   *  its own comments, and the Scroll's folder. */
  scroll?: { folder: string; files: WritingDoc[] } | null;
  editor: Editor | null;
  usingSource: boolean;
  /** A version is previewed: no comments at all. */
  previewing: boolean;
  /** Focus mode shows only the writing: no comments, marks or count, as
   *  while a version is previewed. The find panel keeps the margin clear. */
  focusMode: boolean;
  findOpen: boolean;
  historyOpen: boolean;
  closeHistory: () => void;
  scroller: RefObject<HTMLDivElement | null>;
  patchComments: PatchComments;
  /** Follows the passages; see commentTracking.ts. */
  tracker: CommentTracker;
}) {
  const [active, setActive] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const [room, setRoom] = useState(false);
  /** Phones: the passage whose icon shows, the full-screen thread, and
   *  replies written but not sent, kept while the app is open. */
  const [pinned, setPinned] = useState<string | null>(null);
  const [thread, setThread] = useState<PhoneThread | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [flash, setFlash] = useState<string | null>(null);
  /** The phone views' code is fetched before it is first needed. */
  const [primed, setPrimed] = useState(false);
  const narrow = useMedia(NARROW);
  const coarse = useMedia(COARSE);
  const phone = narrow || (coarse && !room);
  const files = scroll?.files;
  // A Scroll's: every file's comments, in page order.
  const scrollComments = useMemo(
    () => files?.flatMap((d) => d.comments ?? []),
    [files],
  );
  const comments = scrollComments ?? doc?.comments ?? NONE;
  const ordered = useMemo(
    () =>
      files
        ? files.flatMap((d) => inTextOrder(d.comments ?? []))
        : inTextOrder(comments),
    [files, comments],
  );
  // The file comments are added to, unless a Scroll is open: there, the
  // file the selection is in.
  const docId = scroll ? undefined : doc?.id;
  // What shows: a file, or a Scroll.
  const showing = scroll ? `scroll:${scroll.folder}` : docId;

  const latest = useRef({
    comments,
    files,
    docId,
    editor,
    usingSource,
    room,
    showResolved,
    phone,
    pinned,
    thread,
    panelOpen,
    hidden: previewing || focusMode,
    drafts,
  });
  latest.current = {
    comments,
    files,
    docId,
    editor,
    usingSource,
    room,
    showResolved,
    phone,
    pinned,
    thread,
    panelOpen,
    hidden: previewing || focusMode,
    drafts,
  };
  const patchRef = useRef(patchComments);
  patchRef.current = patchComments;
  const marginOnRef = useRef(false);
  /** The panel was opened just to write this new note. */
  const panelForNew = useRef<string | null>(null);
  const closeHistoryRef = useRef(closeHistory);
  closeHistoryRef.current = closeHistory;

  /** Changes the comments of the file a comment is on. */
  const update = useCallback(
    (comment: string, fn: (comments: Comment[]) => Comment[]) => {
      const { docId, files } = latest.current;
      const id =
        docId ??
        files?.find((d) => d.comments?.some((c) => c.id === comment))?.id;
      if (id) patchRef.current(id, fn);
    },
    [],
  );

  // A file with comments: fetch the cards while the text opens.
  const hasComments = comments.length > 0;
  useEffect(() => {
    if (hasComments) void LazyMargin.preload();
  }, [hasComments]);

  /*
   * Phones: each full-screen view is a step in the browser's history, so
   * the back gesture or button returns to the list or the text instead of
   * leaving the app. `depth` counts the steps this page added; going back
   * from the app's own buttons takes them off again, and `skipPop` lets the
   * popstate that follows pass.
   */
  const depth = useRef(0);
  const skipPop = useRef(0);
  /** The text had focus when the view opened: going back focuses it again. */
  const typing = useRef(false);
  const pushView = useCallback(() => {
    depth.current++;
    try {
      history.pushState({ fadenComments: depth.current }, "");
    } catch {
      depth.current--;
    }
  }, []);
  const dropViews = useCallback((n: number) => {
    const steps = Math.min(n, depth.current);
    if (steps <= 0) return;
    depth.current -= steps;
    skipPop.current++;
    history.go(-steps);
  }, []);
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Back in the text: focus where it belongs, the passage in the upper
   *  third of the screen, flashing once. */
  const toText = useCallback((id: string | null) => {
    const ed = latest.current.editor;
    // The rest of the app stops being inert now, not after the view has
    // gone, so focus can go back into it from this same tap.
    document.getElementById("root")?.removeAttribute("inert");
    // Typing goes on just after the passage (a new note's selection
    // doesn't stay selected).
    if (typing.current && ed && !ed.isDestroyed) {
      ed.commands.setTextSelection(ed.state.selection.to);
      // At once, not with the editor's own focus command, which waits a
      // frame and would take the focus back from whatever is tapped next.
      ed.view.focus();
      ed.commands.scrollIntoView();
    } else {
      const el = scroller.current;
      if (el) {
        if (!el.hasAttribute("tabindex")) el.tabIndex = -1;
        el.focus({ preventScroll: true });
      }
    }
    typing.current = false;
    setActive(null);
    if (!id || !ed || ed.isDestroyed) return;
    const mark = commentElement(ed.view.dom, id);
    const box = scroller.current;
    if (mark && box) {
      const top =
        mark.getBoundingClientRect().top -
        box.getBoundingClientRect().top +
        box.scrollTop -
        box.clientHeight * 0.3;
      box.scrollTo({
        top: Math.max(0, top),
        behavior: reducedMotion() ? "auto" : "smooth",
      });
    }
    setFlash(id);
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), FLASH_MS);
  }, []);

  // Another file or Scroll: nothing selected, nothing open for editing.
  useEffect(() => {
    setActive(null);
    setEditing(null);
    setPinned(null);
    setThread(null);
    dropViews(depth.current);
  }, [showing]);

  const add = useCallback((target?: Editor) => {
    const { editor: current, usingSource, docId, files, room } = latest.current;
    // No margin showing (focus mode, find): the panel shows the new note.
    const ed = target ?? current;
    if (!ed || usingSource) return;
    // In a Scroll, on the file the selection is in, and never across files
    // (the comment button says so in its place).
    const { from, to } = ed.state.selection;
    const body = files ? selectedBody(ed.state.doc, from, to) : null;
    if (body === "across") return;
    const fileId = body?.id ?? docId;
    if (!fileId) return;
    const comment = markSelection(ed, body ?? undefined);
    if (!comment) return;
    void LazyMargin.preload();
    patchRef.current(fileId, (cs) => [...cs, comment]);
    setActive(comment.id);
    setEditing(comment.id);
    if (latest.current.phone) {
      // The new note is written in its own full-screen thread.
      setPinned(null);
      typing.current = true;
      if (!latest.current.thread && !latest.current.panelOpen) pushView();
      setThread({ id: comment.id, from: "text" });
      closeHistoryRef.current();
      return;
    }
    if (!room || !marginOnRef.current) {
      setPanelOpen(true);
      closeHistoryRef.current();
      panelForNew.current = comment.id;
    }
  }, []);

  const hub = useMemo<CommentHub>(() => {
    const shown = (clicked: string | null) => {
      // A resolved passage shows no highlight; clicking it opens nothing.
      const comment = latest.current.comments.find((c) => c.id === clicked);
      return comment && (!comment.resolved || latest.current.showResolved)
        ? comment.id
        : null;
    };
    return {
      ...tracker,
      add: (ed) => add(ed),
      touchTap: (tapped) => {
        // Unmarked in focus mode: tapping the text only places the caret.
        if (latest.current.hidden) return false;
        const commentId = shown(tapped);
        if (!latest.current.phone || !commentId) return false;
        setActive(commentId);
        setPinned(commentId);
        return true;
      },
      activate: (clicked) => {
        if (latest.current.hidden) return;
        const commentId = shown(clicked);
        setActive(commentId);
        // Phones: the passage only shows its icon; the icon opens it.
        if (latest.current.phone) {
          setPinned(commentId);
          return;
        }
        if (commentId && !marginOnRef.current) {
          setPanelOpen(true);
          closeHistoryRef.current();
        }
      },
    };
  }, [tracker]);

  // Phones: typing or selecting text takes the passage's icon away.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const changed = ({
      transaction,
    }: {
      transaction: import("@tiptap/pm/state").Transaction;
    }) => {
      if (!latest.current.phone || !latest.current.pinned) return;
      const typed =
        transaction.docChanged && !transaction.getMeta(COMMENT_META);
      if (typed || !editor.state.selection.empty) {
        setPinned(null);
        setActive(null);
      }
    };
    editor.on("transaction", changed);
    return () => {
      editor.off("transaction", changed);
    };
  }, [editor]);

  const remove = useCallback((id: string) => {
    const ed = latest.current.editor;
    if (ed && !ed.isDestroyed) removeCommentMark(ed, id);
    update(id, (cs) => cs.filter((c) => c.id !== id));
    // A note dropped before it was written takes its panel with it.
    if (panelForNew.current === id) setPanelOpen(false);
    panelForNew.current = null;
    setActive((a) => (a === id ? null : a));
    setEditing((e) => (e === id ? null : e));
  }, []);

  const save = useCallback((id: string, text: string) => {
    const trimmed = text.trim().slice(0, COMMENT_MAX);
    if (!trimmed) {
      remove(id);
      return;
    }
    panelForNew.current = null;
    update(id, (cs) =>
      cs.map((c) =>
        c.id === id && c.text !== trimmed
          ? { ...c, text: trimmed, updated: new Date().toISOString() }
          : c,
      ),
    );
    setEditing(null);
  }, []);

  const setResolved = useCallback((id: string, resolved: boolean) => {
    update(id, (cs) =>
      cs.map((c) =>
        c.id === id ? { ...c, resolved, updated: new Date().toISOString() } : c,
      ),
    );
    if (resolved) setActive((a) => (a === id ? null : a));
  }, []);

  /** Adds a reply to a thread. Replying to a resolved thread reopens it. */
  const reply = useCallback((id: string, text: string) => {
    const trimmed = text.trim().slice(0, COMMENT_MAX);
    if (!trimmed) return;
    const now = new Date().toISOString();
    update(id, (cs) =>
      cs.map((c) =>
        c.id === id
          ? {
              ...c,
              resolved: false,
              updated: now,
              replies: [
                ...c.replies,
                { id: uid(), author: "You", text: trimmed, created: now },
              ],
            }
          : c,
      ),
    );
  }, []);
  /** Changes or (with empty text) removes one reply. */
  const editReply = useCallback((id: string, index: number, text: string) => {
    const trimmed = text.trim().slice(0, COMMENT_MAX);
    update(id, (cs) =>
      cs.map((c) =>
        c.id === id
          ? {
              ...c,
              updated: new Date().toISOString(),
              replies: trimmed
                ? c.replies.map((r, i) =>
                    i === index ? { ...r, text: trimmed } : r,
                  )
                : c.replies.filter((_, i) => i !== index),
            }
          : c,
      ),
    );
    setEditing(null);
  }, []);

  /** Phones: what is written in a thread's bar, not yet sent. */
  const setDraft = useCallback((id: string, text: string) => {
    setDrafts((d) => {
      if ((d[id] ?? "") === text) return d;
      const next = { ...d };
      if (text) next[id] = text;
      else delete next[id];
      return next;
    });
  }, []);

  /** Phones: a thread leaves the screen. A reply in its bar stays as a
   *  draft; a new note is kept if something was written, else dropped. */
  const leaveThread = useCallback((id: string) => {
    const comment = latest.current.comments.find((c) => c.id === id);
    if (!comment || comment.text) return;
    const text = latest.current.drafts[id] ?? "";
    if (text.trim()) save(id, text);
    else remove(id);
    setDraft(id, "");
  }, []);

  /** Phones: one step back, from a thread to the list it came from or to
   *  the text, from the list to the text. False when nothing is open.
   *  `fromHistory`: the browser already went back (the back gesture). */
  const back = useCallback((fromHistory = false) => {
    const { thread, panelOpen } = latest.current;
    if (!thread && !(panelOpen && latest.current.phone)) return false;
    if (!fromHistory) dropViews(1);
    if (thread) {
      leaveThread(thread.id);
      setThread(null);
      setEditing(null);
      if (thread.from === "list") return true;
      setPanelOpen(false);
      toText(thread.id);
      return true;
    }
    setPanelOpen(false);
    setEditing(null);
    toText(null);
    return true;
  }, []);
  const backRef = useRef(back);
  backRef.current = back;
  useEffect(() => {
    const pop = () => {
      if (skipPop.current) {
        skipPop.current--;
        return;
      }
      if (depth.current <= 0) return;
      depth.current--;
      backRef.current(true);
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);

  /** Phones: opens one thread full screen, from its icon in the text. */
  const openThread = useCallback((id: string) => {
    const ed = latest.current.editor;
    typing.current = !!ed && !ed.isDestroyed && ed.view.hasFocus();
    if (!latest.current.thread && !latest.current.panelOpen) pushView();
    setPinned(null);
    setActive(id);
    setThread({ id, from: "text" });
    closeHistoryRef.current();
  }, []);
  /** Phones: opens a thread over the list, one step further back. */
  const openFromList = useCallback((id: string) => {
    pushView();
    setActive(id);
    setThread({ id, from: "list" });
  }, []);
  /** Phones: from a thread opened in the text, the list in its place. */
  const showList = useCallback(() => {
    const current = latest.current.thread;
    if (current) leaveThread(current.id);
    setThread(null);
    setEditing(null);
    setPanelOpen(true);
  }, []);
  /** Phones: the passage itself, from its thread: all the way back. */
  const showInText = useCallback((id: string) => {
    const current = latest.current.thread;
    if (current) leaveThread(current.id);
    dropViews(depth.current);
    setThread(null);
    setEditing(null);
    setPanelOpen(false);
    toText(id);
  }, []);

  /** Esc: closes the list, else the open card. False when neither is open. */
  const escape = () => {
    if (back()) return true;
    if (phone && pinned) {
      setPinned(null);
      setActive(null);
      return true;
    }
    if (panelOpen) {
      setPanelOpen(false);
      setEditing(null);
      return true;
    }
    if (active) {
      setActive(null);
      return true;
    }
    return false;
  };

  /** Brings a comment's passage into view, from the panel. */
  const reveal = useCallback((id: string) => {
    setActive(id);
    const ed = latest.current.editor;
    if (!ed || ed.isDestroyed) return;
    const el = commentElement(ed.view.dom, id);
    el?.scrollIntoView({
      block: "center",
      behavior: reducedMotion() ? "auto" : "smooth",
    });
  }, []);

  const visible = useMemo(
    () => ordered.filter((c) => !c.orphaned && (showResolved || !c.resolved)),
    [ordered, showResolved],
  );
  const hidden = previewing || focusMode;
  const marginHidden = hidden || findOpen;
  const marginOn =
    room &&
    !phone &&
    !marginHidden &&
    !historyOpen &&
    !panelOpen &&
    !usingSource &&
    !!editor;
  marginOnRef.current = marginOn;

  // Is there room for the margin beside the text? The text moves left as
  // far as it needs to (and can) to make it.
  const wanted =
    visible.length > 0 && !marginHidden && !historyOpen && !panelOpen;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      const article = el.querySelector<HTMLElement>("article.document");
      if (!article) return;
      const width = parseFloat(getComputedStyle(article).maxWidth) || 0;
      // The scroll area narrows to the sheet while no card
      // shows; the width counted is the one a card would get.
      const right = parseFloat(getComputedStyle(el).marginRight) || 0;
      const free = el.clientWidth + right - width;
      const fits = width > 0 && free >= CARD + GAP;
      setRoom(fits && !usingSource);
      if (fits && wanted && !usingSource) {
        const shift = Math.max(0, CARD + GAP - free / 2);
        el.dataset.commentRoom = "";
        el.style.setProperty("--comment-room", `${Math.ceil(shift)}px`);
      } else {
        delete el.dataset.commentRoom;
        el.style.removeProperty("--comment-room");
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
      delete el.dataset.commentRoom;
      el.style.removeProperty("--comment-room");
    };
  }, [wanted, usingSource, scroller, showing]);

  // Closing the panel or leaving a comment unwritten removes the empty one.
  const previousEditing = useRef<string | null>(null);
  useEffect(() => {
    const left = previousEditing.current;
    previousEditing.current = editing;
    if (!left || left === editing) return;
    const c = latest.current.comments.find((x) => x.id === left);
    if (c && !c.text.trim() && !c.replies.length) remove(left);
  }, [editing]);

  // Version history and the comments panel share the same spot.
  useEffect(() => {
    if (historyOpen) setPanelOpen(false);
  }, [historyOpen]);

  // Phones: a thread whose comment is gone (deleted from the thread) goes
  // back; leaving the phone design (a rotated tablet, a wider window) puts
  // the full-screen views away, and the list becomes the side panel.
  const threadGone = !!thread && !comments.some((c) => c.id === thread.id);
  useEffect(() => {
    if (threadGone) back();
  }, [threadGone]);
  useEffect(() => {
    if (phone) return;
    setPinned(null);
    setThread(null);
    dropViews(depth.current);
  }, [phone]);
  const shownThread =
    phone && thread && !threadGone && !previewing ? thread : null;

  return {
    comments,
    /** Every comment in text order: a Scroll's, file by file. */
    ordered,
    visible,
    inScroll: !!scroll,
    open: openComments(comments).length,
    active,
    setActive,
    editing,
    setEditing,
    panelOpen,
    setPanelOpen: (open: boolean) => {
      if (phone) {
        if (!open) back();
        else if (!panelOpen) {
          const ed = latest.current.editor;
          typing.current = !!ed && !ed.isDestroyed && ed.view.hasFocus();
          if (!thread) pushView();
          setPinned(null);
          setThread(null);
          setPanelOpen(true);
          closeHistory();
        }
        return;
      }
      setPanelOpen(open);
      if (open) closeHistory();
      if (!open) setEditing(null);
    },
    phone,
    pinned,
    thread: shownThread,
    drafts,
    setDraft,
    flash,
    primed,
    prime: useCallback(() => setPrimed(true), []),
    unpin: useCallback(() => {
      setPinned(null);
      setActive(null);
    }, []),
    openThread,
    openFromList,
    showList,
    showInText,
    back: () => back(),
    step: (id: string) => {
      const current = latest.current.thread;
      if (!current) return;
      setEditing(null);
      setActive(id);
      setThread({ ...current, id });
    },
    showResolved,
    setShowResolved,
    marginOn,
    hidden,
    usingSource,
    editor,
    hub,
    add: () => add(),
    remove,
    save,
    setResolved,
    reveal,
    reply,
    editReply,
    escape,
    /** Closes what couldn't be loaded. A comment just added goes too: there
     *  is nowhere to write it. */
    missing: () => {
      escape();
      setEditing(null);
    },
    focusMode,
  };
}

/** Highlight states that change without touching the text: the active
 *  passage and hidden resolved ones. Costs nothing while typing. */
function CommentStyles({ c }: { c: CommentsState }) {
  const rules: string[] = [];
  const sel = (id: string) =>
    `.writing-editor .comment-anchor[data-comment-id="${CSS.escape(id)}"]`;
  if (!c.showResolved)
    for (const comment of c.comments)
      if (comment.resolved) rules.push(`${sel(comment.id)}{--comment-mark:0%}`);
  if (c.active && !c.hidden)
    rules.push(`${sel(c.active)}{--comment-mark:var(--comment-mark-active)}`);
  if (c.flash && !c.hidden)
    rules.push(
      `${sel(c.flash)}{animation:comment-flash ${FLASH_MS}ms var(--motion-ease)}`,
    );
  return rules.length ? <style>{rules.join("\n")}</style> : null;
}

/** The count of open comments, in the top bar. Absent without comments. */
export function CommentCount({ c }: { c: CommentsState }) {
  if (!c.comments.length || c.hidden) return null;
  const label = c.open ? `Comments, ${c.open} open` : "Comments, all resolved";
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn("comment-count", c.panelOpen && "bg-accent")}
      aria-label={label}
      aria-pressed={c.panelOpen}
      title={label}
      onClick={() => c.setPanelOpen(!c.panelOpen)}
    >
      <MessageSquare size={15} />
      {c.open > 0 && <span>{c.open}</span>}
    </Button>
  );
}

/** The open comment's card, beside its passage on screens with room for
 *  it, and the comment button beside a selection. */
export function CommentMargin({ c }: { c: CommentsState }) {
  const card =
    c.marginOn && !!c.active && c.visible.some((x) => x.id === c.active);
  const leaving = useLeaving(card ? c.active : null);
  return (
    <>
      <AddCommentButton c={c} />
      {c.phone && <PassageIcon c={c} />}
      {(card || (c.marginOn && leaving)) && (
        <LazyMargin
          c={c}
          leaving={leaving}
          onMissing={card ? c.missing : undefined}
        />
      )}
    </>
  );
}

/**
 * A small comment button to the right of selected text, level with its
 * first line: in the margin on wide screens. On phones it is larger and
 * sits at the edge of the text just below the selection's last line, away
 * from the system's selection menu, which usually shows above it. Not in
 * focus mode, which shows only the writing. The mouse press
 * keeps the selection; Ctrl/⌘+Alt+M does the same.
 */
function AddCommentButton({ c }: { c: CommentsState }) {
  const ed = c.editor;
  const [top, setTop] = useState<number | null>(null);
  // In a Scroll, a selection reaching across files: a note takes the
  // button's place.
  const [across, setAcross] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const keys = useShortcutLabel("comment");
  const setActive = c.setActive;
  const phone = c.phone;
  const prime = c.prime;
  const inScroll = c.inScroll;
  useEffect(() => {
    if (!ed || ed.isDestroyed) return;
    let frame = 0;
    const scroller = phone ? ed.view.dom.closest(".document-scroll") : null;
    const place = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (ed.isDestroyed) return;
        const { from, to, empty } = ed.state.selection;
        setAcross(
          inScroll &&
            !empty &&
            selectedBody(ed.state.doc, from, to) === "across",
        );
        const article = ed.view.dom.closest("article.document");
        const focused =
          ed.view.hasFocus() || document.activeElement === button.current;
        if (empty || !focused || !article) {
          setTop(null);
          return;
        }
        const origin = article.getBoundingClientRect().top;
        if (phone) {
          const end = ed.view.coordsAtPos(ed.state.selection.to, -1);
          // Near the bottom it stays above the formatting bar.
          const lowest = scroller
            ? scroller.getBoundingClientRect().bottom -
              roomForBar(scroller) -
              40
            : Infinity;
          setTop(Math.min(end.bottom + 10, lowest) - origin);
          prime();
          return;
        }
        const line = ed.view.coordsAtPos(from, 1);
        setTop(line.top - origin);
      });
    };
    // A new selection closes the open card: the button takes its place.
    const selected = () => {
      if (!ed.state.selection.empty) setActive(null);
      place();
    };
    const blur = () => requestAnimationFrame(place);
    ed.on("selectionUpdate", selected);
    ed.on("focus", place);
    ed.on("blur", blur);
    window.addEventListener("resize", place);
    scroller?.addEventListener("scroll", place, { passive: true });
    if (phone) window.visualViewport?.addEventListener("resize", place);
    place();
    return () => {
      cancelAnimationFrame(frame);
      ed.off("selectionUpdate", selected);
      ed.off("focus", place);
      ed.off("blur", blur);
      window.removeEventListener("resize", place);
      scroller?.removeEventListener("scroll", place);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [ed, setActive, phone, inScroll]);
  if (top === null || c.editing || c.usingSource || c.hidden) return null;
  if (across)
    return (
      <p
        className={cn("comment-refusal", phone && "phone")}
        role="status"
        style={{ top }}
      >
        That reaches across files. Select within one file to comment.
      </p>
    );
  return (
    <button
      ref={button}
      type="button"
      className={cn("comment-add", phone && "phone")}
      style={{ top }}
      aria-label={withShortcut("Add comment", keys)}
      title={withShortcut("Add comment", keys)}
      onMouseDown={(event) => event.preventDefault()}
      onBlur={() => setTop(null)}
      onClick={() => {
        setTop(null);
        // On phones the thread opens in this same tap, so its box can take
        // the focus (and keep the keyboard) while the tap still counts.
        if (phone) flushSync(() => c.add());
        else c.add();
      }}
    >
      <MessageSquarePlus size={phone ? 18 : 15} />
    </button>
  );
}

/**
 * Phones: the round icon a tap on a passage shows, in the right margin
 * level with the passage's first line, with the number of messages in
 * its thread. It opens that one thread. A tap anywhere else, typing, or a
 * selection takes it away; it scrolls with the text.
 */
function PassageIcon({ c }: { c: CommentsState }) {
  const ed = c.editor;
  const comment =
    c.pinned && !c.thread && !c.hidden && !c.usingSource
      ? c.visible.find((x) => x.id === c.pinned)
      : undefined;
  const id = comment?.id ?? null;
  const [top, setTop] = useState<number | null>(null);
  const prime = c.prime;
  const unpin = c.unpin;
  useLayoutEffect(() => {
    if (!id || !ed || ed.isDestroyed) {
      setTop(null);
      return;
    }
    prime();
    const place = () => {
      if (ed.isDestroyed) return;
      const article = ed.view.dom.closest("article.document");
      const line = commentElement(ed.view.dom, id)?.getClientRects()[0];
      if (!article || !line) return setTop(null);
      const origin = article.getBoundingClientRect().top;
      setTop(line.top - origin + line.height / 2 - 20);
    };
    place();
    ed.on("update", place);
    window.addEventListener("resize", place);
    return () => {
      ed.off("update", place);
      window.removeEventListener("resize", place);
    };
  }, [id, ed, prime]);
  useEffect(() => {
    if (!id) return;
    // A tap outside the text (the top bar, an empty part of the page)
    // takes it away too; taps in the text are handled there.
    const tap = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.(".comment-open, .tiptap")) return;
      unpin();
    };
    document.addEventListener("click", tap, true);
    return () => document.removeEventListener("click", tap, true);
  }, [id, unpin]);
  if (!comment || top === null) return null;
  const count = 1 + comment.replies.length;
  const label = `Open comment (${count} ${count === 1 ? "message" : "messages"})`;
  return (
    <button
      type="button"
      className="comment-open"
      style={{ top }}
      aria-label={label}
      title={label}
      // Keeps the text focused until the thread opens, so going back
      // knows whether you were typing.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => c.openThread(comment.id)}
    >
      <MessageSquare size={18} />
      <span className="comment-open-count" aria-hidden>
        {count}
      </span>
    </button>
  );
}

/** Highlight styles, and the list of every comment in the file; on
 *  phones, the full-screen thread and list instead. */
export function CommentsLayer({ c }: { c: CommentsState }) {
  const open = c.panelOpen && !c.hidden && !c.phone;
  const leaving = useLeaving(open ? true : null);
  const list = c.phone && c.panelOpen && !c.hidden;
  const listLeaving = useLeaving(list ? true : null);
  const thread = c.thread;
  const threadLeaving = useLeaving(thread ? "open" : null);
  const lastThread = useRef<PhoneThread | null>(null);
  if (thread) lastThread.current = thread;
  const modal = !!thread || list;
  // A full-screen view is a modal dialog: the app behind it can't be
  // reached, by touch, keyboard or screen reader, until it goes.
  useEffect(() => {
    const root = document.getElementById("root");
    if (!modal || !root) return;
    root.setAttribute("inert", "");
    return () => root.removeAttribute("inert");
  }, [modal]);
  const phoneShown =
    c.phone &&
    (c.primed ||
      c.comments.length > 0 ||
      list ||
      !!listLeaving ||
      !!thread ||
      !!threadLeaving);
  return (
    <>
      <CommentStyles c={c} />
      {(open || leaving) && (
        <LazyPanel
          c={c}
          leaving={!open}
          onMissing={open ? c.missing : undefined}
        />
      )}
      {phoneShown && (
        <LazyPhone
          c={c}
          list={list || !!listLeaving}
          listLeaving={!list}
          thread={thread ?? (threadLeaving ? lastThread.current : null)}
          threadLeaving={!thread}
          onMissing={modal ? c.missing : undefined}
        />
      )}
    </>
  );
}
