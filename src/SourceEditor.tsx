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
  defaultKeymap,
  history,
  historyKeymap,
  isolateHistory,
  redo as redoCommand,
  redoDepth,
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
import { linesAreList, type ListKind } from "./core/lists";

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

export type SourceFormat =
  | "bold"
  | "italic"
  | "strike"
  | "heading"
  | "paragraph"
  | "bulletList"
  | "orderedList"
  | "blockquote"
  | "codeBlock";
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
  /** Whether every selected line with text is already that kind of list. */
  isList(kind: ListKind): boolean;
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
  format(command: SourceFormat, level?: number): void;
  formatBlock(id: string, command: SourceFormat, level?: number): void;
  undo(): void;
  redo(): void;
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
          history(),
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
            ...historyKeymap,
            ...defaultKeymap,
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
    const lineRange = () => {
      const { from, to } = view.state.selection.main;
      const first = view.state.doc.lineAt(from);
      const last = view.state.doc.lineAt(
        to > from && view.state.doc.lineAt(to).from === to ? to - 1 : to,
      );
      // CR is data in this model; leave a CRLF line's CR with its LF.
      const end =
        last.to > last.from &&
        view.state.sliceDoc(last.to - 1, last.to) === "\r"
          ? last.to - 1
          : last.to;
      return { from: first.from, to: end };
    };
    const preferredEol = () =>
      view.state.sliceDoc().match(/\r\n|\n|\r/)?.[0] ?? "\n";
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
      isList: (kind) => {
        const { from, to } = view.state.selection.main;
        return linesAreList(view.state.doc.toString(), from, to, kind);
      },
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
      format: (command, level = 2) => {
        const selection = view.state.selection.main;
        if (
          command === "bold" ||
          command === "italic" ||
          command === "strike"
        ) {
          const marker =
            command === "bold" ? "**" : command === "italic" ? "*" : "~~";
          let { from, to } = selection;
          const selected = view.state.sliceDoc(from, to);
          if (
            selected.length >= marker.length * 2 &&
            selected.startsWith(marker) &&
            selected.endsWith(marker)
          ) {
            const inner = selected.slice(marker.length, -marker.length);
            replace(from, to, inner, from, from + inner.length);
          } else if (
            from >= marker.length &&
            view.state.sliceDoc(from - marker.length, from) === marker &&
            view.state.sliceDoc(to, to + marker.length) === marker
          ) {
            replace(
              from - marker.length,
              to + marker.length,
              selected,
              from - marker.length,
              to - marker.length,
            );
          } else {
            const leading = selected.match(/^\s*/)?.[0].length ?? 0;
            const trailing = selected.trim()
              ? (selected.match(/\s*$/)?.[0].length ?? 0)
              : 0;
            from += leading;
            to = Math.max(from, to - trailing);
            const inner = view.state.sliceDoc(from, to);
            replace(
              from,
              to,
              marker + inner + marker,
              from + marker.length,
              to + marker.length,
            );
          }
          return;
        }
        let range = lineRange();
        if (command === "codeBlock") {
          const block = at(selection.from);
          if (
            block?.type === "codeBlock" &&
            selection.to <= block.pos + block.size
          ) {
            const match =
              /^( {0,3})(`{3,}|~{3,})[^\r\n]*(\r\n|\n|\r)([\s\S]*?)(?:\r\n|\n|\r) {0,3}(`{3,}|~{3,})[ \t]*((?:\r\n|\n|\r)*)$/.exec(
                block.text,
              );
            if (
              match &&
              match[2][0] === match[5][0] &&
              match[5].length >= match[2].length
            ) {
              const insert = match[4] + match[6];
              replace(
                block.pos,
                block.pos + block.size,
                insert,
                block.pos,
                block.pos + match[4].length,
              );
              return;
            }
          }
          const inner = view.state.sliceDoc(range.from, range.to);
          const longest = Math.max(
            2,
            ...(inner.match(/`+/g) ?? []).map((s) => s.length),
          );
          const fence = "`".repeat(longest + 1),
            eol = preferredEol();
          replace(
            range.from,
            range.to,
            fence + eol + inner + eol + fence,
            range.from + fence.length + eol.length,
            range.from + fence.length + eol.length + inner.length,
          );
          return;
        }
        // A Setext heading's underline belongs to the heading, so converting
        // it removes that syntax together with the heading's text line.
        const block = at(selection.from);
        if (
          (command === "heading" || command === "paragraph") &&
          block?.type === "heading" &&
          selection.to <= block.pos + block.size
        ) {
          const setext =
            /^([^\r\n]+)(\r\n|\n|\r) {0,3}(?:=+|-+)[ \t]*((?:\r\n|\n|\r)*)$/.exec(
              block.text,
            );
          if (setext) {
            const prefix =
              command === "heading"
                ? "#".repeat(Math.max(1, Math.min(6, Math.trunc(level) || 2))) +
                  " "
                : "";
            replace(
              block.pos,
              block.pos + block.size,
              prefix + setext[1] + setext[3],
              block.pos + prefix.length,
              block.pos + prefix.length + setext[1].length,
            );
            return;
          }
        }
        const raw = view.state.sliceDoc(range.from, range.to);
        const lines = raw.split(/(\r\n|\n|\r)/);
        const textLines = lines
          .filter((_, i) => i % 2 === 0)
          .filter((s) => s.trim());
        const target =
          command === "bulletList"
            ? /^( {0,3})[-+*][ \t]+/
            : command === "orderedList"
              ? /^( {0,3})\d+[.)][ \t]+/
              : command === "blockquote"
                ? /^( {0,3})>[ \t]?/
                : undefined;
        const remove =
          !!target &&
          textLines.length > 0 &&
          textLines.every((line) => target.test(line));
        let number = 0;
        const next = lines
          .map((line, i) => {
            if (i % 2 || (!line.trim() && textLines.length)) return line;
            if (target && remove) return line.replace(target, "$1");
            if (command === "blockquote")
              return line.replace(/^( {0,3})/, "$1> ");
            if (command === "heading")
              return line.replace(
                /^( {0,3})(?:#{1,6}(?:[ \t]+|$))?/,
                `$1${"#".repeat(Math.max(1, Math.min(6, Math.trunc(level) || 2)))} `,
              );
            if (command === "paragraph")
              return line.replace(
                /^( {0,3})(?:(?:#{1,6}|[-+*]|\d+[.)])[ \t]+|>[ \t]?)/,
                "$1",
              );
            const plain = line.replace(
              /^( {0,3})(?:[-+*]|\d+[.)])[ \t]+/,
              "$1",
            );
            return plain.replace(
              /^( {0,3})/,
              `$1${command === "orderedList" ? `${++number}. ` : "- "}`,
            );
          })
          .join("");
        replace(
          range.from,
          range.to,
          next,
          range.from,
          range.from + next.length,
        );
      },
      formatBlock: (id, command, level) => {
        const block = current().find((b) => b.id === id);
        if (!block) throw new Error("This source block no longer exists.");
        view.dispatch({
          selection: EditorSelection.single(
            block.pos,
            block.pos + block.text.trimEnd().length,
          ),
        });
        handle.format(command, level);
      },
      undo: () => {
        undoCommand(view);
        view.focus();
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
