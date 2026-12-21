import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  List,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { commentElement } from "./commentMark";
import {
  COMMENT_MAX,
  fullMessageTime,
  messageTime,
  quoteInSentence,
  shortMessageTime,
} from "./commentAnchors";
import type { Comment } from "./types";
import type { CommentsState, PhoneThread as Thread } from "./Comments";
import { useShortcutLabel } from "./useKeybindings";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { followVisibleArea } from "./visibleArea";
import "./comments.css";

/** Between the pieces of a list row's line: they stand apart (commentsMargin.css),
 *  and the space keeps them apart for screen readers. */
const dot = " ";

/**
 * The cards, margin and panel. Loaded on first use (Comments.tsx), so
 * writers who never comment don't download them.
 */

/**
 * Sizes a text box to what is written, in whole pixels, up to its CSS
 * max-height. It scrolls only past that: while the text fits, overflow is
 * hidden, so no scroll bar or indicator shows (a fractional line height
 * otherwise leaves a box a pixel short, which Safari on iOS shows as
 * scrollable).
 */
function fitField(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.overflowY = "hidden";
  el.style.height = "auto";
  const border = el.offsetHeight - el.clientHeight;
  const wanted = Math.ceil(el.scrollHeight + border);
  const limit = parseFloat(getComputedStyle(el).maxHeight) || Infinity;
  el.style.height = `${Math.min(wanted, limit)}px`;
  el.style.overflowY = wanted > limit ? "auto" : "hidden";
}

/**
 * A note's text box: Ctrl/⌘+Enter sends, Esc cancels. `onLeave` runs, with
 * what was typed, on a click or focus anywhere outside its card: in the
 * text, on an empty part of the page, in the top bar. Not when the window
 * loses focus, and not for a click elsewhere in the same card.
 */
function NoteForm({
  initial = "",
  label,
  placeholder,
  submit,
  focus,
  compact,
  grow,
  onSubmit,
  onCancel,
  onLeave,
}: {
  initial?: string;
  label: string;
  placeholder: string;
  submit: string;
  focus?: "scroll" | "still";
  /** Buttons only once there is something to send (the reply box). */
  compact?: boolean;
  /** Phones: grows with the text instead of scrolling (fitField). */
  grow?: boolean;
  onSubmit: (text: string) => void;
  onCancel: () => void;
  onLeave?: (text: string) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const field = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const latest = useRef({ draft, onLeave });
  latest.current = { draft, onLeave };
  useLayoutEffect(() => {
    if (grow) fitField(field.current);
  }, [grow, draft]);
  const leave = () => {
    if (done.current) return;
    done.current = true;
    latest.current.onLeave?.(latest.current.draft);
  };
  // A press anywhere outside the card leaves the note, while the box has
  // focus or holds text (a click on the card's own text takes the focus
  // but not the note).
  useEffect(() => {
    const press = (event: PointerEvent) => {
      const card = field.current?.closest(".comment-card");
      const target = event.target as Node | null;
      if (!card || (target && card.contains(target))) return;
      // The card's own ⋯ menu opens outside it, in a layer of its own.
      if ((target as Element | null)?.closest?.("[data-comment-menu]")) return;
      if (
        document.activeElement === field.current ||
        latest.current.draft.trim()
      )
        leave();
    };
    document.addEventListener("pointerdown", press, true);
    return () => document.removeEventListener("pointerdown", press, true);
  }, []);
  useEffect(() => {
    if (!focus) return;
    requestAnimationFrame(() => {
      field.current?.focus({ preventScroll: focus === "still" });
      const n = field.current?.value.length ?? 0;
      field.current?.setSelectionRange(n, n);
    });
  }, []);
  return (
    <form
      className={cn("comment-form", compact && !draft.trim() && "compact")}
      onSubmit={(event) => {
        event.preventDefault();
        if (!draft.trim()) return;
        done.current = true;
        onSubmit(draft);
      }}
    >
      <Textarea
        ref={field}
        aria-label={label}
        placeholder={placeholder}
        value={draft}
        maxLength={COMMENT_MAX}
        rows={compact ? 1 : 2}
        className={compact ? "min-h-9 py-1.5" : undefined}
        onChange={(e) => {
          setDraft(e.target.value);
        }}
        onBlur={(event) => {
          // Moving focus out of the card from the keyboard leaves the note
          // too; presses are handled above, and another window isn't
          // leaving.
          const card = event.currentTarget.closest(".comment-card");
          const to = event.relatedTarget as Node | null;
          if (to && !card?.contains(to) && document.hasFocus()) leave();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            done.current = true;
            onCancel();
          }
        }}
      />
      {/* The buttons keep focus in the text box when pressed, so pressing
          one never counts as leaving the note (Safari doesn't focus
          buttons on click). */}
      <div
        className="comment-form-actions"
        onMouseDown={(event) => event.preventDefault()}
      >
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            done.current = true;
            onCancel();
          }}
        >
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!draft.trim()}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

/** A small icon button in a message's corner toolbar. */
function Act({
  label,
  onClick,
  children,
  ...props
}: {
  label: string;
  onClick?: () => void;
  children: React.ReactNode;
} & React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      className="comment-act"
      aria-label={label}
      title={label}
      onClick={onClick}
      {...props}
    >
      {children}
    </button>
  );
}

/** ⋯ with a message's Edit and Delete. */
function MessageMenu({
  label,
  deleteLabel,
  onEdit,
  onDelete,
}: {
  label: string;
  deleteLabel: string;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Act label={label}>
          <MoreHorizontal size={14} />
        </Act>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={4}
        className="min-w-32"
        data-comment-menu=""
        // Edit focuses its text box, and the ⋯ that opened the menu is gone
        // while editing: focus isn't handed back to it.
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <DropdownMenuItem onSelect={onEdit}>
          <Pencil size={14} />
          Edit
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2 size={14} />
          {deleteLabel}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * One comment and its replies.
 *
 * The first note shows its author's initial, name and time; the text lines
 * up under the name. A reply by the same author as the message above it
 * shows no name again: just its text, with its time in the narrow column
 * on the left. A different author starts a new name row.
 *
 * Actions float in a small toolbar over the top-right corner: ✓ resolves
 * or reopens the whole thread, and each message has a ⋯ menu with Edit and
 * Delete. They show on hover or keyboard focus, and always on touch
 * screens, which have no hover; the grouped replies' times do the same.
 */
function CommentCard({
  c,
  comment,
  inPanel,
  phone,
  leaving,
  cardRef,
  style,
}: {
  c: CommentsState;
  comment: Comment;
  inPanel?: boolean;
  /** In a phone's full-screen thread: replies go in the bar below it. */
  phone?: boolean;
  /** Sliding out of the margin; no longer interactive. */
  leaving?: boolean;
  cardRef?: (el: HTMLElement | null) => void;
  style?: React.CSSProperties;
}) {
  const active = c.active === comment.id && !leaving;
  // A new note on a phone is written in the thread's bar.
  const editingFirst = c.editing === comment.id && !(phone && !comment.text);
  const replyKey = (i: number) => `${comment.id}/${i}`;
  const [confirming, setConfirming] = useState(false);
  const [replyRound, setReplyRound] = useState(0);
  useEffect(() => {
    if (!active) setConfirming(false);
  }, [active]);
  /** Back to writing, just after the passage, with its card still open. */
  const backToText = () => {
    const ed = c.editor;
    if (!ed || ed.isDestroyed || inPanel || phone) return;
    ed.commands.setTextSelection(ed.state.selection.to);
    // At once: the editor's own focus command waits a frame, and would take
    // the focus back from a control the writer reached meanwhile, such as
    // Reply, so what they type there would land in the text.
    ed.view.focus();
    ed.commands.scrollIntoView();
    c.setActive(comment.id);
  };
  const label = comment.text || "New comment";
  return (
    <article
      ref={cardRef}
      style={style}
      inert={leaving || undefined}
      className={cn(
        "comment-card",
        active && "active",
        leaving && "leaving",
        comment.resolved && "resolved",
        comment.orphaned && "orphaned",
      )}
      aria-label={`Comment: ${label}`}
      data-comment-card={comment.id}
      onClick={(event) => {
        if (phone || (event.target as Element).closest("button, textarea"))
          return;
        if (inPanel) c.reveal(comment.id);
        else c.setActive(comment.id);
      }}
    >
      {inPanel && (
        <blockquote className="comment-quote" title={comment.quote}>
          {comment.quote}
        </blockquote>
      )}
      <div className="comment-message first">
        <div className="comment-byline">
          <span className="comment-avatar" aria-hidden>
            {initial(comment.author)}
          </span>
          <span className="comment-author">{comment.author}</span>
          <time
            dateTime={comment.created}
            title={fullMessageTime(comment.created)}
          >
            {messageTime(comment.created)}
          </time>
        </div>
        {!editingFirst && !confirming && (
          <span
            className="comment-toolbar"
            role="toolbar"
            aria-label="Comment actions"
          >
            <Act
              label={comment.resolved ? "Reopen" : "Resolve"}
              onClick={() => c.setResolved(comment.id, !comment.resolved)}
            >
              {comment.resolved ? <RotateCcw size={13} /> : <Check size={14} />}
            </Act>
            <MessageMenu
              label="More actions"
              deleteLabel={comment.replies.length ? "Delete thread" : "Delete"}
              onEdit={() => {
                c.setActive(comment.id);
                c.setEditing(comment.id);
              }}
              onDelete={() => setConfirming(true)}
            />
          </span>
        )}
        <div className="comment-body">
          {editingFirst ? (
            <NoteForm
              initial={comment.text}
              label={comment.text ? "Edit comment" : "Comment"}
              placeholder="Add a note…"
              submit={comment.text ? "Save" : "Comment"}
              focus={inPanel ? "scroll" : "still"}
              grow={phone}
              onSubmit={(text) => {
                c.save(comment.id, text);
                backToText();
              }}
              onCancel={() => {
                if (!comment.text) c.remove(comment.id);
                else c.setEditing(null);
                backToText();
              }}
              // Clicking away keeps what was written; an empty new note goes.
              onLeave={(text) => {
                if (text.trim()) c.save(comment.id, text);
                else if (!comment.text) c.remove(comment.id);
                else c.setEditing(null);
              }}
            />
          ) : (
            <>
              <p className="comment-text">{comment.text}</p>
              {(comment.orphaned || comment.resolved || confirming) && (
                <div className="comment-meta">
                  {comment.orphaned && (
                    <span
                      className="comment-tag"
                      title="The commented text was deleted"
                    >
                      Text deleted
                    </span>
                  )}
                  {comment.resolved && (
                    <span className="comment-tag">Resolved</span>
                  )}
                  {confirming && (
                    <span
                      className="comment-confirm"
                      role="group"
                      aria-label="Delete this comment?"
                    >
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setConfirming(false)}
                      >
                        Keep
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive"
                        data-confirm
                        onClick={() => {
                          // Focus stays in the panel, so Escape still closes it.
                          if (inPanel)
                            document
                              .getElementById("comments-panel-title")
                              ?.focus();
                          c.remove(comment.id);
                        }}
                      >
                        Delete
                      </Button>
                    </span>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {comment.replies.length > 0 && (
        <ol className="comment-replies" aria-label="Replies">
          {comment.replies.map((r, i) => {
            const above = i ? comment.replies[i - 1].author : comment.author;
            const grouped = r.author === above;
            const editing = c.editing === replyKey(i);
            return (
              <li
                key={r.id ?? i}
                className={cn(
                  "comment-message comment-reply",
                  grouped && "grouped",
                )}
              >
                {grouped ? (
                  r.created && (
                    <time
                      className="comment-rail-time"
                      dateTime={r.created}
                      title={fullMessageTime(r.created)}
                    >
                      {shortMessageTime(r.created)}
                    </time>
                  )
                ) : (
                  <div className="comment-byline">
                    <span className="comment-avatar" aria-hidden>
                      {initial(r.author)}
                    </span>
                    <span className="comment-author">{r.author}</span>
                    {r.created && (
                      <time
                        dateTime={r.created}
                        title={fullMessageTime(r.created)}
                      >
                        {messageTime(r.created)}
                      </time>
                    )}
                  </div>
                )}
                {!editing && (
                  <span
                    className="comment-toolbar"
                    role="toolbar"
                    aria-label="Reply actions"
                  >
                    <MessageMenu
                      label="More actions for this reply"
                      deleteLabel="Delete reply"
                      onEdit={() => {
                        c.setActive(comment.id);
                        c.setEditing(replyKey(i));
                      }}
                      onDelete={() => c.editReply(comment.id, i, "")}
                    />
                  </span>
                )}
                <div className="comment-body">
                  {editing ? (
                    <NoteForm
                      initial={r.text}
                      label="Edit reply"
                      placeholder="Reply…"
                      submit="Save"
                      focus="still"
                      grow={phone}
                      onSubmit={(text) => c.editReply(comment.id, i, text)}
                      onCancel={() => c.setEditing(null)}
                      onLeave={(text) =>
                        text.trim()
                          ? c.editReply(comment.id, i, text)
                          : c.setEditing(null)
                      }
                    />
                  ) : (
                    <p className="comment-text">{r.text}</p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {active && comment.text && !editingFirst && !phone && (
        <div className="comment-body">
          <NoteForm
            key={replyRound}
            compact
            label="Reply"
            placeholder={comment.resolved ? "Reply to reopen…" : "Reply…"}
            submit="Reply"
            onSubmit={(text) => {
              c.reply(comment.id, text);
              setReplyRound((n) => n + 1);
            }}
            onCancel={() => setReplyRound((n) => n + 1)}
            // As with a new note: clicking anywhere outside the card sends
            // what was written, or closes an empty box.
            onLeave={(text) => {
              if (text.trim()) c.reply(comment.id, text);
              setReplyRound((n) => n + 1);
            }}
          />
        </div>
      )}
    </article>
  );
}

const initial = (author: string) =>
  author === "AI" ? "AI" : author.slice(0, 1).toUpperCase();

/** The open comment's card beside its passage, on screens with room. */
export function CommentMargin({
  c,
  leaving,
}: {
  c: CommentsState;
  /** A card that just closed, sliding out where it was. */
  leaving: string | null;
}) {
  const cards = useRef(new Map<string, HTMLElement>());
  const box = useRef<HTMLDivElement>(null);
  const [tops, setTops] = useState<Record<string, number>>({});
  const list = useMemo(
    () => c.visible.filter((x) => x.id === c.active),
    [c.visible, c.active],
  );
  const gone = useMemo(
    () =>
      leaving && leaving !== c.active
        ? c.comments.find((x) => x.id === leaving && !x.orphaned)
        : undefined,
    [leaving, c.active, c.comments],
  );
  const layout = useCallback(() => {
    const root = box.current;
    const ed = c.editor;
    if (!root || !ed || ed.isDestroyed) return;
    const origin = root.getBoundingClientRect().top;
    const wanted = list
      .map((comment) => {
        const el = commentElement(ed.view.dom, comment.id);
        return el
          ? { id: comment.id, top: el.getBoundingClientRect().top - origin }
          : null;
      })
      .filter((x) => !!x)
      .sort((a, b) => a.top - b.top);
    const height = (id: string) => cards.current.get(id)?.offsetHeight ?? 60;
    const next: Record<string, number> = {};
    // The active card sits level with its passage; the others make way
    // above and below it.
    const pivot = Math.max(
      0,
      wanted.findIndex((w) => w.id === c.active),
    );
    let floor = -Infinity;
    for (let i = pivot; i < wanted.length; i++) {
      const top = Math.max(wanted[i].top, floor);
      next[wanted[i].id] = top;
      floor = top + height(wanted[i].id) + 10;
    }
    let ceiling = wanted[pivot] ? next[wanted[pivot].id] : Infinity;
    for (let i = pivot - 1; i >= 0; i--) {
      const top = Math.min(wanted[i].top, ceiling - height(wanted[i].id) - 10);
      next[wanted[i].id] = top;
      ceiling = top;
    }
    setTops((old) => {
      // A card on its way out stays where it was.
      if (leaving && old[leaving] !== undefined && !(leaving in next))
        next[leaving] = old[leaving];
      return Object.keys(next).length === Object.keys(old).length &&
        Object.entries(next).every(([k, v]) => old[k] === v)
        ? old
        : next;
    });
  }, [list, c.active, c.editor, c.editing, leaving]);
  useLayoutEffect(layout, [layout]);
  useEffect(() => {
    const ed = c.editor;
    if (!ed) return;
    // Cards follow the text once typing pauses, not on every key.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(layout, 120);
    };
    ed.on("update", later);
    const observer = new ResizeObserver(later);
    observer.observe(ed.view.dom);
    if (box.current) observer.observe(box.current);
    for (const el of cards.current.values()) observer.observe(el);
    return () => {
      clearTimeout(timer);
      ed.off("update", later);
      observer.disconnect();
    };
  }, [c.editor, layout]);
  if (!c.marginOn) return null;
  return (
    <div
      className="comment-margin"
      ref={box}
      aria-label="Comments"
      role="complementary"
    >
      {[...(gone ? [gone] : []), ...list].map((comment) => (
        <CommentCard
          key={comment.id}
          c={c}
          comment={comment}
          leaving={comment === gone}
          cardRef={(el) => {
            if (el) cards.current.set(comment.id, el);
            else cards.current.delete(comment.id);
          }}
          style={
            tops[comment.id] === undefined
              ? { visibility: "hidden" }
              : // Placed with `top`, not a transform: it is at its height
                // on its first frame, and only slides sideways in and out.
                { top: Math.round(tops[comment.id]) }
          }
        />
      ))}
    </div>
  );
}

/** The list of every comment in the file, or the Scroll, in text order. */
export function CommentsPanel({
  c,
  leaving,
}: {
  c: CommentsState;
  /** Closed, and sliding out. */
  leaving?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const commentKeys = useShortcutLabel("comment");
  const list = useMemo(
    () => c.ordered.filter((x) => c.showResolved || !x.resolved),
    [c.ordered, c.showResolved],
  );
  const resolved = c.comments.filter((x) => x.resolved).length;
  const panel = !leaving;
  const shown = useRef(false);
  useEffect(() => {
    const opening = panel && !shown.current;
    shown.current = panel;
    if (!panel) return;
    if (c.active)
      document
        .querySelector(`[data-comment-card="${CSS.escape(c.active)}"]`)
        ?.scrollIntoView({ block: "nearest" });
    // The heading takes the focus as the list opens, and when the focused
    // card goes. Selecting text also ends the active comment: the focus
    // stays in the text then.
    else if (opening || document.activeElement === document.body)
      heading.current?.focus({ preventScroll: true });
  }, [panel, c.active]);
  return (
    <>
      {
        <section
          className={cn("comments-panel", leaving && "leaving")}
          inert={leaving || undefined}
          role="dialog"
          aria-modal="false"
          aria-labelledby="comments-panel-title"
        >
          <header className="history-header">
            <h2 id="comments-panel-title" ref={heading} tabIndex={-1}>
              Comments
            </h2>
            {c.open > 0 && <span className="comments-open">{c.open} open</span>}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Close comments"
              onClick={() => c.setPanelOpen(false)}
            >
              <X size={16} />
            </Button>
          </header>
          {resolved > 0 && (
            <div className="history-toggle">
              <Label htmlFor="comments-show-resolved">
                Show resolved ({resolved})
              </Label>
              <Switch
                id="comments-show-resolved"
                checked={c.showResolved}
                onCheckedChange={c.setShowResolved}
              />
            </div>
          )}
          {list.length ? (
            <ol className="comments-list" aria-label="Comments in text order">
              {list.map((comment) => (
                <li key={comment.id}>
                  <CommentCard c={c} comment={comment} inPanel />
                </li>
              ))}
            </ol>
          ) : (
            <p className="comments-empty">
              {c.comments.length
                ? "Every comment is resolved."
                : c.usingSource
                  ? "Switch to the visual editor to comment on a passage."
                  : commentKeys
                    ? `Select a passage, then press ${commentKeys} or the comment button beside it to add a note.`
                    : "Select a passage, then press the comment button beside it to add a note."}
            </p>
          )}
        </section>
      }
    </>
  );
}

/**
 * Phones: the full-screen thread and the full-screen list of comments.
 * They cover the whole screen, so the text and the comments never share
 * it, and they are modal dialogs to assistive technology. They sit
 * outside the app's own tree (the app is inert behind them).
 */
export function PhoneComments({
  c,
  list,
  listLeaving,
  thread,
  threadLeaving,
}: {
  c: CommentsState;
  list: boolean;
  listLeaving: boolean;
  thread: Thread | null;
  threadLeaving: boolean;
}) {
  useBackgroundLock((list && !listLeaving) || (!!thread && !threadLeaving));
  if (!list && !thread) return null;
  return createPortal(
    <>
      {list && (
        <PhoneList
          c={c}
          leaving={listLeaving}
          under={!!thread && !threadLeaving}
        />
      )}
      {thread && (
        <PhoneThreadView c={c} thread={thread} leaving={threadLeaving} />
      )}
    </>,
    document.body,
  );
}

/**
 * Whether something under `target` can scroll further in the direction of
 * a drag (`dy` > 0: the finger moves down, so content scrolls up).
 */
function scrollsInside(target: EventTarget | null, dy: number) {
  for (
    let el = target instanceof Element ? target : null;
    el && el !== document.body;
    el = el.parentElement
  ) {
    const { overflowY } = getComputedStyle(el);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    if (el.scrollHeight <= el.clientHeight + 1) continue;
    if (dy > 0 && el.scrollTop > 0) return true;
    if (dy < 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1)
      return true;
  }
  return false;
}

/**
 * While a full-screen view is open, nothing behind it scrolls. A drag on
 * something that can't scroll (a short text box, the header, the quote,
 * the bar), or on the messages once they are at their end, would
 * otherwise carry on to the page: phone browsers then scroll or rubber-band
 * the whole page, and with the keyboard up they pan it. Such a vertical
 * drag (or wheel) is cancelled; one that something inside the view can
 * still scroll is left alone, and `overscroll-behavior` keeps it there when
 * it reaches the end. Sideways drags and pinches are left to the browser.
 * The page's own scroll position, should it move anyway, is put back as
 * the view closes; the text's place is the text's own scroller's, which
 * this doesn't touch.
 */
function useBackgroundLock(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const html = document.documentElement;
    const body = document.body;
    const saved = {
      x: window.scrollX,
      y: window.scrollY,
      html: html.style.overscrollBehavior,
      body: body.style.overscrollBehavior,
    };
    html.style.overscrollBehavior = "none";
    body.style.overscrollBehavior = "none";
    let last = { x: 0, y: 0 };
    const start = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (touch) last = { x: touch.clientX, y: touch.clientY };
    };
    const move = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (event.touches.length !== 1 || !touch) return;
      const dx = touch.clientX - last.x;
      const dy = touch.clientY - last.y;
      last = { x: touch.clientX, y: touch.clientY };
      if (!event.cancelable || Math.abs(dy) < Math.abs(dx) || !dy) return;
      if (!scrollsInside(event.target, dy)) event.preventDefault();
    };
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || !event.deltaY) return;
      if (!scrollsInside(event.target, -event.deltaY)) event.preventDefault();
    };
    const options = { capture: true, passive: false } as const;
    document.addEventListener("touchstart", start, {
      capture: true,
      passive: true,
    });
    document.addEventListener("touchmove", move, options);
    document.addEventListener("wheel", wheel, options);
    return () => {
      document.removeEventListener("touchstart", start, { capture: true });
      document.removeEventListener("touchmove", move, { capture: true });
      document.removeEventListener("wheel", wheel, { capture: true });
      html.style.overscrollBehavior = saved.html;
      body.style.overscrollBehavior = saved.body;
      if (window.scrollX !== saved.x || window.scrollY !== saved.y)
        window.scrollTo(saved.x, saved.y);
    };
  }, [on]);
}

/**
 * Keeps a full-screen view inside the part of the screen you can see: it
 * takes the visible area's top and height, so its reply bar, the last thing
 * in it, sits right on top of the on-screen keyboard.
 */
function useVisibleArea(ref: React.RefObject<HTMLElement | null>) {
  useLayoutEffect(
    () => (ref.current ? followVisibleArea(ref.current) : undefined),
    [ref],
  );
}

/** Esc goes one step back, as the back gesture does. */
const backOnEscape =
  (c: CommentsState) => (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    c.back();
  };

/** One thread, full screen: back, "2 of 3" with ↑ ↓, and the list. */
function PhoneThreadView({
  c,
  thread,
  leaving,
}: {
  c: CommentsState;
  thread: Thread;
  leaving: boolean;
}) {
  const box = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useVisibleArea(box);
  const comment = c.comments.find((x) => x.id === thread.id);
  const isNew = !!comment && !comment.text;
  const order = c.visible;
  const index = order.findIndex((x) => x.id === thread.id);
  const draft = c.drafts[thread.id] ?? "";
  const editingHere =
    !!c.editing &&
    !isNew &&
    (c.editing === thread.id || c.editing.startsWith(`${thread.id}/`));
  // Focus goes into the view as it opens and as it steps to another
  // thread: to the bar for a new note, else to the view itself (no
  // keyboard until you tap the bar).
  useEffect(() => {
    if (leaving) return;
    body.current?.scrollTo(0, 0);
    if (isNew) field.current?.focus({ preventScroll: true });
    else box.current?.focus({ preventScroll: true });
  }, [thread.id]);
  // With the keyboard coming up, the latest message stays in view above
  // the bar.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const keep = () => {
      if (document.activeElement === field.current && body.current)
        body.current.scrollTop = body.current.scrollHeight;
    };
    vv.addEventListener("resize", keep);
    return () => vv.removeEventListener("resize", keep);
  }, []);
  // The bar grows with what is written, up to a few lines.
  useLayoutEffect(() => fitField(field.current), [draft, editingHere]);
  if (!comment) return null;
  const send = () => {
    const text = draft.trim();
    if (!text) return;
    if (isNew) {
      c.save(comment.id, draft);
      c.setDraft(comment.id, "");
      c.back();
      return;
    }
    c.reply(comment.id, draft);
    c.setDraft(comment.id, "");
    // Still in the same tap, so the keyboard stays up for the next one.
    field.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      if (body.current) body.current.scrollTop = body.current.scrollHeight;
    });
  };
  const quote = quoteInSentence(comment.anchor);
  const fromList = thread.from === "list";
  return (
    <section
      ref={box}
      className={cn("comment-sheet comment-sheet-thread", leaving && "leaving")}
      inert={leaving || undefined}
      role="dialog"
      aria-modal="true"
      aria-label={isNew ? "New comment" : "Comment"}
      tabIndex={-1}
      onKeyDown={backOnEscape(c)}
    >
      <header className="comment-sheet-header">
        <button
          type="button"
          className="comment-sheet-back"
          aria-label={fromList ? "Back to all comments" : "Back to the text"}
          onClick={() => c.back()}
        >
          <ChevronLeft size={22} aria-hidden />
          <span>{fromList ? "All" : "Text"}</span>
        </button>
        <div className="comment-sheet-title">
          {isNew ? (
            <span>New comment</span>
          ) : index >= 0 ? (
            <>
              <button
                type="button"
                className="comment-sheet-nav"
                aria-label="Previous comment"
                disabled={index <= 0}
                onClick={() => c.step(order[index - 1].id)}
              >
                <ChevronUp size={20} />
              </button>
              <span className="comment-sheet-position" aria-live="polite">
                {index + 1} of {order.length}
              </span>
              <button
                type="button"
                className="comment-sheet-nav"
                aria-label="Next comment"
                disabled={index >= order.length - 1}
                onClick={() => c.step(order[index + 1].id)}
              >
                <ChevronDown size={20} />
              </button>
            </>
          ) : (
            <span className="comment-sheet-position">
              {comment.orphaned ? "Text deleted" : "Resolved"}
            </span>
          )}
        </div>
        {!fromList && !isNew ? (
          <button
            type="button"
            className="comment-sheet-end"
            aria-label="All comments"
            title="All comments"
            onClick={c.showList}
          >
            <List size={20} />
          </button>
        ) : (
          <span className="comment-sheet-end" aria-hidden />
        )}
      </header>
      <div className="comment-sheet-body" ref={body}>
        <blockquote
          className={cn("comment-context", comment.orphaned && "orphaned")}
        >
          <span className="comment-context-text">
            <span className="dim">{quote.before}</span>
            <mark>{quote.passage}</mark>
            <span className="dim">{quote.after}</span>
          </span>
          {!comment.orphaned && (
            <button
              type="button"
              className="comment-context-show"
              onClick={() => c.showInText(comment.id)}
            >
              Show in text
              <ChevronRight size={15} aria-hidden />
            </button>
          )}
        </blockquote>
        {!isNew && <CommentCard c={c} comment={comment} phone />}
      </div>
      {!editingHere && (
        <form
          className="comment-bar"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <textarea
            ref={field}
            aria-label={isNew ? "Comment" : "Reply"}
            placeholder={
              isNew
                ? "Add a note…"
                : comment.resolved
                  ? "Reply to reopen…"
                  : "Reply…"
            }
            value={draft}
            rows={1}
            maxLength={COMMENT_MAX}
            onChange={(event) => c.setDraft(comment.id, event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                send();
              }
            }}
          />
          <button
            type="submit"
            className="comment-send"
            aria-label={isNew ? "Comment" : "Send reply"}
            title={isNew ? "Comment" : "Send reply"}
            disabled={!draft.trim()}
            // Pressing it keeps the focus (and the keyboard) in the bar.
            onMouseDown={(event) => event.preventDefault()}
          >
            <ArrowUp size={18} />
          </button>
        </form>
      )}
    </section>
  );
}

/** Every comment in the file, or the Scroll, full screen, in text
 *  order. */
function PhoneList({
  c,
  leaving,
  under,
}: {
  c: CommentsState;
  leaving: boolean;
  /** A thread is open over it. */
  under: boolean;
}) {
  const box = useRef<HTMLElement>(null);
  useVisibleArea(box);
  const list = useMemo(
    () => c.ordered.filter((x) => c.showResolved || !x.resolved),
    [c.ordered, c.showResolved],
  );
  const resolved = c.comments.filter((x) => x.resolved).length;
  // Focus goes in as it opens, and back to the row of the thread you came
  // back from.
  const wasUnder = useRef(under);
  useEffect(() => {
    if (leaving || under) {
      wasUnder.current = under;
      return;
    }
    const row =
      wasUnder.current && c.active
        ? box.current?.querySelector<HTMLElement>(
            `[data-comment-row="${CSS.escape(c.active)}"]`,
          )
        : null;
    (row ?? box.current)?.focus({ preventScroll: !row });
    wasUnder.current = false;
  }, [under, leaving]);
  return (
    <section
      ref={box}
      className={cn("comment-sheet comment-sheet-list", leaving && "leaving")}
      inert={leaving || under || undefined}
      role="dialog"
      aria-modal="true"
      aria-labelledby="comments-sheet-title"
      tabIndex={-1}
      onKeyDown={backOnEscape(c)}
    >
      <header className="comment-sheet-header">
        <button
          type="button"
          className="comment-sheet-back"
          aria-label="Back to the text"
          onClick={() => c.back()}
        >
          <ChevronLeft size={22} aria-hidden />
          <span>Text</span>
        </button>
        <div className="comment-sheet-title">
          <h2 id="comments-sheet-title">Comments</h2>
          {c.open > 0 && <span className="comments-open">{c.open} open</span>}
        </div>
        <span className="comment-sheet-end" aria-hidden />
      </header>
      <div className="comment-sheet-body comment-sheet-rows">
        {resolved > 0 && (
          <div className="comment-sheet-toggle">
            <Label htmlFor="comments-sheet-resolved">
              Show resolved ({resolved})
            </Label>
            <Switch
              id="comments-sheet-resolved"
              checked={c.showResolved}
              onCheckedChange={c.setShowResolved}
            />
          </div>
        )}
        {list.length ? (
          <ol aria-label="Comments in text order">
            {list.map((comment) => {
              const last = comment.replies[comment.replies.length - 1];
              const when = last?.created ?? comment.created;
              const n = comment.replies.length;
              return (
                <li key={comment.id}>
                  <button
                    type="button"
                    className={cn(
                      "comment-row",
                      comment.resolved && "resolved",
                      comment.orphaned && "orphaned",
                    )}
                    data-comment-row={comment.id}
                    onClick={() => c.openFromList(comment.id)}
                  >
                    <span className="comment-row-quote">{comment.quote}</span>
                    <span className="comment-row-text">
                      <b>{comment.author}</b> {comment.text}
                    </span>
                    {/* Parted with space, not dots. */}
                    <span className="comment-row-meta">
                      {n > 0 && (
                        <span>
                          {n} {n === 1 ? "reply" : "replies"}
                          {dot}
                        </span>
                      )}
                      <time dateTime={when} title={fullMessageTime(when)}>
                        {messageTime(when)}
                      </time>
                      {comment.resolved && (
                        <span>
                          {dot}
                          Resolved
                        </span>
                      )}
                      {comment.orphaned && (
                        <span>
                          {dot}
                          Text deleted
                        </span>
                      )}
                      {c.drafts[comment.id]?.trim() && (
                        <span>
                          {dot}
                          <span className="comment-row-draft">Draft</span>
                        </span>
                      )}
                    </span>
                    <ChevronRight
                      className="comment-row-go"
                      size={18}
                      aria-hidden
                    />
                  </button>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="comments-empty">
            {c.comments.length
              ? "Every comment is resolved."
              : c.usingSource
                ? "Switch to the visual editor to comment on a passage."
                : "Select a passage, then tap the comment button below it to add a note."}
          </p>
        )}
      </div>
    </section>
  );
}
