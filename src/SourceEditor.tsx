import { useEffect, useLayoutEffect, useRef } from "react";
import {
  Compartment,
  EditorSelection,
  EditorState,
  StateEffect,
  type ChangeSpec,
  type Extension,
  StateField,
} from "@codemirror/state";
import {
  EditorView,
  keymap,
  Decoration,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import {
  history,
  historyKeymap,
  insertBlankLine,
  isolateHistory,
  redo as redoCommand,
  redoDepth,
  standardKeymap,
  undo as undoCommand,
  undoDepth,
} from "@codemirror/commands";
import { markdown as markdownLanguage } from "@codemirror/lang-markdown";
import { parseSourceBlocks } from "./sourceModel";
import { useTypingPause, type HoldTyping } from "./ui/typingPause";
import { linkAtPosition } from "./documentLinks";
import { findInSource, replacementFor, type TextMatch } from "./replace";
import type { Block, Comment } from "./types";
import { flagged } from "./flagged";
import { sourceFocus } from "./sourceFocus";

// Soft marks on every match while the find bar is open.
const setFindMarks = StateEffect.define<{
  matches: readonly TextMatch[];
  current: number;
}>();
const findMark = Decoration.mark({ class: "find-match" });
const currentMark = Decoration.mark({ class: "find-match current" });
const findMarks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const effect of tr.effects)
      if (effect.is(setFindMarks))
        value = Decoration.set(
          effect.value.matches.map((m, i) =>
            (i === effect.value.current ? currentMark : findMark).range(
              m.from,
              m.to,
            ),
          ),
          true,
        );
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export type SourceHandle = {
  /** The editor itself, for what works in its text (ui/dictationSource.ts). */
  view: EditorView;
  /** In a Scroll, the file a place is in, and where its text starts and
   *  ends. */
  fileAt?(place: number): { id: string; from: number; to: number } | null;
  getMarkdown(): string;
  focus(): void;
  /** Where the caret's line is on screen. */
  caret(): { top: number; bottom: number } | null;
  getBlocks(): Block[];
  getSelectedBlocks(): Block[];
  jump(id: string): void;
  showBlock(id: string): void;
  insertLink(label: string, href: string): void;
  /** Matches in the text the writer reads (see replace.ts). */
  findMatches(pattern: RegExp): TextMatch[];
  getSelection(): { from: number; to: number };
  /** Whether the source has the focus. */
  hasFocus(): boolean;
  /** The screen top of the line holding `from` and the bottom of the line
   *  holding `to`, also for lines not drawn yet (estimated). */
  lines(from: number, to: number): { top: number; bottom: number };
  /** Makes these changes (sorted, positions in the text now) as one undo
   *  step, as the writer's own edit. */
  applyChanges(changes: readonly ChangeSpec[]): void;
  /**
   * Marks these matches softly, the `current` one more strongly; an empty
   * list clears the marks.
   */
  markMatches(matches: readonly TextMatch[], current?: number): void;
  /** Selects a range and scrolls it into view, keeping focus where it is. */
  select(from: number, to: number): void;
  /** Replaces matches as one undo step; selects `select` afterwards. */
  replaceMatches(
    matches: readonly TextMatch[],
    replacement: string,
    regex: boolean,
  ): void;
  replaceBlock(id: string, before: string, after: string): void;
  undo(): void;
  redo(): void;
  /** Undo starts afresh: nothing before now can be taken back. */
  forgetUndo(): void;
  canUndo(): boolean;
  canRedo(): boolean;
  moveSection(id: string, direction: -1 | 1): void;
};
type Props = {
  markdown: string;
  anchors?: Block[];
  activeBlock?: string;
  showFocus?: boolean;
  comments?: Comment[];
  onOpenComment?: (id: string) => void;
  onOpenLink?: (href: string) => void;
  onReady(handle: SourceHandle): void;
  /** The text as the source opens, and then the writer's edits, told once
   *  the writer pauses (`hold`). `byWriter`: the writer caused it; opening
   *  the source is not. */
  onChange(markdown: string, blocks: Block[], byWriter: boolean): void;
  /** Holds the writer's edits until they are told (the session's `hold`). */
  hold?: HoldTyping;
  /** Whether each edit is to be told at once, not after a pause. */
  urgent?: () => boolean;
  onSelection(id: string, quote: string): void;
  /** Fades every paragraph but the one with the caret (hyper focus, in focus mode). */
  fade?: boolean;
  /** More of the editor's own setup, fixed for its life: a Scroll's file
   *  boundaries (ui/ScrollSource.tsx). */
  extensions?: Extension[];
};

export default function SourceEditor(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const editorView = useRef<EditorView | null>(null);
  const focusOptions = useRef(new Compartment());
  const undoHistory = useRef(new Compartment());
  const callbacks = useRef(props);
  callbacks.current = props;
  // Reading and parsing a long text is the costliest part of a keystroke:
  // done once the writer pauses, or when the app asks for the text first.
  const tell = useRef(() => {});
  const typing = useTypingPause(
    () => tell.current(),
    props.hold,
    () => !!callbacks.current.urgent?.(),
  );
  // Words still being heard are the text's before it leaves the page, as in
  // the usual page.
  useLayoutEffect(() => () => flagged.dictation?.finishDictating(), []);
  useEffect(() => {
    if (!container.current) return;
    let blocks = parseSourceBlocks(
      callbacks.current.markdown,
      callbacks.current.anchors,
    );
    // Preserve identities when undo restores blocks that were previously removed.
    const versions = new Map<string, Block[]>();
    versions.set(callbacks.current.markdown, blocks);
    // While typing waits, the blocks last parsed, only moved along by the
    // edits since: enough to tell which block the caret is in.
    let placed: Block[] | null = null;
    /** The blocks of the text as it is now, parsed if typing changed it. */
    const current = () => {
      if (placed) {
        const value = view.state.sliceDoc();
        blocks = versions.get(value) ?? parseSourceBlocks(value, blocks);
        versions.set(value, blocks);
        if (versions.size > 100) versions.delete(versions.keys().next().value!);
        placed = null;
      }
      return blocks;
    };
    tell.current = () => {
      const list = current();
      callbacks.current.onChange(
        view.state.sliceDoc(),
        list.map((b) => ({ ...b })),
        true,
      );
      // The caret's block, as the parsed blocks have it.
      emitSelection(view);
    };
    const at = (pos: number) => {
      const list = placed ?? blocks;
      return (
        list.find((b) => pos >= b.pos && pos < b.pos + b.size) ??
        list[list.length - 1]
      );
    };
    const emitSelection = (view: EditorView) => {
      const { from, to } = view.state.selection.main;
      callbacks.current.onSelection(
        at(from)?.id ?? "",
        view.state.sliceDoc(from, to),
      );
    };
    const decorationsFor = (view: EditorView) => {
      if (!callbacks.current.showFocus) return Decoration.none;
      const currentBlocks = parseSourceBlocks(view.state.sliceDoc(), blocks);
      const ranges = [];
      for (const block of currentBlocks) {
        const end = block.pos + block.text.trimEnd().length;
        if (
          callbacks.current.showFocus &&
          callbacks.current.activeBlock === block.id &&
          end > block.pos
        )
          ranges.push(
            Decoration.mark({ class: "active-source-paragraph" }).range(
              block.pos,
              end,
            ),
          );
      }
      return Decoration.set(ranges, true);
    };
    const view = new EditorView({
      parent: container.current,
      state: EditorState.create({
        doc: callbacks.current.markdown,
        extensions: [
          // Explicit LF splitting retains every CR in CodeMirror's document.
          EditorState.lineSeparator.of("\n"),
          EditorState.allowMultipleSelections.of(false),
          callbacks.current.extensions ?? [],
          undoHistory.current.of(history()),
          findMarks,
          keymap.of([
            {
              key: "Mod-Enter",
              run: (view) => {
                const href = linkAtPosition(
                  view.state.sliceDoc(),
                  view.state.selection.main.head,
                );
                if (!href) return false;
                callbacks.current.onOpenLink?.(href);
                return true;
              },
            },
            // Bold, italic and underline do nothing in Markdown. Taken, so
            // that the browser does nothing of its own with them either.
            ...["Mod-b", "Mod-i", "Mod-u"].map((key) => ({
              key,
              run: () => true,
            })),
            { key: "Mod-Enter", run: insertBlankLine },
            // The keys every text field has. CodeMirror's defaultKeymap adds
            // a programmer's: ⌥⇧↓ copies the line, where on a Mac it selects.
            ...historyKeymap.filter((k) => !/-u$/.test(k.key ?? "")),
            ...standardKeymap,
          ]),
          EditorView.domEventHandlers({
            blur() {
              typing.flush();
              return false;
            },
            click(event, view) {
              if (!event.metaKey && !event.ctrlKey) return false;
              const pos = view.posAtCoords({
                x: event.clientX,
                y: event.clientY,
              });
              const href =
                pos === null
                  ? null
                  : linkAtPosition(view.state.sliceDoc(), pos);
              if (!href) return false;
              event.preventDefault();
              callbacks.current.onOpenLink?.(href);
              return true;
            },
          }),
          markdownLanguage(),
          EditorView.lineWrapping,
          focusOptions.current.of(sourceFocus(!!callbacks.current.fade)),
          ViewPlugin.fromClass(
            class {
              decorations: DecorationSet;
              constructor(view: EditorView) {
                this.decorations = decorationsFor(view);
              }
              update(update: { view: EditorView }) {
                this.decorations = decorationsFor(update.view);
              }
            },
            { decorations: (plugin) => plugin.decorations },
          ),
          EditorView.contentAttributes.of({
            "aria-label": "Markdown source editor",
            "aria-multiline": "true",
            spellcheck: "false",
          }),
          EditorView.theme({
            "&": {
              backgroundColor: "transparent",
              color: "inherit",
              minHeight: "420px",
              fontSize: "inherit",
            },
            ".cm-scroller": {
              fontFamily: "var(--font-source)",
              lineHeight: "1.75",
              overflow: "visible",
            },
            ".cm-content": {
              padding: "18px 0",
              minHeight: "420px",
              caretColor: "currentColor",
            },
            ".cm-line": { padding: "0" },
            "&.cm-focused": { outline: "none" },
            ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
              backgroundColor: "var(--selection)",
            },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              placed = (placed ?? blocks).map((b) => {
                const pos = update.changes.mapPos(b.pos, -1);
                const end = update.changes.mapPos(b.pos + b.size, -1);
                return { ...b, pos, size: end - pos };
              });
              typing.changed();
            }
            if (update.docChanged || update.selectionSet)
              emitSelection(update.view);
          }),
        ],
      }),
    });
    editorView.current = view;
    const replace = (
      from: number,
      to: number,
      insert: string,
      anchor?: number,
      head?: number,
    ) => {
      view.dispatch({
        changes: { from, to, insert },
        ...(anchor === undefined
          ? {}
          : { selection: EditorSelection.single(anchor, head ?? anchor) }),
        annotations: isolateHistory.of("full"),
        userEvent: "input.format",
        scrollIntoView: true,
      });
      view.focus();
    };
    const handle: SourceHandle = {
      view,
      getMarkdown: () => view.state.sliceDoc(),
      focus: () => view.focus(),
      caret: () => view.coordsAtPos(view.state.selection.main.head),
      getSelection: () => {
        const { from, to } = view.state.selection.main;
        return { from, to };
      },
      hasFocus: () => view.hasFocus,
      lines: (from, to) => {
        const size = view.state.doc.length;
        const top = view.lineBlockAt(Math.min(from, size)).top;
        const bottom = view.lineBlockAt(Math.min(to, size)).bottom;
        return {
          top: view.documentTop + top,
          bottom: view.documentTop + bottom,
        };
      },
      applyChanges: (changes) =>
        view.dispatch({
          changes: [...changes],
          annotations: isolateHistory.of("full"),
          userEvent: "input.proofread",
        }),
      markMatches: (matches, current = -1) =>
        view.dispatch({ effects: setFindMarks.of({ matches, current }) }),
      findMatches: (pattern) => findInSource(view.state.sliceDoc(), pattern),
      select: (from, to) =>
        view.dispatch({
          selection: { anchor: from, head: to },
          effects: EditorView.scrollIntoView(from, { y: "center" }),
        }),
      replaceMatches: (matches, replacement, regex) => {
        if (!matches.length) return;
        // The source view shows Markdown, so the replacement goes in as typed.
        const changes = matches.map((m) => ({
          from: m.from,
          to: m.to,
          insert: replacementFor(
            m,
            view.state.sliceDoc(m.from, m.to),
            replacement,
            regex,
          ),
        }));
        const last = changes.at(-1)!;
        view.dispatch({
          changes,
          selection: EditorSelection.cursor(
            view.state.changes(changes).mapPos(last.to, 1),
          ),
          annotations: isolateHistory.of("full"),
          userEvent: "input.replace",
        });
      },
      getBlocks: () => current().map((b) => ({ ...b })),
      getSelectedBlocks: () => {
        const { from, to } = view.state.selection.main;
        if (from === to) return [];
        return current()
          .filter((b) => b.pos < to && b.pos + b.size > from)
          .map((b) => ({
            ...b,
            editableFrom: Math.max(0, from - b.pos),
            editableTo: Math.min(b.size, to - b.pos),
          }));
      },
      insertLink: (label, href) => {
        const { from, to } = view.state.selection.main;
        const chosen = label || view.state.sliceDoc(from, to) || href;
        const text = `[${chosen.replace(/([\\\[\]])/g, "\\$1")}](${href})`;
        replace(from, to, text, from + text.length);
      },
      showBlock: (id) => {
        const block = current().find((b) => b.id === id);
        if (block)
          view.dispatch({
            effects: EditorView.scrollIntoView(block.pos, { y: "center" }),
          });
      },
      jump: (id) => {
        const block = current().find((b) => b.id === id);
        if (!block) return;
        view.dispatch({
          selection: { anchor: block.pos },
          effects: EditorView.scrollIntoView(block.pos, { y: "center" }),
        });
        view.focus();
      },
      replaceBlock: (id, before, after) => {
        const block = current().find((b) => b.id === id);
        if (
          !block ||
          block.text !== before ||
          view.state.sliceDoc(block.pos, block.pos + block.size) !== before
        )
          throw new Error(
            "This source block has changed. Generate a new suggestion before applying it.",
          );
        replace(
          block.pos,
          block.pos + block.size,
          after,
          block.pos + after.length,
        );
      },
      undo: () => {
        undoCommand(view);
        view.focus();
      },
      // Without it and with it again: it comes back empty.
      forgetUndo: () => {
        for (const extension of [[], history()])
          view.dispatch({
            effects: undoHistory.current.reconfigure(extension),
          });
      },
      redo: () => {
        redoCommand(view);
        view.focus();
      },
      canUndo: () => undoDepth(view.state) > 0,
      canRedo: () => redoDepth(view.state) > 0,
      moveSection: (id, direction) => {
        const blocks = current();
        const index = blocks.findIndex((b) => b.id === id);
        if (index < 0) return;
        const block = blocks[index];
        const sectionEnd = (start: number) => {
          if (blocks[start].type !== "heading") return start + 1;
          let end = start + 1;
          while (
            end < blocks.length &&
            !(
              blocks[end].type === "heading" &&
              (blocks[end].level ?? 1) <= (blocks[start].level ?? 1)
            )
          )
            end++;
          return end;
        };
        let peer = index + direction;
        if (block.type === "heading") {
          while (peer >= 0 && peer < blocks.length) {
            if (blocks[peer].type === "heading") {
              if ((blocks[peer].level ?? 1) < (block.level ?? 1)) return;
              if (blocks[peer].level === block.level) break;
            }
            peer += direction;
          }
        }
        if (peer < 0 || peer >= blocks.length) return;
        if (block.type !== "heading" && blocks[peer].type === "heading") return;
        const end = sectionEnd(index),
          otherEnd = sectionEnd(peer);
        const low = Math.min(index, peer),
          high = direction < 0 ? end : otherEnd;
        const from = blocks[low].pos,
          to = high < blocks.length ? blocks[high].pos : view.state.doc.length;
        const boundary =
          direction < 0
            ? block.pos
            : (blocks[end]?.pos ?? view.state.doc.length);
        let before = view.state.sliceDoc(from, boundary),
          after = view.state.sliceDoc(boundary, to);
        // An unterminated final line needs the existing inter-section separator
        // at its new boundary. Relocate that separator instead of inserting or
        // dropping characters (the document's original EOF remains unchanged).
        if (!/[\r\n]$/.test(after) && !/^[\r\n]/.test(before)) {
          const separator = before.match(
            /(?:\r\n|\n|\r)(?:[ \t]*(?:\r\n|\n|\r))*[ \t]*$/,
          )?.[0];
          if (separator) {
            before = before.slice(0, -separator.length);
            after += separator;
          }
        }
        const nextMarkdown =
          view.state.sliceDoc(0, from) +
          after +
          before +
          view.state.sliceDoc(to);
        const reordered =
          direction < 0
            ? [
                ...blocks.slice(0, peer),
                ...blocks.slice(index, end),
                ...blocks.slice(peer, index),
                ...blocks.slice(end),
              ]
            : [
                ...blocks.slice(0, index),
                ...blocks.slice(end, otherEnd),
                ...blocks.slice(index, end),
                ...blocks.slice(otherEnd),
              ];
        const nextBlocks = parseSourceBlocks(nextMarkdown, blocks);
        if (
          nextBlocks.length === reordered.length &&
          nextBlocks.every(
            (b, i) =>
              b.type === reordered[i].type &&
              b.text.trimEnd() === reordered[i].text.trimEnd(),
          )
        ) {
          nextBlocks.forEach((b, i) => {
            b.id = reordered[i].id;
          });
          versions.set(nextMarkdown, nextBlocks);
        }
        const newPosition = direction < 0 ? from : from + after.length;
        replace(from, to, after + before, newPosition);
        handle.jump(id);
      },
    };
    callbacks.current.onReady(handle);
    callbacks.current.onChange(
      view.state.sliceDoc(),
      blocks.map((b) => ({ ...b })),
      false,
    );
    emitSelection(view);
    return () => {
      // Typing still waiting is told while the text is still there.
      typing.flush();
      editorView.current = null;
      view.destroy();
    };
    // The parent keys the component when a different document/version loads.
    // Normal controlled rerenders must never replace the editor's document.
  }, []);
  useEffect(() => {
    editorView.current?.dispatch({});
  }, [props.comments, props.activeBlock, props.showFocus]);
  useEffect(() => {
    editorView.current?.dispatch({
      effects: focusOptions.current.reconfigure(sourceFocus(!!props.fade)),
    });
  }, [props.fade]);
  return <div ref={container} className="source-editor" />;
}
