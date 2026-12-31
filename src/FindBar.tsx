/**
 * Find and replace in the open document, in the visual editor or the
 * Markdown source view. Matching lives in replace.ts; each Replace and each
 * Replace all is one undo step in the editor that is showing. In a Scroll
 * it searches the Scroll's editor: only the files' text, never their names,
 * and the Scroll saves each file a replacement changed on its own.
 */
import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Editor } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  CaseSensitive,
  ChevronDown,
  ChevronUp,
  Regex,
  WholeWord,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { findField, standIn } from "./find";
import { onPhone } from "./phoneBars";
import { cn } from "@/lib/utils";
import type { SourceHandle } from "./SourceEditor";
import {
  findPattern,
  matchText,
  replacementFor,
  type FindOptions,
  type TextMatch,
} from "./replace";
import { useShortcutLabel, withShortcut } from "./useKeybindings";

export type ReplaceOptions = FindOptions & { replacement: string };

// The last search, kept while the app is open, like most editors.
let remembered: ReplaceOptions = {
  query: "",
  replacement: "",
  matchCase: false,
  wholeWord: false,
  regex: false,
};

/** Matches beyond this many are found and replaced but not marked. */
const MARK_LIMIT = 5000;
const marksKey = new PluginKey<DecorationSet>("findMarks");
const marksPlugin = () =>
  new Plugin<DecorationSet>({
    key: marksKey,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, old) => tr.getMeta(marksKey) ?? old.map(tr.mapping, tr.doc),
    },
    props: { decorations: (state) => marksKey.getState(state) },
  });

type Target = {
  /**
   * Softly marks every match, the current one more strongly; an empty list
   * clears the marks.
   */
  mark(matches: readonly TextMatch[], current?: number): void;
  matches(pattern: RegExp): TextMatch[];
  selection(): { from: number; to: number; text: string };
  select(match: TextMatch): void;
  replace(matches: TextMatch[], replacement: string, regex: boolean): void;
};

// Images and other inline objects stand in as one character no match crosses.
const OBJECT = "￼";

/**
 * Brings a match into view in the writing's scroll area: when it is above
 * the top or under the floating formatting bar, it moves to a little above
 * the middle. A match already in clear view stays where it is.
 */
function reveal(scroller: HTMLElement, top: number, bottom: number) {
  const box = scroller.getBoundingClientRect();
  if (top >= box.top + 24 && bottom <= box.bottom - 140) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  scroller.scrollTo({
    top: Math.max(0, scroller.scrollTop + top - (box.top + box.height * 0.4)),
    behavior: reduce ? "auto" : "smooth",
  });
}

function visualTarget(editor: Editor): Target {
  return {
    mark(matches, current = -1) {
      if (editor.isDestroyed) return;
      if (!marksKey.getState(editor.state)) {
        if (!matches.length) return;
        editor.registerPlugin(marksPlugin());
      }
      const set = DecorationSet.create(
        editor.state.doc,
        matches.slice(0, MARK_LIMIT).map((m, i) =>
          Decoration.inline(m.from, m.to, {
            class: i === current ? "find-match current" : "find-match",
          }),
        ),
      );
      editor.view.dispatch(
        editor.state.tr.setMeta(marksKey, set).setMeta("addToHistory", false),
      );
    },
    matches(pattern) {
      const found: TextMatch[] = [];
      editor.state.doc.descendants((node, pos) => {
        if (!node.isTextblock) return true;
        const text = node.textBetween(0, node.content.size, undefined, OBJECT);
        for (const m of matchText(text, pattern))
          if (!text.slice(m.from, m.to).includes(OBJECT))
            found.push({ ...m, from: pos + 1 + m.from, to: pos + 1 + m.to });
        return false;
      });
      return found;
    },
    selection() {
      const { from, to } = editor.state.selection;
      return { from, to, text: editor.state.doc.textBetween(from, to, "\n") };
    },
    select(match) {
      editor.commands.setTextSelection({ from: match.from, to: match.to });
      const { view } = editor;
      const scroller = view.dom.closest<HTMLElement>(".document-scroll");
      try {
        if (scroller)
          reveal(
            scroller,
            view.coordsAtPos(match.from).top,
            view.coordsAtPos(match.to).bottom,
          );
      } catch {
        /* Not laid out (hidden while a version is previewed). */
      }
    },
    replace(matches, replacement, regex) {
      const { state } = editor;
      // Text the writer typed is inserted as text: the editor escapes it
      // when it saves Markdown, and a link keeps its address.
      const tr = state.tr;
      for (const m of [...matches].sort((a, b) => b.from - a.from)) {
        const text = replacementFor(
          m,
          state.doc.textBetween(m.from, m.to, "", OBJECT),
          replacement,
          regex,
        );
        // The replacement takes the formatting of the match's first letter,
        // including a link, which insertText would drop at the link's end.
        const marks = state.doc.nodeAt(m.from)?.marks ?? [];
        if (text) tr.replaceWith(m.from, m.to, state.schema.text(text, marks));
        else tr.delete(m.from, m.to);
      }
      editor.view.dispatch(tr.scrollIntoView());
    },
  };
}

function sourceTarget(source: SourceHandle): Target {
  return {
    mark: (matches, current = -1) =>
      source.markMatches(matches.slice(0, MARK_LIMIT), current),
    matches: (pattern) => source.findMatches(pattern),
    selection: () => {
      const { from, to } = source.getSelection();
      return { from, to, text: source.getMarkdown().slice(from, to) };
    },
    select: (match) => source.select(match.from, match.to),
    replace: (matches, replacement, regex) =>
      source.replaceMatches(matches, replacement, regex),
  };
}

/**
 * The up and down arrows read as one pair: narrow, with no gap. On touch
 * screens each keeps more width so it stays easy to hit.
 */
const stepClass = "w-[21px] pointer-coarse:w-[25px]";

export const FindTool = forwardRef<
  HTMLButtonElement,
  {
    title: string;
    active?: boolean;
    /** No tooltip: the name is for screen readers only. */
    bare?: boolean;
  } & React.ComponentProps<typeof Button>
>(function FindTool(
  { title, active, bare, children, className, ...props },
  ref,
) {
  const button = (
    <Button
      ref={ref}
      type="button"
      variant="ghost"
      size="icon-sm"
      className={cn(
        "icon-button",
        active && "bg-accent text-accent-foreground",
        className,
      )}
      aria-label={title}
      aria-pressed={active}
      {...props}
    >
      {children}
    </Button>
  );
  if (bare) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{title}</TooltipContent>
    </Tooltip>
  );
});

/** Match case, whole word and regular expression toggles. */
export function FindToggles({
  options,
  onChange,
}: {
  options: FindOptions;
  onChange(next: Partial<FindOptions>): void;
}) {
  return (
    <>
      <FindTool
        title="Match case"
        active={!!options.matchCase}
        onClick={() => onChange({ matchCase: !options.matchCase })}
      >
        <CaseSensitive size={16} />
      </FindTool>
      <FindTool
        title="Whole words"
        active={!!options.wholeWord}
        onClick={() => onChange({ wholeWord: !options.wholeWord })}
      >
        <WholeWord size={16} />
      </FindTool>
      <FindTool
        title="Regular expression"
        active={!!options.regex}
        onClick={() => onChange({ regex: !options.regex })}
      >
        <Regex size={15} />
      </FindTool>
    </>
  );
}

export default function FindBar({
  editor,
  source,
  usingSource,
  text,
  inScroll,
  request,
  onClose,
  onReplaceInFiles,
  leaving,
  paused,
}: {
  editor: Editor | null;
  source: SourceHandle | null;
  usingSource: boolean;
  /** The document's Markdown; counts refresh when it changes. */
  text: string;
  /** A Scroll is open: `editor` is its editor, and Find goes through every
   *  file in it. */
  inScroll?: boolean;
  /** Each new request focuses the bar; `replace` also shows Replace.
   *  A `quiet` one (find shown again as focus mode ends) leaves the focus
   *  where it is. */
  request: { replace: boolean; n: number; quiet?: boolean };
  onClose(): void;
  onReplaceInFiles(options: ReplaceOptions): void;
  /** Closed, and sliding out: its marks go at once, and it can't be used. */
  leaving?: boolean;
  /** Stays in view but can't be used, such as while a version is shown in
   *  place of the text it searches. */
  paused?: boolean;
}) {
  const target = usingSource
    ? source && sourceTarget(source)
    : editor && !editor.isDestroyed
      ? visualTarget(editor)
      : null;
  const targetRef = useRef(target);
  targetRef.current = target;
  // Opened before this was loaded (find.tsx): what stands in its field since
  // then, and where the caret is, if the writer is still there.
  const [early] = useState(() => {
    const selected = target?.selection().text ?? "";
    // A short selection on one line is what the writer wants to find.
    if (selected && selected.length <= 100 && !/[\r\n]/.test(selected))
      remembered = {
        ...remembered,
        query: remembered.regex
          ? selected.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")
          : selected,
      };
    const { field, touched } = standIn;
    return {
      waited: !!field,
      // Something else took the focus, and it was just about to take it back.
      unfocused: standIn.opening && field !== document.activeElement,
      n: request.n,
      typed: field && touched ? field.value : null,
      // The field that has the focus when it opens.
      toReplace: request.replace && !!remembered.query,
      caret: field &&
        field === document.activeElement && {
          start: field.selectionStart,
          end: field.selectionEnd,
          direction: field.selectionDirection ?? undefined,
        },
    };
  });
  const { waited } = early;
  const [options, setOptions] = useState<ReplaceOptions>(() =>
    early.typed === null
      ? remembered
      : {
          ...remembered,
          [early.toReplace ? "replacement" : "query"]: early.typed,
        },
  );
  const [showReplace, setShowReplace] = useState(request.replace);
  const replaceKeys = useShortcutLabel("replace");
  const [count, setCount] = useState(0);
  const [index, setIndex] = useState(0);
  const indexRef = useRef(index);
  indexRef.current = index;
  const [notice, setNotice] = useState("");
  const matches = useRef<TextMatch[]>([]);
  const findInput = useRef<HTMLInputElement>(null);
  // Beside version history, the panel moves down by the bar's height; it is
  // set before the first paint so both arrive in place at once.
  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const bar = form.current;
    const column = bar?.parentElement;
    if (!bar || !column) return;
    const measure = () =>
      column.style.setProperty("--find-bar-height", `${bar.offsetHeight}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      column.style.removeProperty("--find-bar-height");
    };
  }, []);
  const replaceInput = useRef<HTMLInputElement>(null);
  const pattern = findPattern(options);
  const invalid = typeof pattern === "string" ? pattern : "";

  useEffect(() => {
    remembered = options;
  }, [options]);
  // The field it waited with is gone: no letter may fall in between.
  useLayoutEffect(() => {
    const { caret, typed, toReplace } = early;
    if (!caret) return;
    const input = toReplace ? replaceInput.current : findInput.current;
    input?.focus();
    if (typed === null) input?.select();
    else input?.setSelectionRange(caret.start, caret.end, caret.direction);
  }, []);
  useEffect(() => {
    // Find is only Find, even when Replace was showing; what was typed in
    // it is kept.
    setShowReplace(request.replace);
    if (request.quiet) return;
    if (waited && !early.unfocused && request.n === early.n) return;
    // After the bar renders: Replace when asked for, else Find.
    const timer = setTimeout(() => {
      const input =
        request.replace && options.query
          ? replaceInput.current
          : findInput.current;
      input?.focus();
      input?.select();
    }, 0);
    return () => clearTimeout(timer);
  }, [request.n]);

  /** Recounts; `from` picks the first match at or after that position. */
  // Timers and effects from earlier renders read the newest search.
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const leavingRef = useRef(leaving);
  leavingRef.current = leaving;
  function refresh(from?: number) {
    const current = targetRef.current;
    if (leavingRef.current) return;
    const p = findPattern(optionsRef.current);
    if (!current || !p || typeof p === "string") {
      matches.current = [];
      current?.mark([]);
      setCount(0);
      setIndex(0);
      return;
    }
    const list = current.matches(p);
    matches.current = list;
    setCount(list.length);
    if (from === undefined) {
      const kept = Math.min(indexRef.current, Math.max(0, list.length - 1));
      setIndex(kept);
      current.mark(list, kept);
      return;
    }
    let next = list.findIndex((m) => m.from >= from);
    if (next < 0) next = 0;
    setIndex(next);
    current.mark(list, next);
    if (list[next]) current.select(list[next]);
  }
  // A new search starts from the caret; edits only recount.
  useEffect(() => {
    refresh(targetRef.current?.selection().from ?? 0);
  }, [options.query, options.matchCase, options.wholeWord, options.regex]);
  // While the writer types, recount once they pause.
  useEffect(() => {
    const timer = setTimeout(() => refresh(), 150);
    return () => clearTimeout(timer);
  }, [text]);
  // A new editor (another view, or one that just loaded) is searched and
  // marked again; marks go when the bar closes or the editor changes.
  const handle = usingSource ? source : editor;
  useEffect(() => {
    if (!target) return;
    refresh();
    const current = target;
    return () => {
      try {
        current.mark([]);
        if (!usingSource && editor && !editor.isDestroyed)
          editor.unregisterPlugin(marksKey);
      } catch {
        /* That editor is already gone, and its marks with it. */
      }
    };
  }, [handle]);
  // Closing takes the marks away at once, not when the bar has slid out;
  // opening again before then puts them back.
  const wasLeaving = useRef(leaving);
  useEffect(() => {
    if (leaving) targetRef.current?.mark([]);
    else if (wasLeaving.current) refresh();
    wasLeaving.current = leaving;
  }, [leaving]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  // The count waits for a pause in typing, so its positions can be older
  // than the text: each of these first finds the matches again.
  function go(step: number) {
    refresh();
    const list = matches.current;
    if (!list.length || !target) return;
    const at = Math.min(index, list.length - 1);
    const next = (((at + step) % list.length) + list.length) % list.length;
    setIndex(next);
    target.mark(list, next);
    target.select(list[next]);
  }
  function replaceOne() {
    refresh();
    const list = matches.current;
    const match = list[Math.min(index, list.length - 1)];
    if (!target || !match) return;
    // A first press on a match that is not selected yet only shows it.
    const selected = target.selection();
    if (selected.from !== match.from || selected.to !== match.to) {
      target.select(match);
      return;
    }
    const inserted = replacementFor(
      match,
      selected.text,
      options.replacement,
      options.regex,
    ).length;
    target.replace([match], options.replacement, !!options.regex);
    refresh(match.from + inserted);
  }
  function replaceAll() {
    refresh();
    const list = matches.current;
    if (!target || !list.length) return;
    target.replace(list, options.replacement, !!options.regex);
    setNotice(
      list.length === 1
        ? "Replaced 1 match"
        : `Replaced ${list.length} matches`,
    );
    refresh();
  }
  const update = (next: Partial<ReplaceOptions>) =>
    setOptions((o) => ({ ...o, ...next }));

  const status = invalid
    ? invalid
    : notice
      ? notice
      : options.query
        ? `${count ? index + 1 : 0} of ${count}`
        : "";
  return (
    <form
      ref={form}
      className={cn(
        "document-find",
        showReplace && "replacing",
        leaving && "leaving",
        paused && "paused",
      )}
      // It slid in already, with the field it waited with.
      style={waited && !leaving ? { animation: "none" } : undefined}
      inert={leaving || paused || undefined}
      aria-label="Find and replace"
      // On phones pressing a button leaves the focus in the field, so the
      // keyboard stays up and the panel doesn't move from under the finger.
      onMouseDown={(event) => {
        if (onPhone() && (event.target as Element).closest("button"))
          event.preventDefault();
      }}
      onSubmit={(event) => event.preventDefault()}
    >
      <div className="find-row">
        <Input
          ref={findInput}
          {...findField(inScroll)}
          aria-invalid={!!invalid || undefined}
          value={options.query}
          onChange={(e) => update({ query: e.target.value })}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            go(e.shiftKey ? -1 : 1);
          }}
        />
        <span role="status" className={cn("find-status", invalid && "invalid")}>
          {status}
        </span>
        <div className="find-steps">
          <FindTool
            title="Previous match"
            className={stepClass}
            disabled={!count}
            onClick={() => go(-1)}
          >
            <ChevronUp size={15} />
          </FindTool>
          <FindTool
            title="Next match"
            className={stepClass}
            disabled={!count}
            onClick={() => go(1)}
          >
            <ChevronDown size={15} />
          </FindTool>
        </div>
        {/* A close button needs no tooltip. */}
        <FindTool
          title="Close find"
          bare
          className="find-close"
          onClick={onClose}
        >
          <X size={15} />
        </FindTool>
      </div>
      {showReplace && (
        <div className="find-replace">
          <div className="find-row">
            <Input
              ref={replaceInput}
              className="h-7 rounded-none border-0 bg-transparent px-1 shadow-none focus-visible:ring-0 dark:bg-transparent"
              aria-label="Replace with"
              placeholder="Replace with…"
              value={options.replacement}
              spellCheck={false}
              onChange={(e) => update({ replacement: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (e.ctrlKey || e.metaKey) replaceAll();
                else replaceOne();
              }}
            />
          </div>
          <div className="find-row find-actions">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="find-in-files"
              onClick={() => onReplaceInFiles(options)}
            >
              In all files
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!count}
              onClick={replaceOne}
            >
              Replace
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!count}
              onClick={replaceAll}
            >
              Replace all
            </Button>
          </div>
        </div>
      )}
      <div className="find-row find-options">
        <FindToggles options={options} onChange={update} />
        {/* A text button needs no tooltip. */}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="find-show-replace"
          aria-label={
            showReplace ? "Hide replace" : withShortcut("Replace", replaceKeys)
          }
          aria-expanded={showReplace}
          onClick={() => {
            setShowReplace((v) => !v);
            if (!showReplace) setTimeout(() => replaceInput.current?.focus());
          }}
        >
          {showReplace ? "Hide replace" : "Replace"}
        </Button>
      </div>
    </form>
  );
}
