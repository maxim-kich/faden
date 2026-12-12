// Moving between the files of an open Scroll: the rail's arrows to the
// previous and next file, and their keys. The rules are in
// core/scrollFiles.ts.
import type { RefObject } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import type { Node as PMNode } from "@tiptap/pm/model";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import SectionNav, { scrollToSection } from "../SectionNav";
import { fileCaret } from "./scrollCaret";
import {
  SCROLL_FILE,
  fileIndexAt,
  scrollLabel,
  stepFile,
  type FileStart,
} from "../core/scrollFiles";

/** Where each file of the Scroll starts, in order. */
function fileStarts(doc: PMNode): FileStart[] {
  const starts: FileStart[] = [];
  doc.forEach((line, at) => {
    if (line.type.name === SCROLL_FILE)
      starts.push({ id: String(line.attrs.docId), at });
  });
  return starts;
}

/** Puts the caret at the start of a file's text and scrolls to its name. */
function goTo(
  editor: Editor,
  scroller: HTMLElement | null,
  file: FileStart,
): void {
  const { view } = editor;
  const caret = fileCaret(view.state.doc, file.at);
  if (!caret) return;
  view.dispatch(view.state.tr.setSelection(caret));
  view.focus();
  const dom = view.nodeDOM(file.at);
  if (dom instanceof HTMLElement && scroller) scrollToSection(scroller, dom);
}

/** Goes to the file before (-1) or after (1) the caret's; false at an end. */
export function stepScroll(
  editor: Editor | null,
  scroller: HTMLElement | null,
  step: -1 | 1,
): boolean {
  if (!editor || editor.isDestroyed) return false;
  const { doc, selection } = editor.state;
  const file = stepFile(fileStarts(doc), selection.head, step);
  if (file) goTo(editor, scroller, file);
  return !!file;
}

/** The name line of the file whose line starts at `at`: its path inside
 *  the Scroll. */
const titleAt = (doc: PMNode, at: number) => {
  const title = doc.nodeAt(at)?.firstChild;
  return title
    ? scrollLabel(String(title.attrs.title), String(title.attrs.folder ?? ""))
    : "";
};

/** Where the caret is among the files: where its file's line starts and
 *  ends, the names of the files before and after it ("" at an end), and
 *  how many files there are. */
function caretFile(editor: Editor) {
  const none = { from: 0, to: 0, before: "", after: "" };
  if (editor.isDestroyed) return { ...none, files: 0 };
  const { doc } = editor.state;
  const starts = fileStarts(doc);
  const index = fileIndexAt(starts, editor.state.selection.head);
  const file = starts[index];
  const before = starts[index - 1],
    after = starts[index + 1];
  return {
    from: file?.at ?? 0,
    to: file ? file.at + (doc.nodeAt(file.at)?.nodeSize ?? 0) : 0,
    before: before ? titleAt(doc, before.at) : "",
    after: after ? titleAt(doc, after.at) : "",
    files: starts.length,
  };
}

/** An arrow named after the file it goes to; at an end, disabled. */
function Arrow({
  file,
  onClick,
  down,
}: {
  file: string;
  onClick: () => void;
  down?: boolean;
}) {
  const Icon = down ? ChevronDown : ChevronUp;
  const label = file || (down ? "No next file" : "No previous file");
  return (
    <Tooltip delayDuration={0}>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="section-arrow"
          aria-label={label}
          disabled={!file}
          // Keep the caret in the text until the click lands.
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClick}
        >
          <Icon className="size-4" aria-hidden />
        </Button>
      </TooltipTrigger>
      {/* As far from the button as other icon buttons' tooltips, whose
          pointer keeps them 10px away; only the file's name. */}
      <TooltipContent side="right" sideOffset={10} arrow={false}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/** The rail of an open Scroll: a document's rail of marks, for the
 *  headings of the file the caret is in, and in a Scroll of two or more
 *  files the arrows to the previous and next file, at the top of the
 *  writing area, where they stay whatever the file (scroll.css). */
export default function ScrollRail({
  editor,
  scroller,
}: {
  editor: Editor;
  scroller: RefObject<HTMLElement | null>;
}) {
  const place = useEditorState({
    editor,
    selector: ({ editor: e }) => caretFile(e),
    equalityFn: (a, b) =>
      !!a &&
      !!b &&
      a.from === b.from &&
      a.to === b.to &&
      a.before === b.before &&
      a.after === b.after &&
      a.files === b.files,
  });
  const range = { from: place?.from ?? 0, to: place?.to ?? 0 };
  return (
    <>
      {place && place.files > 1 && (
        <nav className="section-arrows" aria-label="Files">
          <Arrow
            file={place.before}
            onClick={() => stepScroll(editor, scroller.current, -1)}
          />
          <Arrow
            file={place.after}
            onClick={() => stepScroll(editor, scroller.current, 1)}
            down
          />
        </nav>
      )}
      <SectionNav editor={editor} scroller={scroller} range={range} />
    </>
  );
}
