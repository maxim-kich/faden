// A Scroll: a folder open as one page, every file below it in the order of
// the file panel. One editor holds it all; each file the writer changes is
// converted and saved on its own after a pause in typing, and files left
// alone are never written. The rules are in core/scroll.ts, the editor's
// lines and their guard in scrollNodes.ts. Loaded only when a Scroll opens.
import "./scroll.css";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import type { JSONContent } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Button } from "@/components/ui/button";
import { ImagePermission } from "../richExtensions";
import { writingEditorProps } from "../Editor";
import { flagged } from "../flagged";
import { WritingFocus, setWritingFade } from "../writingFocus";
import {
  SCROLL_FILE,
  buildScroll,
  checkLines,
  fileKey,
  fileDoc,
  hasFiles,
  lineJson,
  scrollOutline,
  type ScrollLine,
} from "../core/scroll";
import {
  STRUCTURE,
  changedFiles,
  editorLines,
  fileParser,
  readAgain,
  scrollEditorExtensions,
  syncLines,
} from "./scrollNodes";
import { fileBodies } from "./scrollText";
import { readForScroll } from "./editorContent";
import type { CommentHub } from "../commentMark";
import {
  goToVisualPlace,
  visualPlace,
  type ScrollJump,
  type ScrollPlace,
} from "./scrollPlace";
import { useTypingPause, type HoldTyping } from "./typingPause";
import type { Workspace, WritingDoc } from "../types";

/** One file's text, converted, for the app to save. */
export type ScrollSave = {
  id: string;
  markdown: string;
  content: JSONContent;
  /** The Markdown differs from what the Scroll opened with or saved last. */
  changed: boolean;
  /** The file's stored Markdown as the Scroll last knew it. Anything else
   *  in the file now was written elsewhere meanwhile, and goes into its
   *  versions before this text replaces it. */
  before: string;
};

/** What the Scroll knows of a file: its stored Markdown, and that Markdown
 *  as the editor writes it (equal Markdown means no change). */
type Known = { stored: string; serialized: string };

/** Whether two outlines show the same lines: files, names and folders. */
const sameOutline = (a: ScrollLine[], b: ScrollLine[]) =>
  a.length === b.length &&
  a.every(
    (l, i) =>
      l.key === b[i].key && l.title === b[i].title && l.folder === b[i].folder,
  );

/** Whether a node has any text or picture in it. */
function hasText(node: JSONContent): boolean {
  return (
    (node.type === "text" && !!node.text?.trim()) ||
    node.type === "image" ||
    !!node.content?.some(hasText)
  );
}

export default function ScrollEditor({
  folder,
  workspace,
  docs,
  fade,
  commentHub,
  onOpenLink,
  onReady,
  onSave,
  onOpenFile,
  onNewFile,
  onSelection,
  onFile,
  at,
  jump,
  hold,
  urgent,
}: {
  folder: string;
  /** For drawing: the Scroll follows its files, folders and order. */
  workspace: Workspace;
  /** The newest files, which may be ahead of `workspace`. */
  docs: () => WritingDoc[];
  fade: boolean;
  /** Comment highlights report here; fixed for the editor's life. */
  commentHub?: CommentHub;
  onOpenLink: (href: string) => void;
  onReady: (editor: Editor | null) => void;
  onSave: (save: ScrollSave) => void;
  onOpenFile: (id: string) => void;
  onNewFile: () => void;
  /** The selected text, for counting its words: the files' text only, never
   *  their names or a folder's. */
  onSelection?: (quote: string) => void;
  /** The file the caret is in, whenever it may have changed. */
  onFile?: (id: string | null) => void;
  /** Where the caret goes as the Scroll opens. */
  at?: ScrollPlace | null;
  /** Where it goes once the files are read again. */
  jump?: ScrollJump | null;
  /** Holds the writer's edits until they are saved (the session's `hold`):
   *  they count as unsaved, and the page saves them before it goes. */
  hold?: HoldTyping;
  /** Whether something follows each edit now (a proofread of the file
   *  the caret is in): then the edit is told at once. */
  urgent?: () => boolean;
}) {
  const linkCallback = useRef(onOpenLink);
  linkCallback.current = onOpenLink;
  const save = useRef(onSave);
  save.current = onSave;
  const selected = useRef(onSelection);
  selected.current = onSelection;
  const caretFile = useRef(onFile);
  caretFile.current = onFile;
  // A jump given as the Scroll opens is done by `at`.
  const jumped = useRef(jump?.round);
  const parser = fileParser();
  const outline = useMemo(
    () => scrollOutline(workspace, folder),
    [workspace.docs, workspace.folders, workspace.order, folder],
  );
  const known = useRef(new Map<string, Known>());
  const shown = useRef<ScrollLine[]>(outline);
  const [initial] = useState(() => {
    const byId = new Map(docs().map((d) => [d.id, d]));
    const content = new Map<string, JSONContent>();
    const unsafe: WritingDoc[] = [];
    for (const line of outline) {
      const doc = byId.get(line.id)!;
      const read = readForScroll(doc, parser);
      if (!read) unsafe.push(doc);
      else {
        content.set(doc.id, read.content);
        known.current.set(doc.id, {
          stored: doc.markdown,
          serialized: read.serialized,
        });
      }
    }
    return {
      unsafe,
      json: unsafe.length
        ? { type: "doc", content: [] }
        : buildScroll(outline, (id) => content.get(id)),
    };
  });
  // Files that can't be shown here, with nothing of the Scroll saved.
  const [refused, setRefused] = useState<WritingDoc[]>(initial.unsafe);
  const [problem, setProblem] = useState("");
  const [imagesAllowed, setImagesAllowed] = useState(false);
  const dirty = useRef(new Set<string>());
  // Every file typed in since the Scroll opened, by line key: these have
  // undo history, so following the panel moves the lines around them.
  const edited = useRef(new Set<string>());
  // Changed files are converted and saved once the writer pauses, as a
  // file's own editor does (core/pause.ts).
  const typing = useTypingPause(() => flush.current(), hold, urgent);
  const extensions = useMemo(
    () => [
      ...scrollEditorExtensions(commentHub),
      WritingFocus.configure({ fade }),
    ],
    [],
  );
  const editorProps = useMemo(() => writingEditorProps(linkCallback), []);
  // Before the text leaves the page, as in a file's own editor.
  useLayoutEffect(() => () => flagged.dictation?.finishDictating(), []);
  const editor = useEditor({
    extensions,
    editorProps,
    content: initial.json,
    onUpdate: ({ editor, transaction }) => {
      if (!editor.view.dom.isConnected) return;
      // The editor's own setup, the Scroll's own lines and files read
      // again are no edit.
      if (
        transaction.getMeta("addToHistory") === false ||
        transaction.getMeta(STRUCTURE)
      )
        return;
      for (const id of changedFiles(transaction.before, editor.state.doc)) {
        dirty.current.add(id);
        edited.current.add(fileKey(id));
      }
      typing.changed();
    },
    onBlur: () => typing.flush(),
    onSelectionUpdate: ({ editor }) => {
      if (!editor.view.dom.isConnected) return;
      const { from, to } = editor.state.selection;
      // Names and folder lines hold no text, so only the files' text counts.
      selected.current?.(editor.state.doc.textBetween(from, to, " "));
      caretFile.current?.(visualPlace(editor)?.id ?? null);
    },
  });
  /** Converts and saves every file changed since the last time. */
  const flush = useRef(() => {});
  flush.current = () => {
    if (problem || !editor || editor.isDestroyed || !dirty.current.size) return;
    const wrong = checkLines(editorLines(editor.state.doc), shown.current);
    if (wrong) {
      // Never a guess: nothing is saved until the Scroll is opened again.
      setProblem(wrong);
      return;
    }
    const lines = new Map<string, JSONContent>();
    editor.state.doc.forEach((line) => {
      if (line.type.name === SCROLL_FILE && dirty.current.has(line.attrs.docId))
        lines.set(line.attrs.docId, line.toJSON());
    });
    const stored = new Map(docs().map((d) => [d.id, d.markdown]));
    for (const id of [...dirty.current]) {
      dirty.current.delete(id);
      const line = lines.get(id);
      const was = known.current.get(id);
      if (!line || !was || !stored.has(id)) continue;
      const content = fileDoc(line);
      if (!content) {
        setProblem("a file without its name");
        return;
      }
      const markdown = parser.markdown!.serialize(content);
      // Text on screen never saves as nothing.
      if (!markdown.trim() && line.content!.slice(1).some(hasText)) {
        setProblem("text that couldn't be converted");
        return;
      }
      const changed = markdown !== was.serialized;
      // Typed and undone while the file changed elsewhere: what is stored
      // stays, and comes into the Scroll when it next follows its files.
      if (!changed && stored.get(id) !== was.stored) continue;
      save.current({ id, markdown, content, changed, before: was.stored });
      known.current.set(id, {
        stored: changed ? markdown : was.stored,
        serialized: markdown,
      });
    }
  };
  useEffect(() => {
    // Drawn a moment before it's on the page, the editor can be destroyed
    // already (TipTap's useEditor does that). A new one follows, and is ready.
    if (!editor || editor.isDestroyed || refused.length) return;
    // An editor that couldn't read what it was given starts empty: never
    // taken for the files, and never saved over them.
    let files = 0;
    editor.state.doc.forEach((line) => {
      if (line.type.name === SCROLL_FILE) files++;
    });
    const given = (initial.json.content ?? []).filter(
      (line) => line.type === SCROLL_FILE,
    ).length;
    if (files !== given) setProblem("files that couldn't be read");
    else if (at) goToVisualPlace(editor, at);
    caretFile.current?.(visualPlace(editor)?.id ?? null);
    onReady(editor);
    return () => {
      // Leaving the Scroll saves what is still waiting.
      typing.flush();
      onReady(null);
    };
  }, [editor, !refused.length]);
  useEffect(() => {
    if (editor && !editor.isDestroyed) setWritingFade(editor.view, fade);
  }, [editor, fade]);
  // The Scroll follows the file panel, and text changed elsewhere.
  useEffect(() => {
    if (!editor || editor.isDestroyed || refused.length || problem) return;
    const byId = new Map(docs().map((d) => [d.id, d]));
    // Files changed elsewhere and not here: read again. Found before saving
    // anything, which changes what is stored.
    const findStale = () =>
      [...known.current]
        .filter(
          ([id, k]) =>
            !dirty.current.has(id) &&
            byId.has(id) &&
            byId.get(id)!.markdown !== k.stored,
        )
        .map(([id]) => id);
    let stale = findStale();
    const jumpNow = () => {
      if (!jump || jump.round === jumped.current) return;
      jumped.current = jump.round;
      goToVisualPlace(editor, jump.place);
    };
    // Nothing to follow (only a comment's place noted, say): typing still
    // waits for its pause.
    if (!stale.length && sameOutline(outline, shown.current)) {
      jumpNow();
      return;
    }
    // Dictation ends where its file goes or is read again, as it does when a
    // file opens anew: what was heard is that file's, and an edit like any
    // other. In any other file it goes on.
    const inScroll = new Set(outline.map((l) => l.key));
    const spoken = flagged.dictation?.dictatedFiles() ?? [];
    if (
      spoken.length > 1 ||
      spoken.some((id) => !inScroll.has(fileKey(id)) || stale.includes(id))
    ) {
      flagged.dictation!.finishDictating();
      stale = findStale();
    }
    typing.flush();
    flush.current();
    const unsafe: WritingDoc[] = [];
    const read = (id: string) => {
      const doc = byId.get(id)!;
      const prepared = readForScroll(doc, parser);
      if (!prepared) {
        unsafe.push(doc);
        return null;
      }
      known.current.set(id, {
        stored: doc.markdown,
        serialized: prepared.serialized,
      });
      return prepared.content;
    };
    // A file that leaves the Scroll takes its undo history with it, so it
    // has no claim to stay put if it comes back.
    for (const key of edited.current)
      if (!inScroll.has(key)) edited.current.delete(key);
    const tr =
      syncLines(
        editor.state,
        outline,
        (line) =>
          editor.schema.nodeFromJSON(
            lineJson(line, read(line.id) ?? undefined),
          ),
        edited.current,
        spoken[0] && fileKey(spoken[0]),
      ) ??
      editor.state.tr.setMeta(STRUCTURE, true).setMeta("addToHistory", false);
    const fresh: { id: string; content: JSONContent }[] = [];
    for (const id of stale) {
      const content = fileBodies(tr.doc).some((b) => b.id === id) && read(id);
      if (content) fresh.push({ id, content });
    }
    if (unsafe.length) {
      flagged.dictation?.finishDictating();
      typing.flush();
      setRefused(unsafe);
      return;
    }
    shown.current = outline;
    if (tr.docChanged) editor.view.dispatch(tr);
    // Files changed elsewhere (a restored version): read again as one
    // step of undo of its own (scrollNodes.ts).
    if (fresh.length) {
      editor.view.dispatch(readAgain(editor.state, fresh));
      // Each now has undo history of its own, so it keeps its place when
      // the panel moves lines around it, as a file typed in does.
      for (const { id } of fresh) edited.current.add(fileKey(id));
      // Typing that follows is a step of its own.
      editor.view.dispatch(closeHistory(editor.state.tr));
    }
    jumpNow();
  }, [editor, outline, workspace.docs, jump]);
  if (refused.length)
    return (
      <div className="scroll-notice" role="note">
        <p>
          This Scroll can't open yet: some of its files need their Markdown
          source to keep their text as it is.
        </p>
        <ul>
          {refused.map((d) => (
            <li key={d.id}>
              <button type="button" onClick={() => onOpenFile(d.id)}>
                {d.title}
              </button>
            </li>
          ))}
        </ul>
        <p>Open them one at a time instead.</p>
      </div>
    );
  return (
    <div className="writing-editor scroll-editor">
      {problem && (
        <p className="scroll-problem" role="alert">
          Changes in this Scroll can't be saved: it holds {problem}. Copy
          anything you need, then open the folder again.
        </p>
      )}
      {!hasFiles(outline) && (
        <div className="scroll-notice">
          <p>There are no files in this Scroll yet.</p>
          <Button variant="outline" size="sm" onClick={onNewFile}>
            New file
          </Button>
        </div>
      )}
      <div hidden={!hasFiles(outline)}>
        <ImagePermission.Provider
          value={{
            all: imagesAllowed,
            loadAll: () => setImagesAllowed(true),
          }}
        >
          <EditorContent editor={editor} />
        </ImagePermission.Provider>
      </div>
    </div>
  );
}
