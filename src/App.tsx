import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type FormEvent,
} from "react";
import { flushSync } from "react-dom";
import {
  isAndroid,
  isiOS,
  useEditorState,
  type Editor,
  type JSONContent,
} from "@tiptap/react";
import { Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  Clock,
  FileText,
  Focus,
  Hash,
  MessageSquare,
  MoreHorizontal,
  PanelLeft,
  TextSearch,
  Type,
} from "lucide-react";
import WritingEditor, { getBlocks, anchorsForSource, linkAt } from "./Editor";
import type { SourceHandle } from "./SourceEditor";
import { setShowsSource, showsSource } from "./platform/sourceViews";
import { openScroll, setOpenScroll } from "./platform/openScroll";
import {
  remapScrollSources,
  setShowsScrollSource,
  showsScrollSource,
} from "./platform/scrollSourceViews";
import { Find } from "./find";
import type { ReplaceOptions } from "./FindBar";
import SectionNav from "./SectionNav";
import {
  folderInScroll,
  proofreadInScroll,
  scrollLabel,
} from "./core/scrollFiles";
import {
  dictationPart,
  flagged,
  stopSync,
  subscribeDictationPart,
  useAccounts,
} from "./flagged";
import {
  useCommentTracking,
  useScrollCommentTracking,
  type PatchComments,
} from "./commentTracking";
import { useLeaving } from "./useLeaving";
// Creates the storage as it loads; it stays ahead of ./versions, which
// loads ./workspace, so the storage is created when it always was.
import {
  getStoredWorkspace,
  discardRestoreCopy,
  keepRestoreCopy,
  listRestoreCopies,
  markRestoreCopyKept,
  pruneRestoreCopies,
  newRestoreCopyId,
  readRestoreCopy,
  loadWorkspace,
  newerSaved,
  OUT_OF_SPACE,
  trashProblem,
  saveWorkspace,
  restoring,
  download,
  downloadBackup,
} from "./platform/index";
import { watchLeaving } from "./platform/leaving";
import type { watchOtherTabs } from "./platform/otherTabs";
import { watchClose } from "./platform/closing";
import {
  findVersion,
  versionFileTitle,
  versionTitle,
  type Version,
} from "./versions";
import {
  autosaveRevisions,
  cleanUpHistory,
  forkHistory,
  recordRevision,
  restoreVersion,
  setVersionRetention,
} from "./history";
import { clearCustomCss, safeMode, useAppearance } from "./applyAppearance";
import { holdRestoredCss } from "./appearance";
import { useWritingFocus } from "./useWritingFocus";
import { desktop, type DesktopFile } from "./desktop";
import { makeDoc, workspaceSave, readBackup } from "./workspace";
import { sourceOnlyReason } from "./markdownPolicy";
import { countWords } from "./wordCount";
import { useTreeReorder } from "./treeReorder";
import { allFolders, parentOf, treeDocs } from "./treeOrder";
import WritingGoals from "./WritingGoals";
import { useSession } from "./ui/useSession";
import {
  restoredGoals,
  skipCounting,
  type WritingGoals as Goals,
} from "./goals";
import { mac, shortcut } from "./platform";
import {
  formatBinding,
  isCommand,
  setActiveKeybindings,
  type CommandId,
} from "./keybindings";
import { useKeybindings } from "./useKeybindings";
import {
  allowedLinkScheme,
  documentPath,
  incomingLinks,
  isExternalLink,
  relativeDocumentLink,
  resolveDocumentLink,
  webAddress,
} from "./documentLinks";
import {
  folderName,
  inFolder,
  uniqueTitle,
  validFolder,
  validTitle,
} from "./core/names";
import {
  addFile,
  addFolder,
  addImported as addImportedTo,
  deleteFile,
  deleteFolder,
  patchDoc,
  planMoveFolder,
  planRename,
} from "./core/files";
import { TRASH_DAYS, moveToTrash } from "./core/trash";
import { trash, emptyExpired, leaveTrace } from "./platform/trash";
import { FOLDER_WORDS, folderWords } from "./core/folderWords";
import { isScrollFolder, setScrollFolder } from "./core/scrollMarks";
import { FolderIcon, FolderWordsProvider } from "./ui/folderWords";
import {
  importable,
  importFolder,
  importName,
  readImport,
  sha256Hex,
} from "./core/importing";
import type { Block, Revision, Workspace, WritingDoc } from "./types";
import type { ExportScope } from "./export/manuscript";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  DropdownMenuSwitchItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Dialog as UiDialog } from "@/components/ui/dialog";
import {
  SearchList,
  HistoryPanel,
  ScrollRail,
  VersionPreview,
  stepScroll,
} from "./onDemand";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { NEWER_FORMAT_SAVED, SAVED_ELSEWHERE } from "./historyStorage";
import { OfflineBadge, UpdateButton, UpdateNotice } from "./offline/OfflineUi";
import { lazyPart, onMissingPart } from "./lazyPart";
import { followPhoneBars, usePhone } from "./phoneBars";
import { Panel, PanelFooter, PANEL_FIELD } from "./Panel";
import { Tool, WriterMenu } from "./ui/Tool";
import { FilesTool } from "./ui/AccountButton";
import { RecoveryScreen } from "./ui/RecoveryScreen";
import { ErrorBanner, RestoreBanner } from "./ui/Banners";
import { FormatBar, HistoryTools } from "./ui/FormatBar";
import { LinkActions } from "./ui/LinkActions";
import { FileTree } from "./ui/FileTree";
import type { ScrollSave } from "./ui/ScrollEditor";
import type { ScrollSourceSave } from "./ui/ScrollSource";
import {
  visualPlace,
  type ScrollJump,
  type ScrollPlace,
} from "./ui/scrollPlace";
import { Sidebar, searchTakesEscape } from "./ui/Sidebar";
import { TrashRow } from "./ui/TrashRow";
import { usePanelMotion } from "./ui/panelMotion";
import { useFocusMotion } from "./ui/focusMotion";
import { FilesStrip, ViewsCard } from "./ui/PanelStrips";
import { useResting } from "./ui/useResting";
import { useDeskWheel } from "./ui/deskWheel";
import {
  ProofreadSelectionButton,
  ProofreadTool,
  useProofreadView,
} from "./ui/ProofreadButtons";
import {
  proofreadFollows,
  setProofreadHost,
  showProofreadPanel,
  useProofreadPanelShown,
  useProofreadingLoaded,
  type ProofreadView,
} from "./ui/proofreadHub";
const SourceEditor = lazyPart(() => import("./SourceEditor"), {
  fallback: <p>Opening source…</p>,
  name: "The Markdown view",
});
const ScrollEditor = lazyPart(() => import("./ui/ScrollEditor"), {
  fallback: <p>Opening…</p>,
  name: "The Scroll",
});
const ScrollSource = lazyPart(() => import("./ui/ScrollSource"), {
  fallback: <p>Opening…</p>,
  name: "The Markdown view",
});
const SettingsDialog = lazyPart(() => import("./settings/SettingsDialog"), {
  name: "Settings",
});
import type { SettingsSectionId } from "./settings/SettingsDialog";
const ProjectReplaceDialog = lazyPart(() => import("./ProjectReplaceDialog"), {
  name: "Replace in all files",
});
const ExportDialog = lazyPart(() => import("./ExportDialog"), {
  name: "Export",
});
const TrashWindow = lazyPart(() => import("./ui/TrashWindow"), {
  name: "Trash",
});
type Dialog = {
  type:
    | "newFile"
    | "newFolder"
    | "renameFile"
    | "moveFile"
    | "renameFolder"
    | "moveFolder"
    | "deleteFile"
    | "deleteFolder"
    | "link"
    | "quickopen";
  value: string;
  id?: string;
  folder?: string;
  /** Why the file can't go in the trash: deleting it now is for good. */
  forGood?: string;
};

/** A dialog gives the focus back a moment after it has left the page, and
 *  the focus left with it. If the writer has put it somewhere since, say in
 *  a menu or popover they opened or a field they clicked, giving it back
 *  would take it away from there, and close the menu. A dialog or sheet
 *  still open beneath, like the file sheet on a phone, may meanwhile have
 *  caught the focus on itself; that the writer didn't do. */
function focusMovedOn() {
  const active = document.activeElement;
  return (
    !!active &&
    active !== document.body &&
    !active.matches('[data-slot="dialog-content"], [data-slot="sheet-content"]')
  );
}
function DeleteFileSummary({
  target,
  forGood,
  onComputer,
  docs,
}: {
  target?: WritingDoc;
  forGood?: string;
  /** It is linked to a file on the computer (the desktop app). */
  onComputer: boolean;
  docs: WritingDoc[];
}) {
  if (!target) return null;
  // Moved to the trash, it can come back and the links with it.
  const linking = forGood ? incomingLinks(target, docs) : [];
  const names = new Intl.ListFormat("en-GB").format(
    linking.map((d) => `“${d.title}”`),
  );
  return (
    <div className="grid gap-2 text-sm">
      <p role={forGood && "alert"}>
        {forGood
          ? `${forGood} Its text and version history can’t be brought back.`
          : `“${target.title}” stays there for ${TRASH_DAYS} days.`}
        {onComputer && " The file on your computer stays as it is."}
      </p>
      {linking.length > 0 && (
        <p className="text-muted-foreground">
          {linking.length === 1
            ? `${names} links to it. That link will stop working.`
            : `${names} link to it. Those links will stop working.`}
        </p>
      )}
    </div>
  );
}
/** Shown in a tab that has nothing unsaved when another tab or window has
 *  saved since, and what it saved can't be taken over here. */
const NEWER_SAVED =
  "Newer writing was saved in another tab or window. Reload this page to see it before you change anything here.";
/** Long enough for any save that still works, in milliseconds. */
const SAVE_WAIT = 10_000;
/** No folder is a Scroll. */
const NONE: readonly string[] = [];
/** How long finishing saves waits: "slow" after SAVE_WAIT. */
const waitForSaves = () =>
  new Promise<"slow">((resolve) =>
    setTimeout(resolve, SAVE_WAIT, "slow" as const),
  );
/** A banner's room above the writing: its height, unrounded, and the gaps
 *  around it. */
function room(banner: HTMLElement | null) {
  if (!banner) return 0;
  const { marginTop, marginBottom } = getComputedStyle(banner);
  return (
    banner.getBoundingClientRect().height +
    parseFloat(marginTop) +
    parseFloat(marginBottom)
  );
}

/** Undefined while dictation is turned off or has no voice (flagged.ts);
 *  read anew each time the app renders. */
let Dictation: typeof flagged.dictation;

export default function App() {
  Dictation = useSyncExternalStore(subscribeDictationPart, dictationPart);
  const [workspace, setWorkspace, latest, session] = useSession(
    saveWorkspace,
    waitForSaves,
  );
  // "folder" in what the writer reads; a Scroll folder's own rows and
  // dialogs say "Scroll" (scrollMarks below).
  const words = FOLDER_WORDS;
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState(
    safeMode
      ? "Safe mode: custom CSS is off. Fix it in Settings → Appearance, then open Faden without ?safe."
      : "",
  );
  const [saveState, setSaveState] = useState("Saved");
  // The last save's failure, until a later save works or the writer
  // dismisses it. It keeps the banner up whatever happens to `error`: a
  // message shown since takes its place, and the failure stays beside it.
  const [saveFailed, setSaveFailed] = useState("");
  // Phones open to the document; the file sheet is one tap away.
  const [sidebar, setSidebar] = useState(
    () => !window.matchMedia("(max-width: 759px)").matches,
  );
  const [focus, setFocusOn] = useState(false);
  // Whether focus mode is on, as of the last change asked for (several can
  // come in one event, before it renders).
  const focusNow = useRef(false);
  // Whether opening Find is what ended focus mode last.
  const findEndedFocus = useRef(false);
  // The latest showPanelsAgain, for handlers made in an earlier render.
  const panelsAgain = useRef((_refocus: boolean) => {});
  /** Focus mode, on or off. Leaving it shows again the panels it put
   *  away, in the same move; the writing keeps the focus it had, unless
   *  `refocus` is false (a panel opening, which takes it). */
  function setFocus(
    next: boolean | ((on: boolean) => boolean),
    refocus = true,
  ) {
    const on = typeof next === "function" ? next(focusNow.current) : next;
    if (on === focusNow.current) return;
    focusNow.current = on;
    findEndedFocus.current = false;
    // Full screen comes and goes with it, once focus mode's move is done.
    writingFocus.focusModeChanged(on);
    // The writing takes the focus from the button or menu row that
    // started it (or keeps it), so the caret is there to type at and is
    // put in the middle. (Panels and notes hand it back themselves.)
    const from = document.activeElement;
    if (
      on &&
      (!from ||
        from === document.body ||
        from.closest("button, [role^=menuitem], .tiptap"))
    )
      focusForFocusMode.current();
    if (!on) panelsAgain.current(refocus);
    setFocusOn(on);
  }
  const [toolbar, setToolbar] = useState(true);
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const reorder = useTreeReorder({
    workspace,
    moveDoc: (id, folder) => {
      const file = workspace?.docs.find((d) => d.id === id);
      return !!file && renameDocument(id, file.title, folder);
    },
    moveFolder,
    setOrder: (update) =>
      setWorkspace((w) => (w ? { ...w, order: update(w) } : w)),
    expand: (folder) => setCollapsed((old) => old.filter((f) => f !== folder)),
  });
  const [menu, setMenu] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [exportScope, setExportScope] = useState<ExportScope | null>(null);
  // Mounted on first open, then kept so it can animate closed.
  const [settingsOpen, setSettingsOpen] = useState<boolean | null>(null);
  /** The section Settings opens on; the first one when missing. */
  const [settingsSection, setSettingsSection] = useState<
    SettingsSectionId | undefined
  >();
  const accounts = useAccounts();
  // Whether it was opened with accounts: they may come while it is open.
  const settingsAccounts = useRef(accounts);
  if (!settingsOpen) settingsAccounts.current = accounts;
  const settingsReturnFocus = useRef<HTMLElement | null>(null);
  // Saves a settings edit the dialog is still holding back.
  const flushSettings = useRef(() => {});
  // Whether the dialog holds an edit back.
  const settingsWaiting = useRef(() => false);
  // While Settings is open, it shows its own live preview.
  useAppearance(
    workspace?.settings.appearance,
    workspace?.settings.fontSize,
    !!settingsOpen,
  );
  // The formatting bar and Exit focus fade while the mouse rests.
  const resting = useResting(focus);
  const writingFocus = useWritingFocus(
    workspace?.settings,
    focus,
    () => setFocus(false),
    // The browser may have kept an Esc for itself that was for Find. Only
    // while the writer is in Find or the writing (which has the focus until
    // Find takes it): a comment being written, or anything else, stays.
    () => {
      const { findVisible, findPaused, closeFind } = actions.current;
      if (
        findEndedFocus.current &&
        findVisible &&
        !findPaused &&
        document.activeElement?.closest(".document-find, .tiptap, .cm-editor")
      )
        closeFind();
    },
  );
  // The writer's shortcuts drive the key handlers and every label below,
  // set before the browser handles the next key press.
  const keybindingOverrides = workspace?.settings.keybindings;
  useLayoutEffect(
    () => setActiveKeybindings(keybindingOverrides, mac),
    [keybindingOverrides],
  );
  // Automatic pruning follows the writer's "Keep automatic versions",
  // set before the next edit records (and prunes) a version.
  const keepVersionsDays = workspace?.settings.keepVersionsDays;
  useLayoutEffect(
    () => setVersionRetention(keepVersionsDays),
    [keepVersionsDays],
  );
  const bindings = useKeybindings();
  const keysFor = (id: CommandId) => formatBinding(bindings[id], mac);
  const titled = (name: string, id: CommandId) =>
    keysFor(id) ? `${name} (${keysFor(id)})` : name;
  const [linkLabel, setLinkLabel] = useState("");
  const [linkAddress, setLinkAddress] = useState("");
  // The existing link (or selected text) the link dialog updates in place.
  const linkTarget = useRef<{
    from: number;
    to: number;
    label: string;
    href: string;
  } | null>(null);
  const [linkActionsDismissed, setLinkActionsDismissed] = useState(false);
  const editorRef = useRef<Editor | null>(null);
  // A stable virtual anchor at the caret for the link actions popover.
  const caretAnchor = useRef({
    getBoundingClientRect: () => {
      const view = editorRef.current?.view;
      try {
        if (!view) return new DOMRect();
        const at = view.coordsAtPos(view.state.selection.from);
        return new DOMRect(at.left, at.top, 0, at.bottom - at.top);
      } catch {
        return new DOMRect();
      }
    },
  });
  const [editor, setEditor] = useState<Editor | null>(null);
  // The folder open as a Scroll, if one is, and its editor. A file's own
  // tools (Find, comments, proofreading, versions) take only `editor`; the
  // writing tools any text has (formatting, links) take `writing`.
  const [scroll, setScroll] = useState<string | null>(null);
  const [scrollEditor, setScrollEditor] = useState<Editor | null>(null);
  // The folders switched on as Scrolls (core/scrollMarks.ts).
  const scrollMarks = workspace?.scrollFolders ?? NONE;
  const writing = scroll ? scrollEditor : editor;
  editorRef.current = writing;
  // A Scroll's Markdown view, when it shows: where its caret is. And where
  // the caret goes in the view that opens next.
  const scrollSourcePlace = useRef<() => ScrollPlace | null>(() => null);
  const [scrollAt, setScrollAt] = useState<ScrollPlace | null>(null);
  // Where its caret goes once its files are read again (a restore).
  const [scrollJump, setScrollJump] = useState<ScrollJump | null>(null);
  // The id of the Scroll's file the caret is in, as its views tell it.
  const [scrollFileId, setScrollFileId] = useState<string | null>(null);

  const [source, setSource] = useState<SourceHandle | null>(null);
  /** Counts changes to which files show their source (sourceViews.ts). */
  const [, setSourceViews] = useState(0);
  const [editorEpoch, setEditorEpoch] = useState(0);
  // Backups restored: an open Scroll reads its files again, as a file's
  // own editor does with `editorEpoch`. (That one changes for renames and
  // replacing too, which a Scroll follows in place, keeping its undo.)
  const [restores, setRestores] = useState(0);
  /** The blocks of the file switched to its Markdown source. */
  const switched = useRef<{ id: string; anchors: Block[] } | null>(null);
  // The caret's place in the words across a switch between the views: an
  // offset in its file's Markdown, found by proofreading's map of the
  // visual editor (proofreadPlaces.ts, loaded for the first switch; false
  // if it couldn't load).
  const caretPlaces = useRef<
    typeof import("./ui/proofreadPlaces") | false | null
  >(null);
  const switchCaret = useRef<{ id: string; offset: number } | null>(null);
  const [selection, setSelection] = useState("");
  const [titleDraft, setTitleDraft] = useState("");
  const revertTitle = useRef(false);
  const documentScroll = useRef<HTMLDivElement>(null);
  const [pendingFind, setPendingFind] = useState<string | null>(null);
  const [navigation, setNavigation] = useState<string[]>([]);
  const [findVisible, setFindVisible] = useState(false);
  const [findRequest, setFindRequest] = useState<{
    replace: boolean;
    n: number;
    quiet?: boolean;
  }>({ replace: false, n: 0 });
  const [projectReplace, setProjectReplace] = useState<ReplaceOptions | null>(
    null,
  );
  const [fileDirty, setFileDirty] = useState(false);
  // Version history: the floating panel and the read-only preview it opens.
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRound, setHistoryRound] = useState(0);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [showChanges, setShowChanges] = useState(false);
  const importInput = useRef<HTMLInputElement>(null),
    folderInput = useRef<HTMLInputElement>(null),
    // The folder the New file or New folder dialog imports into.
    importInto = useRef(""),
    backupInput = useRef<HTMLInputElement>(null);
  /** Whether the newest writing isn't saved yet. */
  const unsaved = session.unsaved;
  const modal = useRef<HTMLDivElement>(null);
  const [mobile, setMobile] = useState(
    () => window.matchMedia("(max-width: 759px)").matches,
  );
  useEffect(
    () =>
      onMissingPart((name) => {
        // On phones the file sheet would cover the message.
        if (mobile) setSidebar(false);
        setError(
          name
            ? `${name} couldn’t be opened. Check your connection and try again.`
            : "That didn’t work. Try again later.",
        );
      }),
    [mobile],
  );
  const dialogReturnFocus = useRef<HTMLElement | null>(null);
  /** The file list row to focus instead when that one is gone: a folder's path
   *  or a file's id, as in `data-tree-path`. */
  const dialogReturnRow = useRef<string | null>(null);
  const resumeWritingAfterDialog = useRef(false);
  /** The dialog as shown, for a deletion that waits for the trash. */
  const dialogShown = useRef(dialog);
  dialogShown.current = dialog;
  const trashing = useRef<Dialog | null>(null);
  // Deleting for good is asked anew, from Cancel: a second Enter meant for
  // the first question never answers it.
  useEffect(() => {
    if (dialog?.forGood)
      modal.current
        ?.querySelector<HTMLElement>("[data-dialog-cancel]")
        ?.focus();
  }, [dialog?.forGood]);
  /** Whether the open dialog refused what it was asked. */
  const dialogRefused = useRef(false);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 759px)");
    const update = () => {
      setMobile(media.matches);
      if (media.matches) setSidebar(false);
    };
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  function openWriterDialog(next: Dialog) {
    resumeWritingAfterDialog.current = false;
    dialogRefused.current = false;
    dialogReturnRow.current = null;
    const active = document.activeElement as HTMLElement | null;
    const menuContent = active?.closest('[data-slot="dropdown-menu-content"]');
    const triggerId = menuContent?.getAttribute("aria-labelledby");
    dialogReturnFocus.current =
      (triggerId ? document.getElementById(triggerId) : null) || active;
    setDialog(next);
  }
  /** Closes the dialog without doing what it asked; what it said goes too. */
  function cancelDialog() {
    if (dialogRefused.current) setError("");
    setDialog(null);
  }
  const cssOffBeforeLoad = useRef(false);
  /** An escape hatch for custom CSS that hides the way back to Settings. */
  function disableCustomCss() {
    // Keep an edit Settings is still holding back, then switch the CSS off.
    flushSettings.current();
    // Remembered for any workspace read still to arrive (React's development
    // double start reads twice; Try again reads again).
    cssOffBeforeLoad.current = true;
    const appearance = latest.current?.settings.appearance;
    if (latest.current && (!appearance?.cssEnabled || !appearance.css.trim()))
      return;
    if (!latest.current) clearCustomCss();
    // Also covers a workspace that arrived but hasn't rendered yet.
    setWorkspace((w) =>
      w?.settings.appearance?.cssEnabled
        ? {
            ...w,
            settings: {
              ...w.settings,
              appearance: { ...w.settings.appearance, cssEnabled: false },
            },
          }
        : w,
    );
    if (latest.current)
      setError("Custom CSS is off. Turn it back on in Settings → Appearance.");
  }
  function openSettings(section?: SettingsSectionId) {
    setSettingsSection(section);
    if (!settingsOpen) {
      const active = document.activeElement as HTMLElement | null;
      const menuContent = active?.closest(
        '[data-slot="dropdown-menu-content"]',
      );
      const triggerId = menuContent?.getAttribute("aria-labelledby");
      settingsReturnFocus.current =
        (triggerId ? document.getElementById(triggerId) : null) || active;
    }
    setMenu(null);
    setDialog(null);
    // On phones the file sheet would cover what Settings changes.
    if (window.matchMedia("(max-width: 759px)").matches) setSidebar(false);
    setSettingsOpen(true);
  }
  // Set once a read has filled the app. Any later read (React's development
  // double start, or a slow Try again) is ignored entirely: it must not
  // replace newer writing, reopen the file list or show the recovery screen.
  const filled = useRef(false);
  const restoreRun = useRef(0);
  const COPY_FAILED =
    "The backup wasn’t restored because Faden couldn’t save a copy of your current writing first.";
  const SYNC_ON =
    "The backup wasn’t restored because Faden couldn’t switch off sync first.";
  // A restore waits here for one render, so the writing it replaces
  // includes every edit queued before it. Nothing is replaced until a copy
  // of that writing is saved in the app (see RestoreCopies in
  // historyStorage.ts) and the download of it has been handed to the
  // browser, which may block it without saying so. Saving the copy takes a
  // moment; the restore then waits one more render and, if the writing
  // changed meanwhile, copies it again under the same id. Sync is switched off
  // in the same step: it must never take what is restored for new writing. The
  // final check and the swap are in a layout effect, so they happen before the
  // browser handles another keystroke in the old editor.
  const stagedRestore = useRef<{
    run: number;
    next: Workspace;
    /** What is saved, read on the recovery screen; null when the user
     *  agreed to restore without a copy. */
    saved?: unknown;
    /** The in-app copy kept for this restore, and the writing it holds. */
    copy?: { id: string; of: unknown };
    isSyncOff?: boolean;
  } | null>(null);
  const [restoreTick, setRestoreTick] = useState(0);
  // Each save is numbered as it starts. A restore's copy is marked kept,
  // and older copies pruned, only once a save that includes the restored
  // workspace succeeds: until then a reload brings back the writing the
  // restore replaced, and the copies from before it still matter. Until it
  // is kept, the copy stays pending, which no tab counts or removes.
  const copiesAwaitingSave = useRef<{ id: string; fromSave: number }[]>([]);
  const saved = (count: number) => {
    const ready = copiesAwaitingSave.current.filter((c) => count >= c.fromSave);
    if (!ready.length) return;
    copiesAwaitingSave.current = copiesAwaitingSave.current.filter(
      (c) => count < c.fromSave,
    );
    Promise.all(ready.map((c) => markRestoreCopyKept(c.id))).then(
      pruneRestoreCopies,
    );
  };
  /** The copy the last restore kept, offered as "Undo restore" until the
   *  banner is closed or another restore starts. */
  const [undoCopy, setUndoCopy] = useState<string | null>(null);
  useLayoutEffect(() => {
    const staged = stagedRestore.current;
    if (!staged) return;
    stagedRestore.current = null;
    // A restore that doesn't go ahead drops the copy it saved, so it can't
    // push out an older one that is still needed.
    const drop = () => {
      if (staged.copy) discardRestoreCopy(staged.copy.id);
    };
    if (staged.run !== restoreRun.current) return drop();
    const failed = (message = COPY_FAILED) => {
      drop();
      if (latest.current) setError(message);
      else setLoadError(message);
    };
    // Typing still held belongs in the safety copy: applied on every pass,
    // so typing during the copy's save makes a new workspace, copied again.
    flushTyping();
    // The open writing if there is any by now, otherwise what is saved.
    const previous = latest.current ?? staged.saved;
    const toCopy = !!previous && staged.copy?.of !== previous;
    if (toCopy || !staged.isSyncOff) {
      const isOver = () => staged.run !== restoreRun.current;
      const prepare = async () => {
        if (toCopy) {
          const id = staged.copy?.id ?? newRestoreCopyId();
          try {
            await keepRestoreCopy(id, previous);
          } catch {
            // Nothing of this one was saved; a copy from an earlier pass was.
            return isOver() ? drop() : failed();
          }
          staged.copy = { id, of: previous };
        }
        try {
          if (!isOver()) await stopSync();
        } catch {
          return isOver() ? drop() : failed(SYNC_ON);
        }
        if (isOver()) return drop();
        stagedRestore.current = { ...staged, isSyncOff: true };
        setRestoreTick((v) => v + 1);
      };
      void prepare();
      return;
    }
    if (previous)
      try {
        download(
          "faden-before-restore.json",
          JSON.stringify(previous, null, 2),
          "application/json",
        );
      } catch {
        failed();
        return;
      }
    commitRestore(staged.next);
    setUndoCopy(staged.copy?.id ?? null);
    // Only now that it went ahead does it push out the oldest copy.
    // The next save to start is the first with the restored workspace.
    if (staged.copy)
      copiesAwaitingSave.current.push({
        id: staged.copy.id,
        fromSave: session.saveCount() + 1,
      });
  }, [restoreTick]);
  function commitRestore(next: Workspace) {
    // What other tabs typed before this restore isn't saved after it.
    restoring(next);
    next = restoredGoals(next, latest.current);
    const restored = holdRestoredCss(
      next.settings.appearance!,
      latest.current?.settings.appearance,
    );
    setWorkspace({
      ...next,
      settings: { ...next.settings, appearance: restored.appearance },
    });
    // A workspace read still on its way must not replace the backup.
    filled.current = true;
    setLoadError("");
    // An earlier failed restore's message no longer applies (the safe-mode
    // notice stays).
    setError((message) => (message.startsWith("Safe mode") ? message : ""));
    setEditorEpoch((v) => v + 1);
    setRestores((v) => v + 1);
    setEditor(null);
    setSource(null);
    setMenu(null);
    // In safe mode the safe-mode notice stays; CSS can't apply anyway.
    if (restored.held && !safeMode)
      setError(
        "This backup includes custom CSS. It stays off until you turn it on in Settings → Appearance.",
      );
  }
  const load = () => {
    setLoadError("");
    loadWorkspace()
      .then((loaded) => {
        if (filled.current) return;
        filled.current = true;
        // An earlier read may have failed and shown the recovery screen.
        setLoadError("");
        const w =
          cssOffBeforeLoad.current &&
          loaded.settings.appearance?.cssEnabled &&
          !!loaded.settings.appearance.css.trim()
            ? {
                ...loaded,
                settings: {
                  ...loaded.settings,
                  appearance: {
                    ...loaded.settings.appearance,
                    cssEnabled: false,
                  },
                },
              }
            : loaded;
        if (w !== loaded)
          setError(
            "Custom CSS is off. Turn it back on in Settings → Appearance.",
          );
        // The CSS-off flag stays set, so Try again keeps CSS off too.
        setWorkspace(w);
        if (
          w.settings.openToLibrary &&
          window.matchMedia("(max-width: 759px)").matches
        )
          setSidebar(true);
      })
      .catch((e) => {
        if (filled.current) return;
        // The recovery screen must stay reachable whatever the cached CSS.
        clearCustomCss();
        setLoadError(e.message);
      });
  };
  useEffect(load, []);
  // Files whose time in the trash is over go, once the writing has opened.
  const loaded = !!workspace;
  useEffect(() => {
    if (loaded) void emptyExpired();
  }, [loaded]);
  // Sync, only where there are accounts.
  useEffect(
    () => (loaded ? accounts?.startSync(session) : undefined),
    [loaded, accounts],
  );
  /** Saves the newest writing after the saves before it (see the session). */
  function save(): Promise<boolean> {
    return session.save();
  }
  // How each save went, told by the session as it happens. Registered before
  // the effect below, so it hears the first save.
  useEffect(
    () =>
      session.onSave((event) => {
        // After a failure, "Not saved" stays while further saves are tried:
        // only one that works changes it.
        if (event.kind === "saving")
          setSaveState((state) => (state === "Not saved" ? state : "Saving…"));
        else if (event.kind === "saved") {
          saved(event.count);
          // A newer edit's save is still under way: "Saving…", or after a
          // failure "Not saved" and the failure, stay until it is done.
          if (unsaved()) return;
          setSaveState("Saved");
          setSaveFailed("");
          // What an earlier save said no longer applies.
          setError((message) =>
            message === session.saveFailure() ? "" : message,
          );
        } else {
          setSaveState("Not saved");
          setSaveFailed(event.error.message);
          setError(event.error.message);
        }
      }),
    [],
  );
  useEffect(() => {
    save();
  }, [workspace]);
  /** Typing an editor holds until the writer pauses (core/pause.ts): it
   *  shows as saving, and is applied before anything else changes the
   *  writing or reads it to act on it (`flushTyping`). */
  const [holdTyping] = useState(() => (apply: () => void) => {
    setSaveState((state) => (state === "Not saved" ? state : "Saving…"));
    return session.hold(apply);
  });
  /** Applies typing an editor still holds, and words dictation still hears,
   *  for what reads the open file's text next. Clicks outside the text, keyboard commands and the page
   *  going do it too (below, and platform/leaving.ts). */
  const flushTyping = () => {
    Dictation?.keepWords();
    session.flush();
  };
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Element | null;
      // Dictation's own controls let the last words settle first.
      if (
        !target?.closest?.(
          ".tiptap, .cm-content, .dictation-mic, .dictation-panel",
        )
      )
        flushTyping();
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, []);
  /** Keeps track of a save to a file on disk, to wait for it before closing
   *  (see the session). */
  function trackFileSave(saving: Promise<boolean>, handle?: string) {
    session.trackFileSave(saving, handle);
  }
  // A Settings edit still held back is saved at the start of every pass of
  // finishing saves.
  useEffect(
    () =>
      session.beforeFinish(
        () => flushSettings.current(),
        () => settingsWaiting.current(),
      ),
    [],
  );
  /** Before the window closes or reloads: true once nothing is left to
   *  save, false if a save failed, "slow" after SAVE_WAIT (see the session). */
  const finishSaves = (failures?: number) => session.finishSaves(failures);
  // Words dictation still hears are saved with the rest as the page goes.
  useEffect(
    () =>
      Dictation && session.beforeFinish(flushTyping, Dictation.wordsPending),
    [Dictation],
  );
  useEffect(() => watchLeaving(session), []);
  // Writing another tab saved is taken over here (below: `otherTabs`).
  // Without its code this tab stays behind, and never saves over another.
  useEffect(() => {
    let stop: (() => void) | null = () => {};
    import("./platform/otherTabs").then(
      ({ watchOtherTabs }) => {
        stop &&= watchOtherTabs(session, {
          read: newerSaved,
          prepare: () => otherTabs.current.prepare(),
          ready: () => otherTabs.current.ready(),
          show: (...change) => otherTabs.current.show(...change),
          behind: () => setError(NEWER_SAVED),
        });
      },
      () => {},
    );
    return () => {
      stop?.();
      stop = null;
    };
  }, []);
  // The desktop app's automatic backups, started as it opens (below). The
  // app lives as long as its page, so they are never stopped.
  const backups = useRef<Promise<void | { now(): Promise<void> }>>(null);
  useEffect(() => {
    if (desktop)
      backups.current ??= import("./storage/automaticBackups").then(
        (m) => m.automaticBackups(() => latest.current),
        () => {},
      );
    return watchClose(session, backups.current);
  }, []);
  // The open file, deleted in another tab: its text stays on the page, and
  // nothing reaches it there. No editor is known to the app meanwhile, and
  // the writing has no file by its id to change. Until another file opens.
  const [gone, setGone] = useState<{
    doc: WritingDoc;
    /** The file the writing has open instead, not shown yet. */
    next: string;
    caret: number | null;
    /** It had the focus, or "Keep it" was pressed. */
    focus: boolean;
    /** Where it was deleted, if not in another tab. */
    on?: string;
  } | null>(null);
  const goneDoc =
    gone && !scroll && gone.next === workspace?.activeId ? gone.doc : undefined;
  const doc =
    goneDoc ?? workspace?.docs.find((d) => d.id === workspace.activeId);
  useLayoutEffect(() => {
    if (!gone || !workspace) return;
    if (!goneDoc) return setGone(null);
    const back = workspace.docs.find((d) => d.id === goneDoc.id);
    if (!back) return;
    // Back in the writing, by "Keep it", from the trash or in the other tab:
    // it goes on here, with the caret and the page where they were.
    const active = document.activeElement;
    focusWhenReady.current =
      gone.focus &&
      (!active || active === document.body || !!active.closest(".main"));
    switchCaret.current =
      gone.caret === null
        ? null
        : {
            id: back.id,
            offset: takingOver.current!.movedOffset(
              goneDoc.markdown,
              back.markdown,
              gone.caret,
            ),
          };
    const top = documentScroll.current?.scrollTop ?? 0;
    setGone(null);
    setWorkspace((w) => (w ? { ...w, activeId: back.id } : w));
    setEditorEpoch((v) => v + 1);
    requestAnimationFrame(() =>
      documentScroll.current?.scrollTo({ top, behavior: "instant" }),
    );
  }, [gone, workspace, scroll]);
  // In a Scroll, the file the caret is in: the one a file's own tools act
  // on there (version history).
  const scrollFile = scroll
    ? workspace?.docs.find(
        (d) =>
          d.id === scrollFileId && folderInScroll(scroll, d.folder) !== null,
      )
    : undefined;
  // The file whose versions show: the open file, or the Scroll's.
  const historyDoc = scroll ? scrollFile : goneDoc ? undefined : doc;
  useEffect(() => {
    if (!doc?.fileHandle || !doc.fileHash) {
      setFileDirty(false);
      return;
    }
    if (!globalThis.crypto?.subtle) {
      setFileDirty(true);
      return;
    }
    let current = true;
    sha256Hex(doc.markdown)
      .then((hash) => {
        if (current) setFileDirty(hash !== doc.fileHash);
      })
      .catch(() => {
        if (current) setFileDirty(true);
      });
    return () => {
      current = false;
    };
  }, [doc?.id, doc?.markdown, doc?.fileHandle, doc?.fileHash]);
  // Each file keeps its own choice of view, on this device.
  const usingSource =
    !scroll && ((!!doc && showsSource(doc.id)) || !!doc?.sourceOnlyReason);
  // And each Scroll its own (scrollSourceViews.ts).
  const scrollSource =
    !!scroll && showsScrollSource(workspace?.id ?? "", scroll);
  // Markdown shows, of a file or a Scroll: the writing tools go to `source`.
  const showingSource = usingSource || scrollSource;
  const ready = showingSource ? !!source : !!writing;
  const phone = usePhone();
  const app = useRef<HTMLDivElement>(null);
  // Panels opening and closing glide.
  usePanelMotion(app, [sidebar, historyOpen, findVisible], !focus && !mobile);
  useFocusMotion(app, focus, !mobile);
  useDeskWheel(app, documentScroll, !mobile && !!workspace && !!doc);
  /** Version history, find, Markdown and formatting are switched in a card
   *  at the desk's right edge; on a phone they are in the File menu, with
   *  focus mode. */
  const viewsCard = !mobile;
  // With the card, Undo and Redo move from the formatting bar to the header.
  const headerHistory = viewsCard;
  const caret = useRef<Parameters<typeof followPhoneBars>[2]>(() => null);
  caret.current = () => {
    if (showingSource) return source?.caret();
    return writing && !writing.isDestroyed
      ? writing.view.coordsAtPos(writing.state.selection.head)
      : null;
  };
  const opened = !!doc;
  // A dialog shows its own messages; behind it, only a save's failure.
  const shownError = dialog ? "" : error;
  // The banners above the writing take their room from it. As they come, go
  // or change height, the writing scrolls by as much before it is drawn, so
  // the text stays where it is on screen. Checked after every render, and as
  // the writing's area changes size, which is when a banner can wrap anew
  // without one (the window resized, a phone turned). Not when the writing
  // has only just appeared.
  // As the writing's area gets wider or narrower, the lines above the one
  // being typed wrap anew and move it. The browser doesn't make up for that:
  // it stops keeping the text still when the size of what it scrolls is
  // worked out anew, as the sheet's is. So the line's place is noted while
  // the width stays, and the writing scrolls by as much as it moved.
  const errorBanner = useRef<HTMLDivElement>(null);
  const restoreBanner = useRef<HTMLDivElement>(null);
  const deletedBanner = useRef<HTMLDivElement>(null);
  const banners = useRef({
    height: 0,
    width: 0,
    top: 0,
    line: null as number | null,
    scroller: null as unknown,
  });
  /** How far down the writing the line being typed is, if it has a place. In
   *  whole pixels, as the banners' height below. */
  const lineAt = (scroller: HTMLElement) => {
    const at = caret.current();
    if (!at || at.bottom <= at.top) return null;
    const edge = scroller.getBoundingClientRect().top;
    return Math.round(at.top - edge + scroller.scrollTop);
  };
  /** Notes where the writing is, and the line being typed if it is on
   *  screen. Not once a new width has moved them, before they are put
   *  back. */
  const notePlace = useCallback(() => {
    const scroller = documentScroll.current;
    const last = banners.current;
    if (!scroller || scroller.clientWidth !== last.width) return;
    last.top = scroller.scrollTop;
    const line = lineAt(scroller);
    const seen =
      line !== null &&
      line >= last.top &&
      line < last.top + scroller.clientHeight;
    last.line = seen ? line : null;
  }, []);
  const noting = useRef(0);
  const notePlaceSoon = useCallback(() => {
    cancelAnimationFrame(noting.current);
    noting.current = requestAnimationFrame(notePlace);
  }, [notePlace]);
  const keepTextStill = useCallback(() => {
    const scroller = documentScroll.current;
    const last = banners.current;
    // In whole pixels, as scroll positions are in some browsers: so a
    // fraction never adds up over several changes.
    const height = Math.round(
      room(errorBanner.current) +
        room(restoreBanner.current) +
        room(deletedBanner.current),
    );
    let by = height - last.height;
    const same = scroller === last.scroller;
    last.height = height;
    last.scroller = scroller;
    if (!scroller) return;
    const rewrapped = scroller.clientWidth !== last.width;
    last.width = scroller.clientWidth;
    notePlaceSoon();
    if (!same) return;
    // Not where something else places the text: hyper focus, and focus
    // mode's move.
    if (
      rewrapped &&
      last.line !== null &&
      getComputedStyle(scroller).overflowAnchor !== "none"
    ) {
      const line = lineAt(scroller);
      if (line !== null) {
        last.top += line - last.line;
        last.line = line;
        scroller.scrollTo({ top: last.top, behavior: "instant" });
      }
    }
    if (!by) return;
    // As the writing grows, the browser may already have cut its scroll
    // short at the end: it goes on from where the writer had it. Elsewhere
    // it goes on from where the browser has it now, which may have kept the
    // text still itself as the writing above re-wrapped.
    const end = scroller.scrollHeight - scroller.clientHeight - 1;
    const top =
      by < 0 && scroller.scrollTop >= end ? last.top : scroller.scrollTop;
    // The line being typed, if it is on screen, would go under a growing
    // banner: the writing scrolls only as far as keeps it just below.
    const at = scroller.contains(document.activeElement) && caret.current();
    const edge = scroller.getBoundingClientRect().top + 8;
    if (at && by > 0 && at.bottom > edge) by = Math.min(by, at.top - edge);
    scroller.scrollTo({ top: top + by, behavior: "instant" });
  }, [notePlaceSoon]);
  useLayoutEffect(keepTextStill);
  useEffect(() => {
    if (!documentScroll.current) return;
    const sizes = new ResizeObserver(keepTextStill);
    sizes.observe(documentScroll.current);
    document.addEventListener("selectionchange", notePlaceSoon);
    return () => {
      sizes.disconnect();
      document.removeEventListener("selectionchange", notePlaceSoon);
    };
  }, [opened, keepTextStill, notePlaceSoon]);
  useEffect(() => {
    if (!phone || !app.current || !documentScroll.current) return;
    return followPhoneBars(app.current, documentScroll.current, () =>
      caret.current(),
    );
  }, [opened, phone]);
  // Re-render formatting controls when the caret moves, not only on edits.
  const format = useEditorState({
    editor: writing,
    selector: ({ editor: e }) =>
      e && !e.isDestroyed
        ? {
            bold: e.isActive("bold"),
            italic: e.isActive("italic"),
            // The innermost list around the caret, for the list button.
            list: (() => {
              const { $from } = e.state.selection;
              for (let d = $from.depth; d > 0; d--) {
                const name = $from.node(d).type.name;
                if (name === "bulletList" || name === "orderedList")
                  return name as "bulletList" | "orderedList";
              }
              return null;
            })(),
            blockquote: e.isActive("blockquote"),
            heading: e.isActive("heading")
              ? Number(e.getAttributes("heading").level) || 0
              : 0,
            link: linkAt(e.state),
            empty: e.state.selection.empty,
            focused: e.isFocused,
            canUndo: e.can().undo(),
            canRedo: e.can().redo(),
          }
        : null,
  });
  useEffect(() => {
    setLinkActionsDismissed(false);
  }, [format?.link]);
  const patch = (id: string, update: (d: WritingDoc) => WritingDoc) =>
    setWorkspace((w) => (w ? patchDoc(w, id, update) : w));
  useEffect(() => {
    setTitleDraft(doc?.title || "");
  }, [doc?.id, doc?.title]);
  useEffect(() => {
    if (dialog) setError("");
  }, [dialog?.type]);
  const selectDoc = (id: string, term?: string, record = true) => {
    const previous = latest.current?.activeId;
    setScroll(null);
    setGone(null);
    if (previous === id && !term && !scroll) {
      setDialog(null);
      setMenu(null);
      return;
    }
    if (record && previous && previous !== id && !goneDoc)
      setNavigation((old) => [...old, previous]);
    setFindVisible(false);
    setWorkspace((w) => (w ? { ...w, activeId: id } : w));
    setEditor(null);
    setSource(null);
    setSelection("");
    setMenu(null);
    setDialog(null);
    setPendingFind(term || null);
    if (window.innerWidth < 760) setSidebar(false);
  };
  /** Opens a folder as a Scroll: every file below it on one page. */
  function showScroll(folder: string) {
    if (scroll === folder) return;
    setScroll(folder);
    setScrollAt(null);
    setFindVisible(false);
    if (historyOpen) closeHistory(false);
    setPreviewId(null);
    setEditor(null);
    setSource(null);
    setSelection("");
    setMenu(null);
    setDialog(null);
    if (window.innerWidth < 760) setSidebar(false);
  }
  /** Saves one file of the open Scroll (ui/ScrollEditor.tsx), or of its
   *  Markdown view (ui/ScrollSource.tsx), which keeps Markdown as typed. */
  function saveFromScroll(save: ScrollSave | ScrollSourceSave) {
    const { id, markdown, before } = save;
    const visual = "content" in save;
    patch(id, (old) => {
      if (visual && !save.changed) return { ...old, content: save.content };
      // Written elsewhere since the Scroll read it: kept as a version.
      const kept =
        old.markdown !== before
          ? {
              ...old,
              revisions: recordRevision(old.revisions, {
                markdown: old.markdown,
                at: old.updated,
              }),
            }
          : old;
      return {
        ...kept,
        markdown,
        content: visual ? save.content : undefined,
        sourceAnchors: visual ? undefined : save.anchors,
        sourceOnlyReason: visual ? undefined : sourceOnlyReason(markdown),
        originalMarkdown: old.originalMarkdown ?? old.markdown,
        updated: new Date().toISOString(),
        revisions: autosaveRevisions(kept, markdown),
      };
    });
  }
  // The Scroll that was open on this device opens again; a folder that is
  // gone (deleted, or renamed in another tab) closes it.
  const scrollRestored = useRef(false);
  useEffect(() => {
    if (!workspace) return;
    const key = workspace.id ?? "";
    const known = allFolders(workspace);
    if (!scrollRestored.current) {
      scrollRestored.current = true;
      const folder = openScroll(key);
      if (
        folder &&
        isScrollFolder(folder, scrollMarks) &&
        known.includes(folder)
      )
        setScroll(folder);
      return;
    }
    // Gone, or no longer a Scroll: the file opens again.
    if (
      scroll &&
      (!known.includes(scroll) || !isScrollFolder(scroll, scrollMarks))
    )
      setScroll(null);
  }, [workspace?.docs, workspace?.folders, scrollMarks, scroll]);
  /** Switches a folder on or off as a Scroll, from its menu. Off on the
   *  open Scroll, the file the caret was in opens alone, saved as when
   *  leaving a Scroll. */
  function setScrollMark(folder: string, on: boolean) {
    if (!workspace) return;
    const next = setScrollFolder(workspace, folder, on);
    setWorkspace((w) => (w ? setScrollFolder(w, folder, on) : w));
    if (!scroll || isScrollFolder(scroll, next.scrollFolders ?? [])) return;
    flushTyping();
    const place = scrollSource
      ? scrollSourcePlace.current()
      : scrollEditor && !scrollEditor.isDestroyed
        ? visualPlace(scrollEditor)
        : null;
    if (place) selectDoc(place.id);
    else setScroll(null);
  }
  useEffect(() => {
    if (workspace && scrollRestored.current)
      setOpenScroll(workspace.id ?? "", scroll);
  }, [scroll]);
  function jump(id: string) {
    if (usingSource) source?.jump(id);
    else {
      const b = editor && getBlocks(editor).find((b) => b.id === id);
      if (b)
        editor!
          .chain()
          .focus()
          .setTextSelection(b.pos + 1)
          .scrollIntoView()
          .run();
    }
  }
  useEffect(() => {
    if (!pendingFind || !ready) return;
    const b = (
      usingSource ? source?.getBlocks() : editor ? getBlocks(editor) : []
    )?.find((b) => b.text.toLowerCase().includes(pendingFind.toLowerCase()));
    if (b) jump(b.id);
    setPendingFind(null);
  }, [pendingFind, editor, source]);
  function changed(
    id: string,
    markdown: string,
    content: JSONContent | undefined,
    next: Block[],
    raw: boolean,
  ) {
    patch(id, (old) => ({
      ...old,
      markdown,
      content,
      sourceAnchors: raw ? next : undefined,
      sourceOnlyReason: raw ? sourceOnlyReason(markdown) : undefined,
      originalMarkdown: old.originalMarkdown ?? old.markdown,
      updated:
        markdown !== old.markdown ? new Date().toISOString() : old.updated,
      revisions: autosaveRevisions(old, markdown),
    }));
  }
  function newFile(
    folder = "",
    title = "Untitled",
    markdown = "",
    revisions?: Revision[],
  ) {
    if (!workspace) return;
    // A file made here has no "original" from outside Faden.
    const { originalMarkdown: _, ...made } = makeDoc(
      uniqueTitle(workspace.docs, title, folder, makeDoc),
      folder,
      markdown,
    );
    const d = revisions?.length ? { ...made, revisions } : made;
    setWorkspace((w) => (w ? addFile(w, d, folder, revisions) : w));
    dialogReturnRow.current = d.id;
    // A new file in the open Scroll shows there, and the caret stays; any
    // other opens alone, ready to type in.
    if (!scroll || (folder !== scroll && !folder.startsWith(`${scroll}/`))) {
      setScroll(null);
      focusWhenReady.current = resumeWritingAfterDialog.current = true;
    }
    if (mobile) setSidebar(false);
    setTitleDraft(d.title);
    setEditor(null);
    setSource(null);
    setDialog(null);
    setMenu(null);
    setFilter("");
  }
  function renameDocument(id: string, title: string, folder?: string) {
    if (!workspace) return false;
    flushTyping();
    const plan = planRename(workspace, id, title, folder, words);
    if (!plan) return false;
    if (!plan.ok) {
      setError(plan.error);
      return false;
    }
    if (plan.unchanged) return true;
    const { after, update } = plan;
    setWorkspace((w) => (w ? update(w) : w));
    setEditorEpoch((v) => v + 1);
    setEditor(null);
    setSource(null);
    if (id === workspace.activeId) setTitleDraft(after.title);
    return true;
  }
  /** Renames or moves a folder with everything inside it; links follow. */
  function moveFolder(before: string, value: string) {
    if (!workspace) return false;
    flushTyping();
    const plan = planMoveFolder(workspace, before, value, words);
    if (!plan.ok) {
      setError(plan.error);
      return false;
    }
    if (plan.unchanged) return true;
    const { remap } = plan;
    setWorkspace(plan.workspace);
    setCollapsed((old) => old.map(remap));
    setScroll((open) => open && remap(open));
    remapScrollSources(workspace.id ?? "", remap);
    setEditorEpoch((v) => v + 1);
    setEditor(null);
    setSource(null);
    return true;
  }
  function saveFile(saveAs = false) {
    flushTyping();
    const active = latest.current?.docs.find(
      (d) => d.id === latest.current?.activeId,
    );
    if (active && desktop)
      trackFileSave(
        writeFile(active, saveAs),
        saveAs ? undefined : active.fileHandle,
      );
  }
  /** Resolves to false if it failed, which is shown. */
  async function writeFile(active: WritingDoc, saveAs: boolean) {
    if (!desktop) return true;
    try {
      const result =
        active.fileHandle && active.fileHash && !saveAs
          ? await desktop.saveFile(
              active.fileHandle,
              active.markdown,
              active.fileHash,
            )
          : await desktop.saveAs(`${active.title}.md`, active.markdown);
      if (result)
        patch(active.id, (old) => ({
          ...old,
          fileHash: result.hash,
          ...("handle" in result && typeof result.handle === "string"
            ? { fileHandle: result.handle }
            : {}),
        }));
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  }
  function addImported(
    picked: {
      name: string;
      folder: string;
      markdown: string;
      file?: DesktopFile;
    }[],
  ) {
    if (!latest.current || !picked.length) return;
    const input = picked.map((item) => ({
      ...item,
      folder: [importInto.current, item.folder].filter(Boolean).join("/"),
    }));
    for (const item of input)
      if (!validFolder(item.folder) || !validTitle(item.name))
        throw new Error("This file has an unsupported name or folder path.");
    flushTyping();
    // New documents are made once, so building twice gives the same result.
    const made = input.map((item) => ({
      ...makeDoc(item.name, item.folder, item.markdown),
      ...(item.file
        ? { fileHandle: item.file.handle, fileHash: item.file.hash }
        : {}),
    }));
    // Built from whatever workspace is newest when it applies: a backup
    // restored while the files were read, or an edit not yet rendered.
    setWorkspace((w) => (w ? addImportedTo(w, input, made, makeDoc) : w));
    setEditorEpoch((v) => v + 1);
    setEditor(null);
    setSource(null);
    setMenu(null);
    setFilter("");
    // On a phone, the imported file shows in place of the file sheet, as
    // when a file is chosen there.
    if (window.innerWidth < 760) setSidebar(false);
  }
  async function importFiles(files: FileList | null) {
    if (!files) return;
    try {
      const entries = [];
      for (const file of Array.from(files)) {
        if (!importable(file.name)) continue;
        const read = await readImport({
          name: file.name,
          relativePath: file.webkitRelativePath ?? "",
          size: file.size,
          bytes: () => file.arrayBuffer(),
        });
        if (!read.ok) throw new Error(read.error);
        entries.push(read.entry);
      }
      if (!entries.length)
        throw new Error("Choose Markdown or plain-text files.");
      addImported(entries);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      if (importInput.current) importInput.current.value = "";
      if (folderInput.current) folderInput.current.value = "";
    }
  }
  async function openNative(folder = false) {
    try {
      const files = await (folder
        ? desktop!.pickFolder()
        : desktop!.pickFiles());
      addImported(
        files.map((file) => ({
          name: importName(file.name),
          folder: importFolder(file.relativePath),
          markdown: file.content,
          file,
        })),
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function openLink(href: string) {
    if (!doc || !workspace) return;
    if (isExternalLink(href)) {
      window.open(href, "_blank", "noopener,noreferrer");
      return;
    }
    const target = resolveDocumentLink(href, doc, workspace.docs);
    if (target) {
      if (target.id !== doc.id) selectDoc(target.id);
      else setError("");
    } else
      setError(
        `This link does not match a file. Check the file name and ${words.folder} path.`,
      );
  }
  function openLinkDialog() {
    if (!ready) return;
    linkTarget.current = null;
    let label = selection,
      href = "";
    if (!showingSource && writing) {
      href = linkAt(writing.state) || "";
      // Editing an existing link covers the whole link, not just the caret.
      if (href) writing.chain().extendMarkRange("link").run();
      const { from, to, empty } = writing.state.selection;
      if (!empty) {
        label = writing.state.doc.textBetween(from, to, " ");
        linkTarget.current = { from, to, label, href };
      }
    }
    setLinkLabel(label);
    setLinkAddress(href);
    openWriterDialog({ type: "link", value: "" });
  }
  // The text gets the focus once the dialog has closed. Tiptap's `focus()` would
  // give it once more a frame later, and put the caret back over the next key.
  // Phones may show their keyboard only for a focus inside the tap.
  const focusInTap = () => {
    if (isiOS() || isAndroid()) writing?.view.dom.focus();
  };
  function removeLink() {
    const target = linkTarget.current;
    focusInTap();
    if (writing && target)
      writing
        .chain()
        .setTextSelection(target)
        .unsetLink()
        .setTextSelection(target.to)
        .run();
    resumeWritingAfterDialog.current = true;
    setDialog(null);
  }
  function insertLink(href: string, label = linkLabel) {
    if (!doc || !href.trim()) return;
    const value = href.trim();
    if (!allowedLinkScheme(value)) {
      dialogRefused.current = true;
      setError("Use a document link, an https address, or an email link.");
      return;
    }
    if (showingSource) source?.insertLink(label || value, value);
    else if (writing) {
      focusInTap();
      const target = linkTarget.current;
      const text = label.trim() ? label : target?.label || value;
      if (target && text === target.label)
        // Same text: keep its other formatting and change only the address.
        writing
          .chain()
          .setTextSelection(target)
          .setLink({ href: value })
          .setTextSelection(target.to)
          .run();
      else
        writing
          .chain()
          .insertContentAt(target ?? writing.state.selection, {
            type: "text",
            text,
            marks: [{ type: "link", attrs: { href: value } }],
          })
          .run();
    }
    linkTarget.current = null;
    resumeWritingAfterDialog.current = true;
    setDialog(null);
  }
  function goBack() {
    const items = [...navigation];
    let id: string | undefined;
    while (items.length) {
      const candidate = items.pop()!;
      if (
        workspace?.docs.some((d) => d.id === candidate) &&
        candidate !== doc?.id
      ) {
        id = candidate;
        break;
      }
    }
    setNavigation(items);
    if (id) selectDoc(id, undefined, false);
  }
  /** Applies a settings edit (from Settings or a shortcut) to the newest settings. */
  /** Applies a history cleanup to the newest workspace, and saves it. */
  function changeHistory(change: (w: Workspace) => Workspace) {
    setWorkspace((w) => (w ? change(w) : w));
  }
  /** "Keep automatic versions for…": older ones go at once. */
  function keepVersionsFor(days: number) {
    setVersionRetention(days);
    changeHistory(
      (w) =>
        cleanUpHistory(
          { ...w, settings: { ...w.settings, keepVersionsDays: days } },
          days,
        ).workspace,
    );
  }
  /** "Remove automatic versions older than…", for one file or all. */
  function removeOldVersions(days: number, docId?: string) {
    changeHistory((w) => cleanUpHistory(w, days, docId).workspace);
  }
  function updateSettings(
    apply: (settings: Workspace["settings"]) => Workspace["settings"],
  ) {
    // Applied to the newest settings, so it can't undo a change queued
    // meanwhile (a restore, the custom CSS shortcut).
    setWorkspace((w) => (w ? { ...w, settings: apply(w.settings) } : w));
  }
  const focusText = useRef(() => {});
  focusText.current = () => {
    if (showingSource) source?.focus();
    else if (writing && !writing.isDestroyed) writing.view.focus();
  };
  /**
   * Back to the text, at once: what just closed (or `close` closes) is first
   * taken off the page, and the editor is the one shown after that. Waiting
   * for a frame instead would lose the next key on a busy page, or take the
   * focus back from wherever it had gone meanwhile. Never while rendering or
   * in an effect.
   */
  /** The writing takes the focus as focus mode starts: the caret stays
   *  where it was when that line is on screen, or goes to the end of the
   *  paragraph in the middle of the screen. */
  const focusForFocusMode = useRef(() => {});
  focusForFocusMode.current = () => {
    if (showingSource || !writing || writing.isDestroyed) {
      focusText.current();
      return;
    }
    const view = writing.view;
    const area = view.dom.closest(".document-scroll")?.getBoundingClientRect();
    const { selection, doc } = view.state;
    // At the very start, where a file opens: never placed by the writer.
    const unplaced =
      selection.empty && selection.head === Selection.atStart(doc).head;
    if (area) {
      const head = view.coordsAtPos(selection.head);
      if (unplaced || head.bottom < area.top || head.top > area.bottom) {
        const sheet = view.dom.getBoundingClientRect();
        const middle = (area.top + area.bottom) / 2;
        // A short file ends above the middle: its last paragraph.
        const at = view.posAtCoords({
          left: (sheet.left + sheet.right) / 2,
          top: Math.max(sheet.top + 1, Math.min(middle, sheet.bottom - 1)),
        });
        if (at) {
          const place = view.state.doc.resolve(at.pos);
          const end = place.parent.isTextblock ? place.end() : at.pos;
          view.dispatch(
            view.state.tr.setSelection(
              TextSelection.near(view.state.doc.resolve(end), -1),
            ),
          );
        }
      }
    }
    view.focus();
  };
  function focusWriting(close = () => {}) {
    flushSync(close);
    focusText.current();
  }
  const focusBeforeReplace = useRef<HTMLElement | null>(null);
  /**
   * For Replace in all files and Export: as `focusWriting`, but not into text
   * behind a dialog, file list or menu still open, or a version previewed.
   * That gets the focus instead, where it was before Replace if it was there.
   */
  function closeOver(close: () => void) {
    flushSync(close);
    const layer = [
      ...document.querySelectorAll<HTMLElement>(
        ':is([data-slot="dialog-content"], [data-slot="sheet-content"], [data-slot="select-content"])[data-state="open"]',
      ),
    ].at(-1);
    const preview = document.querySelector<HTMLElement>(
      ".version-banner-title",
    );
    if (!layer) return preview ? preview.focus() : focusText.current();
    if (layer.contains(document.activeElement)) return;
    layer.focus();
    const before = focusBeforeReplace.current;
    if (layer.contains(before)) before?.focus();
  }
  /** For a window that couldn't be loaded: the focus goes back too, unless
   *  the writer has it somewhere. */
  function closeMissing(close: () => void) {
    if (focusMovedOn()) close();
    else closeOver(close);
  }
  function closeFind() {
    setFindVisible(false);
    focusWriting();
  }
  function openFind(replace = false) {
    // Opening a panel leaves focus mode, in the same move.
    const inFocus = focusNow.current;
    setFocus(false, false);
    if (inFocus) findEndedFocus.current = true;
    setFindVisible(true);
    setFindRequest((r) => ({ replace, n: r.n + 1 }));
  }
  function openProjectReplace(options?: Partial<ReplaceOptions>) {
    flushTyping();
    setMenu(null);
    if (!projectReplace)
      focusBeforeReplace.current = document.activeElement as HTMLElement | null;
    setProjectReplace({ query: "", replacement: "", ...options });
  }
  const preview = historyDoc && findVersion(historyDoc, previewId);
  // While a version is shown, find stays in view but rests, at any width,
  // so it can never change the hidden text.
  const findPaused = !!preview;
  // Find and version history slide out before they go (useLeaving.ts).
  const findLeaving = useLeaving(findVisible ? true : null);
  const historyLeaving = useLeaving(historyOpen ? historyRound : null);
  const patchComments: PatchComments = (id, update) =>
    patch(id, (d) => ({ ...d, comments: update(d.comments) }));
  // Undefined while comments are turned off (flags.ts). Their passages are
  // followed either way.
  const Comments = flagged.comments;
  const dictates = !!Dictation && !preview && !goneDoc;
  // In Markdown the writer types the marks: there the bar has only what a
  // phone shows nowhere else, and a computer has no bar.
  const barShown =
    (!focus || !mobile) &&
    toolbar &&
    !preview &&
    !goneDoc &&
    (mobile || !showingSource);
  const commentTracker = useCommentTracking({
    doc,
    editor,
    patchComments,
    dropUnwritten: !!Comments,
  });
  // A Scroll's comments follow each file's own text (commentTracking.ts).
  const scrollTracker = useScrollCommentTracking(
    () => latest.current?.docs ?? [],
    patchComments,
  );
  // The open Scroll's files, in page order, for their comments.
  const scrollFiles = useMemo(
    () =>
      scroll && workspace
        ? treeDocs(workspace).filter(
            (d) => folderInScroll(scroll, d.folder) !== null,
          )
        : null,
    [scroll, workspace?.docs, workspace?.folders, workspace?.order],
  );
  // Where words are dictated: nowhere in a Scroll with no files, nor in an
  // editor that React's strict mode is about to make again.
  const dictated =
    writing?.isDestroyed || (scroll && !scrollFiles?.length)
      ? null
      : showingSource
        ? source
        : writing;
  const comments = Comments?.useComments({
    doc,
    scroll:
      scroll && scrollFiles ? { folder: scroll, files: scrollFiles } : null,
    editor: scroll ? scrollEditor : editor,
    usingSource: scroll ? scrollSource : usingSource,
    previewing: !!preview || !!goneDoc,
    focusMode: focus,
    findOpen: findVisible,
    historyOpen,
    // Comments take its place, and the focus.
    closeHistory: () => historyOpen && closeHistory(false),
    scroller: documentScroll,
    patchComments,
    tracker: scroll ? scrollTracker : commentTracker,
  });
  // AI proofreading (src/ui/proofreadScreen.tsx, loaded on first use)
  // reaches the documents and the open editor through this.
  // In a Scroll it reaches the file the caret is in, and only in the
  // Scroll's usual view: its Markdown view has no proofreading.
  const proofreadDoc = scroll
    ? scrollSource
      ? undefined
      : scrollFile
    : goneDoc
      ? undefined
      : doc;
  const proofreadView = useMemo<ProofreadView | null>(() => {
    if (scroll) {
      if (!scrollEditor || !proofreadDoc) return null;
      proofreadInScroll(scrollEditor, proofreadDoc.id);
      return { kind: "visual", editor: scrollEditor, docId: proofreadDoc.id };
    }
    return usingSource
      ? (source && doc && { kind: "source", source, docId: doc.id }) || null
      : (editor && doc && { kind: "visual", editor, docId: doc.id }) || null;
  }, [
    scroll,
    scrollEditor,
    proofreadDoc?.id,
    usingSource,
    source,
    editor,
    doc?.id,
  ]);
  // Away from a phone the right-hand panels take turns: proofreading's panel puts
  // version history, find and the comments list away, and each of them
  // puts it away.
  const proofreadShown = useProofreadPanelShown();
  const proofreadHelper = useProofreadView(
    proofreadDoc?.id ?? "",
    proofreadDoc?.markdown ?? "",
  );
  useEffect(() => {
    if (!viewsCard || !proofreadShown) return;
    if (historyOpen) closeHistory(false);
    setFindVisible(false);
    if (comments?.panelOpen) comments.setPanelOpen(false);
  }, [proofreadShown]);
  // Also when the window widens past a phone's with another panel
  // already open: that one stays.
  const otherPanel = historyOpen || findVisible || !!comments?.panelOpen;
  useEffect(() => {
    if (viewsCard && otherPanel) showProofreadPanel(false);
  }, [otherPanel, viewsCard]);
  // Focus mode shows only the writing: entering it puts the side panels
  // away, and opening one (by its shortcut) leaves focus mode. Both before
  // the page is drawn, as part of the same move (focusMotion.ts).
  // The panels focus mode put away, shown again as it ends.
  const beforeFocus = useRef<{
    history: boolean;
    find: boolean;
    comments: boolean;
    proofread: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    if (!focus) return;
    beforeFocus.current = {
      history: historyOpen,
      find: findVisible,
      comments: !!comments?.panelOpen,
      proofread: proofreadShown,
    };
    const inPanel = document.activeElement?.closest(
      ".history-panel, .document-find, .comments-panel, .proofread-panel",
    );
    // A note being written goes too: its passage, still selected, mustn't
    // be what the next key replaces.
    const noting = !!comments?.editing;
    const writingIn = scroll ? scrollEditor : editor;
    if (noting && writingIn && !writingIn.isDestroyed)
      writingIn.commands.setTextSelection(writingIn.state.selection.to);
    if (historyOpen) closeHistory(false);
    setFindVisible(false);
    comments?.setPanelOpen(false);
    showProofreadPanel(false);
    if (inPanel || noting) focusWriting();
  }, [focus]);
  /** The panels focus mode put away, shown again; the writing keeps the
   *  focus when it had it. */
  function showPanelsAgain(refocus: boolean) {
    const was = beforeFocus.current;
    beforeFocus.current = null;
    if (!was) return;
    const writing = !!document.activeElement?.closest(".tiptap, .cm-editor");
    if (was.history && !historyOpen) {
      setHistoryRound((n) => n + 1);
      setHistoryOpen(true);
    }
    if (was.find && !findVisible) {
      setFindRequest((r) => ({ ...r, quiet: true }));
      setFindVisible(true);
    }
    if (was.comments) comments?.setPanelOpen(true);
    // The review and another panel are open together only on a phone's
    // width. Where they take turns (focus mode's full screen makes the
    // window wide), the other one stays, as when a window widens: both at
    // once would put each other away.
    const other = was.history || was.find || was.comments;
    if (was.proofread && !(viewsCard && other)) showProofreadPanel(true);
    // Version history and the comments list take the focus to their
    // heading as they open, which can be late (their code loads, or focus
    // mode ended with the browser's full screen): the writing takes it
    // back for a moment.
    // Only the panels brought back, and only until the writer clicks or
    // presses a key (opening a panel themselves).
    if (refocus && writing && (was.history || was.comments)) {
      setTimeout(() => focusText.current());
      const headings = [
        was.history && "#history-panel-title",
        was.comments && "#comments-panel-title",
      ].filter(Boolean);
      const back = (event: FocusEvent) => {
        if ((event.target as Element).matches(headings.join(", ")))
          focusText.current();
      };
      const stop = () => {
        document.removeEventListener("focusin", back);
        document.removeEventListener("pointerdown", stop, true);
        document.removeEventListener("keydown", stop, true);
      };
      document.addEventListener("focusin", back);
      document.addEventListener("pointerdown", stop, true);
      document.addEventListener("keydown", stop, true);
      setTimeout(stop, 1000);
    }
  }
  panelsAgain.current = showPanelsAgain;
  const sidePanel = otherPanel || proofreadShown;
  useLayoutEffect(() => {
    // The panel just opened keeps the focus it takes.
    if (sidePanel && focus) setFocus(false, false);
  }, [sidePanel]);
  /** The part that shows the view a switch goes to. (A file's visual editor
   *  is always there.) */
  const otherView = !scroll
    ? SourceEditor
    : scrollSource
      ? ScrollEditor
      : ScrollSource;
  const loadCaretPlaces = () =>
    import("./ui/proofreadPlaces").then(
      (places) => void (caretPlaces.current = places),
      () => {},
    );
  /** Loads what a switch to the other view needs: that view, and the
   *  caret's map. */
  const loadOtherView = () =>
    Promise.all([otherView.preload(), loadCaretPlaces()]);
  /** With what the switch needs loaded: false while it loads, and `then`
   *  runs once it has. If the view can't be loaded, the one open stays. */
  function otherViewReady(then: () => void, focus: boolean): boolean {
    if (caretPlaces.current !== null && otherView.loaded()) return true;
    // Typing meanwhile goes on in the text: on the button it would be lost.
    if (focus) focusText.current();
    // Only for what is still open: not once the writer has moved on.
    const asked = openView.current;
    const view = otherView;
    loadOtherView().then(() => {
      caretPlaces.current ??= false;
      if (!view.loaded()) return view.missing();
      // In one go, as by a click: no key can come between the two views.
      if (openView.current === asked) flushSync(then);
    });
    return false;
  }
  /** The visual editor's caret as an offset in `markdown`, or null. */
  function caretOffset(visual: Editor, markdown: string): number | null {
    return caretPlaces.current
      ? caretPlaces.current.caretInMarkdown(visual, markdown)
      : null;
  }
  /** Puts the caret of a visual editor just made back where it was in the
   *  other view, if a switch to it was for this file. */
  function caretBack(visual: Editor, id: string) {
    const caret = switchCaret.current;
    if (caret?.id !== id || !caretPlaces.current) return;
    if (scroll) proofreadInScroll(visual, id);
    const pos = caretPlaces.current.editorPosOf(
      visual,
      markdownOf(id),
      caret.offset,
    );
    // No edit of the writer's: nothing to save or undo.
    if (pos !== null)
      visual
        .chain()
        .setMeta("addToHistory", false)
        .setTextSelection(pos)
        .scrollIntoView()
        .run();
    forgetCaret(caret);
  }
  /** Kept until the view is drawn: a view made twice in a row (React's
   *  checks while developing) goes there too. */
  function forgetCaret(caret: { id: string; offset: number }) {
    requestAnimationFrame(() => {
      if (switchCaret.current === caret) switchCaret.current = null;
    });
  }
  const markdownOf = (id: string) =>
    latest.current?.docs.find((d) => d.id === id)?.markdown ??
    workspace?.docs.find((d) => d.id === id)?.markdown ??
    "";
  /** Where the caret's line is on screen, in the view ready last. */
  const caretLine = useRef<() => number | null>(() => null);
  /** What only taking over needs, loaded before the first time. */
  const takingOver = useRef<{
    movedOffset: typeof import("./core/movedOffset").movedOffset;
    forgetUndo: typeof import("./ui/forgetUndo").forgetUndo;
    DeletedElsewhere: typeof import("./ui/DeletedElsewhere").default;
  }>(null);
  const otherTabs = useRef<
    Pick<Parameters<typeof watchOtherTabs>[1], "prepare" | "ready" | "show">
  >(null!);
  const toggles = useRef({ toggleSource, toggleScrollSource });
  /** The file or Scroll open now, and in which view. */
  const openView = useRef("");
  openView.current = scroll
    ? `scroll:${scroll}:${scrollSource}`
    : `file:${doc?.id}:${usingSource}`;
  /** Between a Scroll and its Markdown view, at the same place. */
  function toggleScrollSource(loaded = false) {
    if (!scroll) return;
    if (
      !loaded &&
      !otherViewReady(() => toggles.current.toggleScrollSource(true), true)
    )
      return;
    // The other view opens on the text as typed so far.
    flushTyping();
    // And takes the focus, so typing goes on in it.
    focusWhenReady.current = true;
    let place = scrollSource
      ? scrollSourcePlace.current()
      : scrollEditor && !scrollEditor.isDestroyed
        ? visualPlace(scrollEditor)
        : null;
    if (place && scrollEditor && !scrollSource) {
      proofreadInScroll(scrollEditor, place.id);
      const offset = caretOffset(scrollEditor, markdownOf(place.id));
      place = offset === null ? place : { ...place, offset };
    }
    // Back in the usual view, the caret goes to its words once it's made.
    switchCaret.current =
      scrollSource && place?.offset !== undefined
        ? { id: place.id, offset: place.offset }
        : null;
    setScrollAt(place);
    setShowsScrollSource(workspace?.id ?? "", scroll, !scrollSource);
    setSourceViews((n) => n + 1);
    setScrollEditor(null);
    setSource(null);
    setSelection("");
  }
  /** Between the visual editor and the Markdown source. */
  function toggleSource(focus = true, loaded = false) {
    if (!doc) return;
    if (
      !loaded &&
      !otherViewReady(() => toggles.current.toggleSource(focus, true), focus)
    )
      return;
    // The source opens on the text as typed so far.
    flushTyping();
    // And takes the focus, so typing goes on in it.
    focusWhenReady.current = focus;
    const markdown =
      latest.current?.docs.find((d) => d.id === doc.id)?.markdown ??
      doc.markdown;
    // With the caret at the same words.
    const offset = usingSource
      ? (source?.getSelection().from ?? null)
      : editor
        ? caretOffset(editor, markdown)
        : null;
    switchCaret.current = offset === null ? null : { id: doc.id, offset };
    // The blocks as the visual editor has them, for the source
    // to keep: held here, not written, until the writer edits.
    switched.current =
      !usingSource && editor
        ? {
            id: doc.id,
            anchors: anchorsForSource(editor, markdown),
          }
        : null;
    setShowsSource(doc.id, !showsSource(doc.id));
    setEditor(null);
    setSource(null);
    setEditorEpoch((v) => v + 1);
  }
  toggles.current = { toggleSource, toggleScrollSource };
  /** Taking over what another tab saved (platform/otherTabs.ts). */
  otherTabs.current = {
    prepare: async () => {
      if (!caretPlaces.current) await loadCaretPlaces();
      if (takingOver.current) return;
      const parts = await Promise.all([
        import("./core/movedOffset"),
        import("./ui/forgetUndo"),
        import("./ui/DeletedElsewhere"),
      ]).catch(() => null);
      if (parts)
        takingOver.current = {
          ...parts[0],
          ...parts[1],
          DeletedElsewhere: parts[2].default,
        };
    },
    // Not while the writer is in the middle of something that isn't in the
    // writing yet: a composed character, dictation, a note, a field, a
    // dialog or a menu. The trash and a phone's file list only show what
    // there is, and must show it as it is now. Nor without its parts: then
    // this tab stays behind, and never saves over the other.
    ready() {
      const field = document.activeElement?.closest("input, textarea");
      return !(
        !takingOver.current ||
        (writing && !writing.isDestroyed && writing.view.composing) ||
        source?.view.composing ||
        Dictation?.dictationActive() ||
        comments?.editing ||
        (field && !field.closest(".file-search, .document-find")) ||
        document.querySelector(
          '[role="dialog"]:not(.history-panel, .comments-panel, .trash-window, :has(> .sidebar)), [role="alertdialog"], [role="menu"], [role="listbox"]',
        )
      );
    },
    show(tell, before, after, deletedOn) {
      // Still deleted, or back (above).
      if (goneDoc)
        return flushSync(() => {
          tell();
          setGone((g) => g && { ...g, next: after.activeId });
        });
      // The file the caret is in: it stays at its words, and its line where
      // it was on screen, or the page if the line isn't there.
      const place = !scroll
        ? { id: before.activeId, block: 0 }
        : scrollSource
          ? scrollSourcePlace.current()
          : scrollEditor && !scrollEditor.isDestroyed
            ? visualPlace(scrollEditor)
            : null;
      const was = before.docs.find((d) => d.id === place?.id);
      const now = after.docs.find(
        (d) => d.id === (scroll ? place?.id : after.activeId),
      );
      const same = !!was && was.id === now?.id;
      let offset: number | null = null;
      // Deleted there: it stays on the page, unless there is nothing to keep.
      const deleted =
        !scroll &&
        !!was &&
        !same &&
        !!(was.markdown.trim() || was.revisions?.length);
      if (deleted || (same && was.markdown !== now.markdown)) {
        if (scroll && scrollEditor && !scrollSource)
          proofreadInScroll(scrollEditor, was.id);
        offset = scrollSource
          ? (scrollSourcePlace.current()?.offset ?? null)
          : usingSource
            ? (source?.getSelection().from ?? null)
            : writing
              ? caretOffset(writing, was.markdown)
              : null;
      }
      const scroller = documentScroll.current;
      const top = scroller?.scrollTop ?? 0;
      if (deleted) {
        const focused = document.activeElement?.closest<HTMLElement>(
          ".tiptap, .cm-content",
        );
        focused?.blur();
        flushSync(() => {
          tell();
          setError((message) => (message === NEWER_SAVED ? "" : message));
          setGone({
            doc: was,
            next: after.activeId,
            caret: offset,
            focus: !!focused,
            on: deletedOn?.get(was.id),
          });
          // Drawn anew: the browser's own Undo reaches what was typed, also
          // without the focus.
          setEditorEpoch((v) => v + 1);
          setFindVisible(false);
          setHistoryOpen(false);
          setPreviewId(null);
          setEditor(null);
          setSource(null);
          setSelection("");
        });
        scroller?.scrollTo({ top, behavior: "instant" });
        return;
      }
      const caret =
        same && offset !== null
          ? {
              id: now.id,
              offset: takingOver.current!.movedOffset(
                was.markdown,
                now.markdown,
                offset,
              ),
            }
          : null;
      const line = ready ? caretLine.current() : null;
      const area = scroller?.getBoundingClientRect();
      const seen =
        line !== null && !!area && line >= area.top && line < area.bottom;
      // At once: no key can come between the writing and the page.
      flushSync(() => {
        tell();
        setError((message) => (message === NEWER_SAVED ? "" : message));
        if (scroll) {
          // A Scroll reads its files again by itself, or, in Markdown, is
          // drawn again if its files or their names changed.
          focusWhenReady.current =
            scrollSource && !!document.activeElement?.closest(".cm-content");
          if (scrollSource && caret)
            setScrollJump((last) => ({
              place: { ...caret, block: 0 },
              round: (last?.round ?? 0) + 1,
            }));
        } else if (
          !same ||
          was.markdown !== now.markdown ||
          JSON.stringify(was.content) !== JSON.stringify(now.content)
        ) {
          // The file opens anew. If it was deleted there, another does,
          // without the focus: keys pressed now aren't meant for it.
          switchCaret.current = caret;
          focusWhenReady.current =
            same && !!document.activeElement?.closest(".tiptap, .cm-content");
          setEditorEpoch((v) => v + 1);
          setEditor(null);
          setSource(null);
          setSelection("");
        }
      });
      if (scroll) {
        focusWhenReady.current = false;
        // Reading a file again is a step of undo there. Undo must never take
        // back, and save over, what the other tab wrote: it starts afresh, as
        // in a file opened anew.
        const texts = new Map(before.docs.map((d) => [d.id, d.markdown]));
        const read = after.docs.some(
          (d) =>
            folderInScroll(scroll, d.folder) !== null &&
            texts.has(d.id) &&
            texts.get(d.id) !== d.markdown,
        );
        if (read && scrollSource) {
          source?.forgetUndo();
          // For the Undo button, which asks as it is drawn.
          setSourceViews((n) => n + 1);
        } else if (read && scrollEditor && !scrollEditor.isDestroyed)
          takingOver.current!.forgetUndo(scrollEditor.view);
      }
      if (scroll && caret && !scrollSource && scrollEditor) {
        switchCaret.current = caret;
        caretBack(scrollEditor, caret.id);
      }
      if (!same) return;
      scroller?.scrollTo({ top, behavior: "instant" });
      const moved = seen ? caretLine.current() : null;
      if (moved !== null)
        scroller?.scrollBy({ top: moved - line!, behavior: "instant" });
    },
  };
  /** Proofreading's way to the Markdown source, for fixes the visual
   *  editor can't make: from a Scroll, the file opens on its own there. */
  function openProofreadSource() {
    if (scroll) {
      if (!scrollFile) return;
      flushTyping();
      setShowsSource(scrollFile.id, true);
      setSourceViews((n) => n + 1);
      selectDoc(scrollFile.id);
    } else if (!usingSource) toggleSource(false);
  }
  const proofreadApp = useRef({
    view: proofreadView,
    open: proofreadDoc?.id,
    scroll: !!scroll,
    patch,
    openSettings,
    openHistory,
    openSource: openProofreadSource,
  });
  proofreadApp.current = {
    view: proofreadView,
    open: proofreadDoc?.id,
    scroll: !!scroll,
    patch,
    openSettings,
    openHistory,
    openSource: openProofreadSource,
  };
  useEffect(() => {
    setProofreadHost({
      docs: () => latest.current?.docs ?? [],
      subscribeDocs: (changed) => session.subscribe(changed),
      // In a Scroll, the file the caret is in.
      openId: () =>
        proofreadApp.current.scroll
          ? (proofreadApp.current.open ?? null)
          : (latest.current?.activeId ?? null),
      view: () => proofreadApp.current.view,
      applyClosed: (id, before, after) => {
        if (latest.current?.docs.find((d) => d.id === id)?.markdown !== before)
          return false;
        // As Replace in all files changes a closed document.
        proofreadApp.current.patch(id, (old) =>
          old.markdown !== before
            ? old
            : {
                ...old,
                markdown: after,
                content: undefined,
                sourceAnchors: undefined,
                sourceOnlyReason: sourceOnlyReason(after),
                originalMarkdown: old.originalMarkdown ?? old.markdown,
                updated: new Date().toISOString(),
                // The text from before is always a version here, even if
                // one was taken moments ago: no editor's undo holds it.
                revisions: recordRevision(old.revisions, {
                  markdown: old.markdown,
                  at: old.updated,
                }),
              },
        );
        return true;
      },
      openAiSettings: () => proofreadApp.current.openSettings("ai"),
      keepVersion: (id) =>
        proofreadApp.current.patch(id, (old) => ({
          ...old,
          revisions: recordRevision(old.revisions, {
            markdown: old.markdown,
            at: old.updated,
          }),
        })),
      openHistory: () => proofreadApp.current.openHistory(),
      openSource: () => proofreadApp.current.openSource(),
    });
  }, []);
  const Proofreading = useProofreadingLoaded();
  // The writing's scroll position, kept while a version is previewed.
  const scrollBeforePreview = useRef(0);
  const [historyNotice, setHistoryNotice] = useState("");
  // The new file's text takes focus once its editor is ready (duplicate).
  const focusWhenReady = useRef(false);
  useEffect(() => setPreviewId(null), [historyDoc?.id]);
  useEffect(() => {
    // The previewed version was removed (its name taken off an old one).
    if (previewId && !preview) {
      setPreviewId(null);
      requestAnimationFrame(() => {
        documentScroll.current?.scrollTo(0, scrollBeforePreview.current);
        document.getElementById("history-panel-title")?.focus();
      });
    }
  }, [previewId, preview]);
  useEffect(() => {
    if (!historyNotice) return;
    const timer = setTimeout(() => setHistoryNotice(""), 8000);
    return () => clearTimeout(timer);
  }, [historyNotice]);
  function focusVersionRow(id: string) {
    const row = document.querySelector<HTMLElement>(
      `[data-version-id="${CSS.escape(id)}"] .history-row-main`,
    );
    (row || document.getElementById("history-panel-title"))?.focus();
  }
  function showPreview(id: string) {
    const scroller = documentScroll.current;
    if (!previewId && scroller)
      scrollBeforePreview.current = scroller.scrollTop;
    setPreviewId(id);
    // A preview is read only: find would count and replace the hidden text.
    // With the views card it stays in view but rests (findPaused).
    if (!viewsCard) setFindVisible(false);
    requestAnimationFrame(() => documentScroll.current?.scrollTo(0, 0));
  }
  function openHistory() {
    // A Scroll with no file has no versions.
    if (!historyDoc) return;
    // The panel compares versions with the text as typed so far.
    flushTyping();
    // A fresh panel each time, even over one still sliding out.
    if (!historyOpen) setHistoryRound((n) => n + 1);
    setFocus(false, false);
    setHistoryOpen(true);
    setMenu(null);
  }
  function closeHistory(refocus = true) {
    if (previewId) exitPreview(false);
    setHistoryOpen(false);
    if (refocus) focusWriting();
  }
  function exitPreview(refocus = true) {
    const id = previewId;
    setPreviewId(null);
    requestAnimationFrame(() => {
      documentScroll.current?.scrollTo(0, scrollBeforePreview.current);
      if (!refocus) return;
      if (historyOpen && id) focusVersionRow(id);
      else focusWriting();
    });
  }
  /** Esc steps back: preview first, then the panel (version history or
   *  comments, which take turns in the same place), then an open comment. */
  function escapeHistory() {
    if (preview) exitPreview();
    else if (historyOpen) closeHistory();
    else if (comments?.escape()) focusWriting();
    else return false;
    return true;
  }
  function restore(version: Version) {
    const doc = historyDoc;
    if (!doc) return;
    // In a Scroll, its text as typed so far is saved first: the version
    // then replaces it, and the replaced text is kept as a version.
    if (scroll) flushTyping();
    skipCounting(version.markdown);
    const result = restoreVersion(
      doc,
      version.markdown,
      `“${versionTitle(version)}”`,
    );
    // A command, not typing: saved with the workspace.
    patch(doc.id, (d) =>
      workspaceSave({
        ...d,
        ...restoreVersion(d, version.markdown, `“${versionTitle(version)}”`),
        content: undefined,
        sourceAnchors: undefined,
        sourceOnlyReason: sourceOnlyReason(version.markdown),
      }),
    );
    setHistoryNotice(
      (result.savedAs
        ? `Restored ${versionTitle(version)}. The text it replaced is saved as “${result.savedAs}”.`
        : `Restored ${versionTitle(version)}.`) +
        (desktop && doc.fileHandle
          ? " Save to update the file on your computer."
          : ""),
    );
    setPreviewId(null);
    if (scroll)
      // The Scroll reads that file again, its other files untouched, and
      // the caret goes to the file's start.
      setScrollJump((last) => ({
        place: { id: doc.id, block: 0 },
        round: (last?.round ?? 0) + 1,
      }));
    else {
      setEditorEpoch((v) => v + 1);
      setEditor(null);
      setSource(null);
    }
    requestAnimationFrame(() => {
      if (!scroll) documentScroll.current?.scrollTo(0, 0);
      if (historyOpen) document.getElementById("history-panel-title")?.focus();
    });
  }
  function duplicateVersion(version: Version) {
    const doc = historyDoc;
    if (!doc) return;
    const title = versionFileTitle(doc.title, version);
    const history = forkHistory(doc.revisions, version);
    newFile(doc.folder, title, version.markdown, history);
    setHistoryNotice(
      history.length
        ? `Duplicated ${versionTitle(version)} as a new file, with its ${history.length === 1 ? "earlier version" : `${history.length} earlier versions`}.`
        : `Duplicated ${versionTitle(version)} as a new file.`,
    );
  }
  function editorReady(focusable: EditorView | SourceHandle) {
    caretLine.current = () =>
      "coordsAtPos" in focusable
        ? focusable.isDestroyed
          ? null
          : focusable.coordsAtPos(focusable.state.selection.head).top
        : (focusable.caret()?.top ?? null);
    if (!focusWhenReady.current) return;
    // At once: a key pressed before the next frame would be lost. But not
    // where the focus is there already: taking it again would put back the
    // editor's caret over a selection just made.
    if (!focusable.hasFocus()) focusable.focus();
    // An editor can be made twice in a row (React's development checks
    // do): the one made last takes the focus too.
    requestAnimationFrame(() => {
      focusWhenReady.current = false;
    });
  }
  function saveShortcut() {
    flushTyping();
    // Browsers autosave to this device. Ctrl/⌘+S confirms that instead of
    // filling Downloads; File menu → Export… downloads a copy.
    if (desktop && !goneDoc) saveFile();
    else save();
  }
  const actions = useRef({
    saveShortcut,
    openLinkDialog,
    newFile,
    openFind,
    closeFind,
    openProjectReplace,
    goBack,
    findVisible,
    findPaused: false,
    focus,
    toggleHistory: () => {},
    escapeHistory,
    previewing: false,
    scrollOpen: false,
    stepFile: (() => {}) as (step: -1 | 1) => void,
    openSettings,
    disableCustomCss,
    settingsOpen: !!settingsOpen,
  });
  actions.current = {
    saveShortcut,
    openLinkDialog,
    newFile,
    openFind,
    closeFind,
    openProjectReplace,
    goBack,
    findVisible,
    findPaused,
    focus,
    toggleHistory: () => (historyOpen ? closeHistory() : openHistory()),
    escapeHistory,
    // Nor in a deleted file, which has no editor.
    previewing: !!preview || !!goneDoc,
    scrollOpen: !!scroll,
    stepFile: (step: -1 | 1) =>
      stepScroll(scrollEditor, documentScroll.current, step),
    openSettings,
    disableCustomCss,
    settingsOpen: !!settingsOpen,
  };
  useEffect(() => {
    // Menus and dialogs close on Esc before this handler runs, so whether
    // one was open is noted first, in the capture phase on window (Radix
    // listens on document).
    let escapeForLayer = false;
    const before = (event: KeyboardEvent) => {
      if (event.key === "Escape")
        escapeForLayer = !!document.querySelector(
          '[data-state="open"][data-slot="dialog-content"], .settings-dialog, [data-state="open"][data-slot="select-content"], [data-state="open"][data-slot="dropdown-menu-content"], [data-state="open"][data-slot="dropdown-menu-sub-content"], [data-state="open"][data-slot="sheet-content"], [data-state="open"][data-slot="popover-content"]',
        );
    };
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // Esc in a menu, list or dialog closes only that layer.
        if (escapeForLayer) return;
        // Focus mode goes first and leaves any panels open; the next Esc
        // closes them.
        if (actions.current.focus) {
          setFocus(false);
          return;
        }
        // Find sits above version history, so it closes first; resting
        // while a version is shown, it waits for the preview to close.
        if (actions.current.findVisible && !actions.current.findPaused) {
          actions.current.closeFind();
          return;
        }
        if (actions.current.escapeHistory()) return;
        setDialog(null);
        setMenu(null);
        if (actions.current.findVisible) actions.current.closeFind();
        setFocus(false);
        return;
      }
      if (event.defaultPrevented) return;
      const modifier = event.ctrlKey || event.metaKey;
      // Ctrl/⌘+Shift+, (by position or by character, for other layouts).
      if (
        modifier &&
        event.shiftKey &&
        (event.code === "Comma" ||
          ["<", ","].includes(event.key) ||
          // The comma key on AZERTY layouts.
          (event.key === "?" && event.code === "KeyM"))
      ) {
        event.preventDefault();
        actions.current.disableCustomCss();
        return;
      }
      // Writing shortcuts wait until Settings is closed; its own shortcut
      // still works.
      const settings = isCommand(event, "settings");
      if (actions.current.settingsOpen && !settings) return;
      if (settings) {
        event.preventDefault();
        actions.current.openSettings();
        return;
      }
      // Each shortcut is the writer's choice (Settings → Keybindings); the
      // defaults are in keybindings.ts. Comments are handled in the editor.
      const command = (
        [
          "goBack",
          "history",
          "save",
          "link",
          "quickOpen",
          "replace",
          "replaceAll",
          "find",
          "focusMode",
          "previousFile",
          "nextFile",
        ] as const
      ).find((id) => isCommand(event, id));
      if (!command) return;
      // Moving between files is a Scroll's alone.
      if (
        (command === "previousFile" || command === "nextFile") &&
        !actions.current.scrollOpen
      )
        return;
      event.preventDefault();
      // What the command reads or changes includes the text as typed.
      flushTyping();
      // A previewed version is read only; editing shortcuts wait for it.
      if (
        actions.current.previewing &&
        ["link", "replace", "replaceAll", "find"].includes(command)
      )
        return;
      if (command === "goBack") actions.current.goBack();
      else if (command === "history") actions.current.toggleHistory();
      else if (command === "save") actions.current.saveShortcut();
      else if (command === "link") actions.current.openLinkDialog();
      else if (command === "quickOpen")
        openWriterDialog({ type: "quickopen", value: "" });
      else if (command === "replace") actions.current.openFind(true);
      else if (command === "replaceAll") actions.current.openProjectReplace();
      else if (command === "find") actions.current.openFind();
      else if (command === "focusMode") setFocus((v) => !v);
      else if (command === "previousFile") actions.current.stepFile(-1);
      else if (command === "nextFile") actions.current.stepFile(1);
    };
    window.addEventListener("keydown", before, true);
    document.addEventListener("keydown", handler);
    return () => {
      window.removeEventListener("keydown", before, true);
      document.removeEventListener("keydown", handler);
    };
  }, []);
  /** Takes a file out of the writing. */
  function removeFile(id: string) {
    const open = latest.current?.activeId === id;
    setWorkspace((w) => (w ? deleteFile(w, id, makeDoc) : w));
    if (open) {
      setEditor(null);
      setSource(null);
    }
    setDialog(null);
    setMenu(null);
  }
  /** Deletes the file `asked` is about: into the trash or, if that couldn't
   *  take it and the writer agreed, for good. Closing the dialog while the
   *  copy is being stored calls it off. */
  async function deleteAsked(asked: Dialog) {
    if (asked.forGood) {
      const doc = session.get()?.docs.find((d) => d.id === asked.id);
      removeFile(asked.id!);
      if (doc) void leaveTrace(doc, session.save());
      return;
    }
    if (trashing.current === asked) return;
    trashing.current = asked;
    const wanted = () => dialogShown.current === asked;
    try {
      const deleted = await moveToTrash(asked.id!, {
        session,
        trash,
        flush: flushTyping,
        asked: wanted,
        remove: () => removeFile(asked.id!),
      });
      if (!deleted && wanted()) setDialog(null);
    } catch (e) {
      const title = session.get()?.docs.find((d) => d.id === asked.id)?.title;
      if (title !== undefined && wanted())
        setDialog({ ...asked, forGood: trashProblem(e, title) });
    }
  }
  function submitDialog(event: FormEvent) {
    event.preventDefault();
    if (!dialog || !workspace || !doc) return;
    setError("");
    dialogRefused.current = true;
    const value = dialog.value.trim();
    if (dialog.type === "newFile") {
      if (!validTitle(value))
        return setError("Enter a file name without slashes.");
      newFile(dialog.folder || "", value);
      return;
    }
    if (dialog.type === "newFolder") {
      const added = addFolder(
        workspace,
        dialog.folder || "",
        value,
        dialogWords,
      );
      if (!added.ok) return setError(added.error);
      setWorkspace(added.workspace);
      dialogReturnRow.current = inFolder(dialog.folder || "", value);
    }
    if (dialog.type === "renameFile" && !renameDocument(dialog.id!, value))
      return;
    if (dialog.type === "renameFolder") {
      const folder = dialog.folder!;
      // Only its name: a slash would move it.
      if (!value || value.includes("/") || !validFolder(value))
        return setError(`Enter a ${dialogWords.folder} name without slashes.`);
      const renamed = inFolder(parentOf(folder), value);
      if (!moveFolder(folder, renamed)) return;
      dialogReturnRow.current = renamed;
    }
    if (dialog.type === "deleteFile") {
      void deleteAsked(dialog);
      return;
    }
    if (dialog.type === "deleteFolder") {
      const deleted = deleteFolder(workspace, dialog.folder!, dialogWords);
      if (!deleted.ok) return setError(deleted.error);
      setWorkspace(deleted.workspace);
    }
    setDialog(null);
    setMenu(null);
  }
  /** Moves the dialog's file or folder into `destination`. */
  function moveInto(destination: string) {
    if (!dialog || !workspace) return;
    setError("");
    dialogRefused.current = true;
    const file = workspace.docs.find((d) => d.id === dialog.id);
    const path = inFolder(destination, folderName(dialog.folder ?? ""));
    const moved =
      dialog.type === "moveFolder"
        ? moveFolder(dialog.folder!, path)
        : !!file && renameDocument(file.id, file.title, destination);
    if (!moved) return;
    // Shown where it went, as after a drag, so focus can go there.
    setCollapsed((old) =>
      old.filter((f) => f !== destination && !destination.startsWith(`${f}/`)),
    );
    dialogReturnRow.current = file ? file.id : path;
    setDialog(null);
  }
  async function restoreBackup(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await startRestore(async () => JSON.parse(await file.text()));
    } finally {
      e.target.value = "";
    }
  }
  /** Brings back the writing an earlier restore replaced. */
  function restoreFromCopy(id: string) {
    return startRestore(async () => {
      const copy = await readRestoreCopy(id);
      if (!copy)
        throw new Error("That copy of your writing is no longer kept.");
      return copy.workspace;
    });
  }
  async function startRestore(read: () => Promise<unknown>) {
    // Only the latest restore applies; a slower earlier one is dropped.
    const run = ++restoreRun.current;
    setUndoCopy(null);
    try {
      const value = await read();
      if (run !== restoreRun.current) return;
      const {
        workspace: next,
        missingHistory,
        trimmedHistory,
      } = readBackup(value);
      const list = (titles: string[]) => titles.map((t) => `“${t}”`).join(", ");
      const warnings = [
        missingHistory.length &&
          `This file doesn’t include the version history of ${list(missingHistory)}.`,
        trimmedHistory.length &&
          `The oldest automatic versions of ${list(trimmedHistory)} will be left out to keep their history within the size limit.`,
      ].filter(Boolean);
      if (
        warnings.length &&
        !window.confirm(`${warnings.join(" ")} Restore it anyway?`)
      )
        return;
      // A Settings edit still being held back belongs in the safety copy, and
      // in the CSS comparison as the restore applies.
      flushSettings.current();
      // When the workspace couldn't be opened, the copy is what is saved,
      // with whatever history can be read. Writing that opens meanwhile is
      // copied instead, as the restore is applied.
      let saved: unknown = null;
      if (!latest.current) {
        try {
          saved = await getStoredWorkspace();
        } catch {
          if (run !== restoreRun.current) return;
          if (
            !latest.current &&
            !window.confirm(
              "The writing saved now can’t be copied first. Replace it with this backup anyway?",
            )
          )
            return;
        }
        if (run !== restoreRun.current) return;
      }
      stagedRestore.current = { run, next, saved };
      setRestoreTick((v) => v + 1);
    } catch (err) {
      if (run !== restoreRun.current) return;
      // The writing may have opened while the backup was read.
      if (latest.current) setError((err as Error).message);
      else setLoadError((err as Error).message);
    }
  }
  if (loadError)
    return (
      <RecoveryScreen
        loadError={loadError}
        load={load}
        backupInput={backupInput}
        restoreBackup={restoreBackup}
        downloadSaved={async () => {
          try {
            download(
              "faden-recovery.json",
              JSON.stringify(await getStoredWorkspace(), null, 2),
              "application/json",
            );
          } catch (e) {
            // The writing may have opened meanwhile; don't cover it.
            if (!filled.current) setLoadError((e as Error).message);
          }
        }}
        saved={saveState === "Saved"}
        prepare={async () => !unsaved() && !stagedRestore.current}
      />
    );
  const DeletedLine = takingOver.current?.DeletedElsewhere;
  if (!workspace || !doc)
    return (
      <main className="loading" role="status">
        Opening your writing…
      </main>
    );
  const folders = allFolders(workspace);
  const selectedWords = selection ? countWords(selection) : 0;
  // Files of the open Scroll that only Markdown can show.
  const scrollSourceOnly = scroll
    ? workspace.docs.filter(
        (d) =>
          d.sourceOnlyReason &&
          (d.folder === scroll || d.folder.startsWith(`${scroll}/`)),
      )
    : [];
  // Changes when a file of the open Scroll is saved or moves, for Find to
  // count and mark again: their order and times, not their text, which may
  // be long. Only while Find is open.
  const scrollText =
    scroll && (findVisible || findLeaving)
      ? treeDocs(workspace)
          .filter(
            (d) => d.folder === scroll || d.folder.startsWith(`${scroll}/`),
          )
          .map((d) => `${d.id} ${d.updated}`)
          .join("\n")
      : "";
  const setTextLevel = (level: number) => {
    if (level)
      writing
        ?.chain()
        .focus()
        .setHeading({ level: level as 1 | 2 | 3 | 4 | 5 | 6 })
        .run();
    else writing?.chain().focus().setParagraph().run();
  };
  const updateGoals = (update: (goals: Goals) => Goals) =>
    setWorkspace((w) => (w ? { ...w, goals: update(w.goals ?? {}) } : w));
  const saveProblem =
    saveState === "Not saved"
      ? saveState
      : desktop && doc.fileHandle && fileDirty
        ? "Not saved to file"
        : null;
  const showLinkActions =
    !showingSource &&
    !dialog &&
    !linkActionsDismissed &&
    !!format?.link &&
    format.empty &&
    format.focused;
  const dialogError = error && (
    <p className="panel-error" role="alert">
      {error}
    </p>
  );
  const dialogFile = workspace.docs.find((d) => d.id === dialog?.id);
  const dialogFolder = dialog?.folder ?? "";
  // A Scroll folder's dialogs say "Scroll"; so does a new folder in one.
  const dialogWords = folderWords(
    !!dialogFolder && isScrollFolder(dialogFolder, scrollMarks),
  );
  const linking = dialog?.type === "link";
  const moving = dialog?.type === "moveFile" || dialog?.type === "moveFolder";
  const namesFolder =
    dialog?.type === "newFolder" || dialog?.type === "renameFolder";
  const creating = dialog?.type === "newFile" || dialog?.type === "newFolder";
  const naming = namesFolder || creating || dialog?.type === "renameFile";
  const deleting =
    dialog?.type === "deleteFile" || dialog?.type === "deleteFolder";
  /** Why the dialog's folder can't be deleted, said before Delete is offered. */
  const undeletable =
    dialog?.type === "deleteFolder" &&
    deleteFolder(workspace, dialogFolder, dialogWords);
  const keepsFolder =
    undeletable && !undeletable.ok ? undeletable.error : undefined;
  /** Where the dialog's file or folder could move. */
  const destinations = () =>
    ["", ...[...folders].sort((a, b) => a.localeCompare(b))].filter((f) =>
      dialog?.type === "moveFolder"
        ? f !== parentOf(dialogFolder) &&
          f !== dialogFolder &&
          !f.startsWith(`${dialogFolder}/`)
        : f !== dialogFile?.folder,
    );
  // Opening a file, inserting a link and moving: a search, and a list.
  const searchList = (value: string, label: string, placeholder: string) => {
    const found = (text: string) =>
      text.toLowerCase().includes(value.toLowerCase());
    const files = workspace.docs.filter(
      (d) => !(linking && d.id === doc.id) && found(documentPath(d)),
    );
    // A web address typed here is linked, when it names no file.
    const address = linking && !files.length && webAddress(value);
    return (
      <SearchList
        onMissing={() => closeMissing(() => setDialog(null))}
        kind={moving ? "folders" : address ? "web" : "files"}
        label={label}
        placeholder={placeholder}
        query={value}
        onQuery={(value) => dialog && setDialog({ ...dialog, value })}
        // Going to a file changes nothing; the others do.
        chooseFirst={linking || moving}
        items={
          moving
            ? destinations()
                .filter((f) => found(f || "Top level"))
                .map((f) => ({
                  id: f,
                  name: f ? folderName(f) : "Top level",
                  detail: f
                    ? parentOf(f) || "Top level"
                    : `Not in a ${words.folder}`,
                }))
            : address
              ? [{ id: address, name: address, detail: "Link to this address" }]
              : files.map((d) => ({
                  id: d.id,
                  name: d.title,
                  detail: d.folder || "Top level",
                }))
        }
        onPick={(id) => {
          if (moving) return moveInto(id);
          if (address) return insertLink(address);
          const file = workspace.docs.find((d) => d.id === id);
          if (!file) return;
          if (linking)
            insertLink(
              relativeDocumentLink(doc, file),
              linkLabel || file.title,
            );
          else selectDoc(id);
        }}
      />
    );
  };
  const updateProps = {
    saved: saveState === "Saved",
    prepare: async () => {
      // Also gives the browser a moment to offer the new version.
      await new Promise((done) => setTimeout(done, 50));
      return (await finishSaves()) === true;
    },
  };
  const saveBackup = (settings = latest.current?.settings) =>
    downloadBackup(JSON.stringify({ ...latest.current, settings }, null, 2));
  accounts?.ofTheApp({
    openSettings: () => openSettings("account"),
    prepare: updateProps.prepare,
    saveBackup,
  });
  /** Opens the file list from its strip, and focuses what `target` finds
   *  there. */
  function showFiles(target: string) {
    setSidebar(true);
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`.sidebar ${target}`)?.focus(),
    );
  }
  /** The file tree; the closed file list's flyout picks a file its own way. */
  const fileTree = (
    picks?: Pick<ComponentProps<typeof FileTree>, "selectDoc" | "openScroll">,
  ) => (
    <FileTree
      workspace={workspace}
      folders={folders}
      collapsed={collapsed}
      setCollapsed={setCollapsed}
      reorder={reorder}
      doc={doc}
      selectDoc={selectDoc}
      menu={menu}
      setMenu={setMenu}
      openWriterDialog={openWriterDialog}
      setExportScope={(scope) => {
        flushTyping();
        setExportScope(scope);
      }}
      scroll={scroll}
      openScroll={showScroll}
      {...picks}
      scrollMarks={scrollMarks}
      setScrollMark={setScrollMark}
    />
  );
  const sidebarContent = (
    <Sidebar
      mobile={mobile}
      setSidebar={setSidebar}
      filter={filter}
      setFilter={setFilter}
      openWriterDialog={openWriterDialog}
      reorder={reorder}
      workspace={workspace}
      selectDoc={selectDoc}
      openSettings={openSettings}
      updateGoals={updateGoals}
      updateProps={updateProps}
      openTrash={() => setTrashOpen(true)}
    >
      {fileTree()}
    </Sidebar>
  );
  const page = (
    <div
      ref={app}
      className={`app ${focus ? "focus-mode" : ""} ${sidebar ? "sidebar-open" : "sidebar-closed"}`}
    >
      <input
        ref={importInput}
        type="file"
        hidden
        multiple
        accept=".md,.markdown,.txt"
        onChange={(e) => importFiles(e.target.files)}
      />
      <input
        ref={folderInput}
        type="file"
        hidden
        multiple
        {...({ webkitdirectory: "" } as object)}
        onChange={(e) => importFiles(e.target.files)}
      />
      <input
        ref={backupInput}
        type="file"
        hidden
        accept=".json"
        onChange={restoreBackup}
      />
      {!focus && sidebar && !mobile && sidebarContent}
      {!focus && !sidebar && !mobile && (
        <FilesStrip
          file={scroll ? folderName(scroll) : doc.title || "Untitled"}
          showFiles={() => showFiles('[aria-label="Hide files"]')}
          searchFiles={() => showFiles('[aria-label="Search files"]')}
          newFile={() => openWriterDialog({ type: "newFile", value: "" })}
          newFolder={() => openWriterDialog({ type: "newFolder", value: "" })}
          browse={() => {
            // The open file's row shows: the folders around it open.
            const place = scroll ?? doc.folder;
            setCollapsed((old) =>
              old.filter(
                (f) => !place.startsWith(`${f}/`) && (scroll || f !== place),
              ),
            );
          }}
          tree={(close) =>
            fileTree({
              selectDoc: (id) => {
                close();
                selectDoc(id);
              },
              openScroll: (folder) => {
                close();
                showScroll(folder);
              },
            })
          }
          trash={(close) => (
            <TrashRow
              docs={workspace.docs}
              inList
              open={() => {
                close();
                setTrashOpen(true);
              }}
            />
          )}
          openSettings={() => openSettings()}
          update={
            <UpdateButton {...updateProps} side="right" className="size-7" />
          }
        />
      )}
      <Sheet
        open={mobile && sidebar && !focus}
        onOpenChange={(open) => {
          if (mobile) setSidebar(open);
        }}
      >
        {mobile && (
          <SheetContent
            side="left"
            showCloseButton={false}
            className="w-[min(285px,85vw)] max-w-none p-0"
            onEscapeKeyDown={(event) => {
              if (searchTakesEscape(event, filter)) event.preventDefault();
            }}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              // On touch screens the sheet itself takes focus, so no
              // on-screen keyboard opens; Tab still reaches the search.
              document
                .querySelector<HTMLElement>(
                  matchMedia("(pointer: coarse)").matches
                    ? '[data-slot="sheet-content"]'
                    : '[aria-label="Search files"]',
                )
                ?.focus();
            }}
          >
            <SheetTitle className="sr-only">Files</SheetTitle>
            <SheetDescription className="sr-only">
              Find and organize your writing.
            </SheetDescription>
            {sidebarContent}
          </SheetContent>
        )}
      </Sheet>
      <main className={cn("main", historyOpen && "history-open")}>
        {!focus && (
          <header className="topbar">
            <div className="document-location">
              {!sidebar && mobile && (
                <FilesTool onClick={() => setSidebar(true)}>
                  <PanelLeft size={18} />
                </FilesTool>
              )}
              {scroll ? (
                <span className="title-field" data-value={folderName(scroll)}>
                  <span className="document-title" title={scroll}>
                    {folderName(scroll)}
                  </span>
                </span>
              ) : (
                <span
                  className="title-field"
                  data-value={titleDraft || "Untitled"}
                >
                  <input
                    className="document-title"
                    aria-label="Document title"
                    title={`${doc.folder ? `${doc.folder}/` : ""}${doc.title}.md`}
                    placeholder="Untitled"
                    size={1}
                    spellCheck={false}
                    readOnly={!!goneDoc}
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onBlur={() => {
                      if (revertTitle.current) {
                        revertTitle.current = false;
                        setTitleDraft(doc.title);
                        return;
                      }
                      if (titleDraft.trim() === doc.title) return;
                      // An empty or invalid name never leaves the file
                      // "Untitled"; the stored name comes back.
                      if (
                        !titleDraft.trim() ||
                        !renameDocument(doc.id, titleDraft)
                      )
                        setTitleDraft(doc.title);
                    }}
                    onKeyDown={(e) => {
                      // Leaving the field saves the name, so it is left at
                      // once: a frame later, a backup may have been restored,
                      // and its file would take the name.
                      if (e.key === "Enter") {
                        e.preventDefault();
                        focusWriting();
                      }
                      if (e.key === "Escape") {
                        revertTitle.current = true;
                        focusWriting();
                      }
                    }}
                  />
                </span>
              )}
            </div>
            <div className="topbar-actions">
              <span className="document-status">
                <WritingGoals
                  workspace={workspace}
                  doc={doc}
                  scroll={scroll}
                  selectedWords={selectedWords}
                  onGoals={updateGoals}
                />
                {/* Saving is quiet; only a problem shows up here. */}
                <span
                  className={cn(
                    "save-indicator",
                    !saveProblem && "sr-only",
                    saveState === "Not saved" && "unsaved",
                  )}
                  role="status"
                  title={
                    saveProblem === "Not saved to file"
                      ? "Saved in the app. Save to update the selected file."
                      : undefined
                  }
                >
                  {saveProblem ?? saveState}
                </span>
                <OfflineBadge />
              </span>
              {Comments && comments && !(viewsCard && !focus) && (
                <Comments.CommentCount c={comments} />
              )}
              {headerHistory && !preview && (
                <span className="header-history">
                  <HistoryTools
                    ready={ready}
                    usingSource={showingSource}
                    editor={writing}
                    source={source}
                    format={format}
                    keys
                    size={17}
                  />
                </span>
              )}
              <WriterMenu
                open={menu === "app"}
                onOpenChange={(open) => {
                  setMenu(open ? "app" : null);
                  // Its Markdown source switch opens without a wait.
                  if (open) void loadOtherView();
                }}
                trigger={
                  <Tool title="File menu" disabled={!!goneDoc}>
                    <MoreHorizontal size={19} />
                  </Tool>
                }
              >
                {/* In the browser, Markdown is one of the formats in Export…. */}
                {desktop && !scroll && (
                  <DropdownMenuItem
                    onSelect={() => {
                      saveFile();
                      setMenu(null);
                    }}
                  >
                    Save selected file
                  </DropdownMenuItem>
                )}
                {desktop && !scroll && (
                  <DropdownMenuItem
                    onSelect={() => {
                      saveFile(true);
                      setMenu(null);
                    }}
                  >
                    Save as
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onSelect={() => {
                    flushTyping();
                    setExportScope(
                      scroll
                        ? { kind: "folder", folder: scroll }
                        : { kind: "doc", id: doc.id },
                    );
                    setMenu(null);
                  }}
                >
                  Export
                </DropdownMenuItem>
                {!scroll && (
                  <DropdownMenuItem
                    onSelect={() => {
                      openWriterDialog({
                        type: "renameFile",
                        value: doc.title,
                        id: doc.id,
                      });
                      setMenu(null);
                    }}
                  >
                    Rename file
                  </DropdownMenuItem>
                )}
                {!scroll && (
                  <DropdownMenuItem
                    onSelect={() => {
                      openWriterDialog({
                        type: "moveFile",
                        value: "",
                        id: doc.id,
                      });
                      setMenu(null);
                    }}
                  >
                    Move file
                  </DropdownMenuItem>
                )}
                {/* Away from a phone these live in the views card. */}
                {!viewsCard && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => openFind()}>
                      Find
                    </DropdownMenuItem>
                    <DropdownMenuSwitchItem
                      checked={toolbar}
                      onCheckedChange={setToolbar}
                    >
                      Formatting
                    </DropdownMenuSwitchItem>
                    {/* Kept for each file and each Scroll: each opens as it was
                        left. A Scroll with a file only Markdown can show stays
                        in Markdown. */}
                    {scroll && (
                      <DropdownMenuSwitchItem
                        checked={scrollSource}
                        disabled={scrollSource && scrollSourceOnly.length > 0}
                        onCheckedChange={() => toggleScrollSource()}
                      >
                        Markdown
                      </DropdownMenuSwitchItem>
                    )}
                    {!scroll && (
                      <DropdownMenuSwitchItem
                        checked={usingSource}
                        disabled={!!doc.sourceOnlyReason}
                        onCheckedChange={() => toggleSource()}
                      >
                        Markdown
                      </DropdownMenuSwitchItem>
                    )}
                    <DropdownMenuSwitchItem
                      checked={focus}
                      onCheckedChange={(on) => {
                        setFocus(on);
                        setMenu(null);
                      }}
                    >
                      Focus mode
                    </DropdownMenuSwitchItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      disabled={!historyDoc}
                      onSelect={() => openHistory()}
                    >
                      Version history
                    </DropdownMenuItem>
                  </>
                )}
                {!scroll && <DropdownMenuSeparator />}
                {!scroll && (
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => {
                      openWriterDialog({
                        type: "deleteFile",
                        value: "",
                        id: doc.id,
                      });
                      setMenu(null);
                    }}
                  >
                    Delete file
                  </DropdownMenuItem>
                )}
              </WriterMenu>
            </div>
          </header>
        )}
        {focus && (
          <Button
            variant="ghost"
            className="exit-focus"
            data-resting={resting || undefined}
            onClick={() => setFocus(false)}
          >
            Exit focus <kbd>Esc</kbd>
          </Button>
        )}
        {(shownError || saveFailed) && (
          <ErrorBanner
            ref={errorBanner}
            error={shownError || saveFailed}
            saveFailure={
              shownError && shownError !== saveFailed ? saveFailed : ""
            }
            offerStorage={[shownError, saveFailed].some(
              (message) =>
                message === OUT_OF_SPACE ||
                message === NEWER_FORMAT_SAVED ||
                message === SAVED_ELSEWHERE,
            )}
            offerReload={shownError === NEWER_SAVED}
            offerRetry={saveState === "Not saved"}
            openStorage={() => openSettings("storage")}
            retrySave={save}
            dismiss={() => {
              // With a scroll in the same frame that the page hasn't heard
              // of yet, before the banner goes and the browser may cut the
              // scroll short at the end.
              notePlace();
              setError("");
              setSaveFailed("");
            }}
          />
        )}
        {undoCopy && !dialog && (
          <RestoreBanner
            ref={restoreBanner}
            undo={() => restoreFromCopy(undoCopy)}
            dismiss={() => {
              notePlace();
              setUndoCopy(null);
            }}
          />
        )}
        {goneDoc && DeletedLine && (
          <DeletedLine
            key={goneDoc.id}
            ref={deletedBanner}
            file={goneDoc}
            session={session}
            on={gone?.on}
            onKeep={() => setGone((g) => g && { ...g, focus: true })}
            onClose={() => {
              notePlace();
              setGone(null);
            }}
          />
        )}
        {barShown && (
          <FormatBar
            resting={resting}
            phone={phone}
            usingSource={showingSource}
            textLevel={format?.heading || 0}
            setTextLevel={setTextLevel}
            ready={ready}
            editor={writing}
            source={source}
            format={format}
            linkTitle={titled("Link", "link")}
            openLinkDialog={openLinkDialog}
            history={!headerHistory}
            dictation={
              Dictation &&
              dictates && (
                <Dictation.DictationMicrophone editor={dictated} at="bar" />
              )
            }
            proofread={
              // The views card has Proofreading instead.
              !scroll &&
              !viewsCard &&
              !focus && <ProofreadTool docId={doc.id} markdown={doc.markdown} />
            }
          />
        )}
        {Dictation && dictates && !barShown && (
          <Dictation.DictationMicrophone
            editor={dictated}
            at="alone"
            resting={resting}
          />
        )}
        {Dictation && dictates && (!viewsCard || focus) && (
          <Dictation.DictationMicrophone
            editor={dictated}
            at="edge"
            resting={focus && resting}
          />
        )}
        {(findVisible || findLeaving) && (
          <Find
            key={scroll ? `scroll-${scroll}` : doc.id}
            leaving={!findVisible}
            editor={writing}
            source={source}
            usingSource={showingSource}
            text={scroll ? scrollText : doc.markdown}
            inScroll={!!scroll}
            request={findRequest}
            onClose={closeFind}
            // What is typed for it stays there, and never goes into the
            // writing.
            onMissing={findVisible ? () => {} : undefined}
            paused={findPaused}
            onReplaceInFiles={(options) => {
              // Find stays open behind the dialog.
              openProjectReplace(options);
            }}
          />
        )}
        <div
          className="document-scroll"
          ref={documentScroll}
          onScroll={notePlace}
        >
          {preview && (
            <VersionPreview
              key={preview.id}
              doc={historyDoc!}
              version={preview}
              showChanges={showChanges}
              onRestore={restore}
              onDuplicate={duplicateVersion}
              onExit={() => exitPreview()}
            />
          )}
          {/* The editor stays mounted under a preview to keep its undo history. */}
          <article
            className="document"
            hidden={!!preview}
            inert={!!goneDoc}
            style={goneDoc && { opacity: 0.55 }}
          >
            {usingSource && doc.sourceOnlyReason && (
              <p className="source-notice" role="note">
                {doc.sourceOnlyReason} The visual editor returns when this
                syntax is removed.
              </p>
            )}
            {scroll && scrollSource ? (
              <>
                {scrollSourceOnly.length > 0 && (
                  <p className="source-notice" role="note">
                    {scrollSourceOnly.length === 1
                      ? `“${scrollSourceOnly[0].title}” needs`
                      : `${scrollSourceOnly.length} files need`}{" "}
                    Markdown to keep their text as it is. The Scroll's usual
                    view can open again once that syntax is removed.
                  </p>
                )}
                <ScrollSource
                  onMissing={() => {}}
                  key={`${scroll}-${restores}`}
                  folder={scroll}
                  workspace={workspace}
                  docs={() => latest.current?.docs ?? []}
                  fade={writingFocus.hyperFocus}
                  at={scrollAt}
                  onOpenLink={openLink}
                  onReady={(ready) => {
                    setSource(ready?.handle ?? null);
                    scrollSourcePlace.current = ready?.place ?? (() => null);
                    if (ready) editorReady(ready.handle);
                  }}
                  onSave={saveFromScroll}
                  onSelection={setSelection}
                  onFile={setScrollFileId}
                  jump={scrollJump}
                  onNewFile={() =>
                    openWriterDialog({
                      type: "newFile",
                      value: "",
                      folder: scroll,
                    })
                  }
                  hold={holdTyping}
                />
              </>
            ) : scroll ? (
              <ScrollEditor
                onMissing={() => {}}
                key={`${scroll}-${restores}`}
                commentHub={comments?.hub}
                folder={scroll}
                workspace={workspace}
                docs={() => latest.current?.docs ?? []}
                fade={writingFocus.hyperFocus}
                onOpenLink={openLink}
                onReady={(ready) => {
                  setScrollEditor(ready);
                  if (!ready) return;
                  if (switchCaret.current)
                    caretBack(ready, switchCaret.current.id);
                  editorReady(ready.view);
                }}
                onSave={saveFromScroll}
                onSelection={setSelection}
                onFile={setScrollFileId}
                at={scrollAt}
                jump={scrollJump}
                onOpenFile={(id) => selectDoc(id)}
                onNewFile={() =>
                  openWriterDialog({
                    type: "newFile",
                    value: "",
                    folder: scroll,
                  })
                }
                hold={holdTyping}
                urgent={() => !!scrollFileId && proofreadFollows(scrollFileId)}
              />
            ) : usingSource ? (
              <SourceEditor
                onMissing={() => {}}
                key={`source-${doc.id}-${editorEpoch}`}
                markdown={doc.markdown}
                anchors={
                  switched.current?.id === doc.id
                    ? switched.current.anchors
                    : doc.sourceAnchors
                }
                fade={writingFocus.hyperFocus && !goneDoc}
                onOpenLink={openLink}
                onReady={(handle) => {
                  if (goneDoc) return;
                  setSource(handle);
                  const caret = switchCaret.current;
                  if (caret?.id === doc.id) {
                    handle.select(caret.offset, caret.offset);
                    forgetCaret(caret);
                  }
                  // A file that opened in the source for its syntax
                  // stays there once the syntax is gone.
                  if (!showsSource(doc.id)) {
                    setShowsSource(doc.id, true);
                    setSourceViews((n) => n + 1);
                  }
                  editorReady(handle);
                }}
                hold={holdTyping}
                urgent={() => proofreadFollows(doc.id)}
                onChange={(markdown, next, byWriter) => {
                  if (byWriter)
                    changed(doc.id, markdown, undefined, next, true);
                }}
                onSelection={(_, quote) => setSelection(quote)}
              />
            ) : (
              <WritingEditor
                key={`${doc.id}-${editorEpoch}`}
                doc={doc}
                fade={writingFocus.hyperFocus && !goneDoc}
                commentHub={comments?.hub ?? commentTracker}
                onOpenLink={openLink}
                onReady={(ready) => {
                  if (goneDoc) return;
                  setEditor(ready);
                  caretBack(ready, doc.id);
                  editorReady(ready.view);
                }}
                onUnsafe={(reason) => {
                  patch(doc.id, (d) => ({ ...d, sourceOnlyReason: reason }));
                  setEditor(null);
                }}
                hold={holdTyping}
                urgent={() => proofreadFollows(doc.id)}
                onChange={(markdown, content, next, didChange, byWriter) => {
                  // Opening a file changes nothing in the writing: only
                  // what the writer did does, as Markdown or not (blank
                  // paragraphs are only in the editor's own form).
                  if (didChange)
                    changed(doc.id, markdown, content, next, false);
                  else if (byWriter) patch(doc.id, (d) => ({ ...d, content }));
                }}
                onSelection={(_, quote) => setSelection(quote)}
              />
            )}
            {Dictation && dictates && dictated && (
              <Dictation.DictationLayer
                editor={dictated}
                resting={focus && resting}
              />
            )}
            {Comments && comments && <Comments.CommentMargin c={comments} />}
            {proofreadDoc && (
              <ProofreadSelectionButton
                view={proofreadView}
                docId={proofreadDoc.id}
                markdown={proofreadDoc.markdown}
                selection={selection}
                besideComment={
                  !!comments && !comments.editing && !comments.hidden
                }
                hidden={!!preview}
              />
            )}
            {Proofreading && proofreadDoc && (
              <Proofreading.ProofreadLayer
                docId={proofreadDoc.id}
                markdown={proofreadDoc.markdown}
                view={proofreadView}
              />
            )}
          </article>
        </div>
        {(historyOpen || historyLeaving !== null) && historyDoc && (
          <HistoryPanel
            key={historyOpen ? historyRound : historyLeaving!}
            leaving={!historyOpen}
            onMissing={historyOpen ? () => closeHistory() : undefined}
            doc={historyDoc}
            file={
              scroll
                ? scrollLabel(
                    historyDoc.title,
                    folderInScroll(scroll, historyDoc.folder) ?? "",
                  )
                : undefined
            }
            previewId={preview ? preview.id : null}
            notice={historyNotice}
            showChanges={showChanges}
            onShowChanges={setShowChanges}
            onPreview={(id) => (id ? showPreview(id) : exitPreview())}
            onClose={() => closeHistory()}
            onRevisions={(revisions) =>
              patch(historyDoc.id, (d) => ({ ...d, revisions }))
            }
            onRestore={restore}
            onDuplicate={duplicateVersion}
          />
        )}
        {Comments && comments && <Comments.CommentsLayer c={comments} />}
        {editor && !usingSource && !focus && !preview && (
          <SectionNav editor={editor} scroller={documentScroll} />
        )}
        {scroll && scrollEditor && !focus && !preview && (
          <ScrollRail editor={scrollEditor} scroller={documentScroll} />
        )}
        {writing && (
          <LinkActions
            open={showLinkActions}
            anchor={caretAnchor}
            link={format?.link}
            dismiss={() => setLinkActionsDismissed(true)}
            openLink={openLink}
            openLinkDialog={openLinkDialog}
          />
        )}
      </main>
      {viewsCard && !focus && (
        <ViewsCard
          views={[
            {
              title: "Version history",
              icon: <Clock size={16} />,
              on: historyOpen,
              disabled: !historyDoc,
              toggle: () => (historyOpen ? closeHistory() : openHistory()),
            },
            {
              title: "Find",
              icon: <TextSearch size={16} />,
              on: findVisible,
              disabled: !!goneDoc,
              // Find searches the text, not a version shown in its place
              // (issue #112).
              blocked: findPaused
                ? "Find isn't available while viewing a version"
                : undefined,
              toggle: () => (findVisible ? closeFind() : openFind()),
            },
            {
              title: "Markdown",
              icon: <Hash size={16} />,
              // It opens without a wait.
              preload: () => void loadOtherView(),
              ...(scroll
                ? {
                    on: scrollSource,
                    disabled: scrollSource && scrollSourceOnly.length > 0,
                    toggle: () => toggleScrollSource(),
                  }
                : {
                    on: usingSource,
                    disabled: !!doc.sourceOnlyReason || !!goneDoc,
                    toggle: () => toggleSource(),
                  }),
            },
            // Markdown has no formatting bar to show.
            ...(showingSource
              ? []
              : [
                  {
                    title: "Formatting",
                    icon: <Type size={16} />,
                    on: toolbar,
                    disabled: !!goneDoc,
                    toggle: () => setToolbar((on) => !on),
                  },
                ]),
          ]}
          modes={[
            {
              title: titled("Focus mode", "focusMode"),
              icon: <Focus size={16} />,
              on: false,
              toggle: () => {
                setFocus(true);
                setMenu(null);
              },
            },
          ]}
          helpers={[
            ...(Comments && comments && !comments.hidden
              ? [
                  {
                    title: !comments.comments.length
                      ? "Comments"
                      : comments.open
                        ? `Comments, ${comments.open} open`
                        : "Comments, all resolved",
                    icon: <MessageSquare size={16} />,
                    on: comments.panelOpen,
                    count: comments.open,
                    toggle: () => comments.setPanelOpen(!comments.panelOpen),
                  },
                ]
              : []),
            ...(proofreadHelper ? [proofreadHelper] : []),
          ]}
          below={
            Dictation &&
            dictates && (
              <Dictation.DictationMicrophone editor={dictated} at="card" />
            )
          }
        />
      )}
      <UiDialog
        open={!!dialog}
        onOpenChange={(open) => {
          if (!open) cancelDialog();
        }}
      >
        {dialog && (
          <Panel
            ref={modal}
            hideTitle={!deleting}
            title={
              {
                newFile: "New file",
                newFolder: `New ${dialogWords.folder}`,
                renameFile: "Rename file",
                moveFile: "Move file",
                renameFolder: `Rename ${dialogWords.folder}`,
                moveFolder: `Move ${dialogWords.folder}`,
                deleteFile: dialog.forGood
                  ? "Delete for good?"
                  : "Move to Trash?",
                deleteFolder: `Delete ${dialogWords.folder}`,
                link: linkTarget.current?.href ? "Edit link" : "Insert link",
                quickopen: "Open a file",
              }[dialog.type]
            }
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              const box = modal.current;
              // A list still loading leaves focus on the panel itself, until
              // its search takes it (SearchList.tsx). An existing link opens
              // on its address, where Enter keeps it; a delete, on Cancel.
              const first = box?.querySelector<HTMLElement>(
                naming
                  ? ".panel-search input"
                  : deleting
                    ? "[data-dialog-cancel]"
                    : linking && linkTarget.current?.href
                      ? "#writer-link-address"
                      : '[data-slot="command-input"]',
              );
              (first || box)?.focus();
              // A new name usually replaces all of the old one.
              if (naming && first instanceof HTMLInputElement) first.select();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const resume = resumeWritingAfterDialog.current;
              resumeWritingAfterDialog.current = false;
              const row = dialogReturnRow.current;
              const rowName =
                row === null
                  ? null
                  : document.querySelector<HTMLElement>(
                      `[data-tree-path="${CSS.escape(row)}"] .tree-name`,
                    );
              // What was just made is last, so it may be out of view.
              rowName?.scrollIntoView({ block: "nearest" });
              if (focusMovedOn()) return;
              if (resume) {
                focusWriting();
                return;
              }
              // What opened it may be gone: moving or renaming draws a new
              // row in the file list, and deleting leaves none, so there
              // focus goes to the open file's.
              const previous = dialogReturnFocus.current;
              const next = previous?.isConnected
                ? previous
                : rowName ||
                  document.querySelector<HTMLElement>(
                    '.tree-name[aria-current="page"]',
                  );
              if (next) next.focus();
              else focusWriting();
            }}
          >
            {dialog.type === "quickopen" ? (
              <>
                {searchList(dialog.value, "Find file", "Search files…")}
                {dialogError}
              </>
            ) : moving ? (
              <>
                {searchList(
                  dialog.value,
                  `Find a ${words.folder}`,
                  `Move “${dialogFile?.title ?? folderName(dialogFolder)}” to…`,
                )}
                {dialogError}
              </>
            ) : linking ? (
              <>
                {searchList(
                  dialog.value,
                  "Find a file to link",
                  "Search files to link…",
                )}
                <form
                  className="panel-form panel-link"
                  onSubmit={(e) => {
                    e.preventDefault();
                    insertLink(linkAddress);
                  }}
                >
                  <div className="panel-fields">
                    <Label htmlFor="writer-link-label">Link text</Label>
                    <Input
                      id="writer-link-label"
                      placeholder="Link text"
                      value={linkLabel}
                      onChange={(e) => setLinkLabel(e.target.value)}
                    />
                    <Label htmlFor="writer-link-address">Or enter a link</Label>
                    <Input
                      id="writer-link-address"
                      aria-label="Link address"
                      placeholder="https://… or ../Notes.md"
                      value={linkAddress}
                      onChange={(e) => setLinkAddress(e.target.value)}
                    />
                    {dialogError}
                  </div>
                  <PanelFooter>
                    {linkTarget.current?.href && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={removeLink}
                      >
                        Remove link
                      </Button>
                    )}
                    <Button size="sm" disabled={!linkAddress.trim()}>
                      {linkTarget.current?.href ? "Update link" : "Insert link"}
                    </Button>
                  </PanelFooter>
                </form>
              </>
            ) : (
              <form className="panel-form" onSubmit={submitDialog}>
                {naming && (
                  <label className="panel-search">
                    {namesFolder ? (
                      <FolderWordsProvider value={dialogWords}>
                        <FolderIcon size={16} aria-hidden />
                      </FolderWordsProvider>
                    ) : (
                      <FileText size={16} aria-hidden />
                    )}
                    <Input
                      className={PANEL_FIELD}
                      aria-label={
                        namesFolder ? `${dialogWords.Folder} name` : "File name"
                      }
                      placeholder={
                        namesFolder
                          ? `${dialogWords.Folder} name…`
                          : "File name…"
                      }
                      value={dialog.value}
                      onChange={(e) =>
                        setDialog({ ...dialog, value: e.target.value })
                      }
                    />
                  </label>
                )}
                <div className="panel-body">
                  {dialogError}
                  {dialog.type === "deleteFile" ? (
                    <DeleteFileSummary
                      target={dialogFile}
                      forGood={dialog.forGood}
                      onComputer={!!desktop && !!dialogFile?.fileHandle}
                      docs={workspace.docs}
                    />
                  ) : dialog.type === "deleteFolder" ? (
                    <p>
                      {`“${folderName(dialogFolder)}” ${keepsFolder ? `can't be deleted yet. ${keepsFolder}` : "will be removed."}`}
                    </p>
                  ) : (
                    // What the field is for, as there is no visible title.
                    !error && (
                      <p className="panel-hint">
                        {creating
                          ? `${namesFolder ? `New ${dialogWords.folder}` : "New file"} ${
                              dialogFolder
                                ? `in “${folderName(dialogFolder)}”`
                                : "at the top level"
                            }`
                          : `Rename “${dialogFile?.title ?? folderName(dialogFolder)}”`}
                      </p>
                    )
                  )}
                </div>
                <PanelFooter>
                  {creating && (
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      // At the footer's left end, apart from the dialog's own buttons.
                      style={{ marginRight: "auto" }}
                      onClick={() => {
                        importInto.current = dialogFolder;
                        setDialog(null);
                        if (desktop) openNative(namesFolder);
                        else
                          (namesFolder
                            ? folderInput
                            : importInput
                          ).current?.click();
                      }}
                    >
                      {`${desktop ? "Open" : "Import"} ${namesFolder ? "folder" : "files"}`}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    data-dialog-cancel
                    onClick={cancelDialog}
                  >
                    Cancel
                  </Button>
                  {keepsFolder ? null : deleting ? (
                    <Button variant="destructive" size="sm" data-confirm>
                      {dialog.forGood
                        ? "Delete for good"
                        : dialog.type === "deleteFile"
                          ? "Move to Trash"
                          : "Delete"}
                    </Button>
                  ) : (
                    <Button size="sm">{creating ? "Create" : "Rename"}</Button>
                  )}
                </PanelFooter>
              </form>
            )}
          </Panel>
        )}
      </UiDialog>
      {trashOpen && (
        <TrashWindow
          onMissing={() => closeMissing(() => setTrashOpen(false))}
          docs={workspace.docs}
          onClose={() => setTrashOpen(false)}
          session={session}
          flushTyping={flushTyping}
          onOpen={(id) => {
            setTrashOpen(false);
            // The writer goes on in its text.
            focusWhenReady.current = true;
            selectDoc(id);
          }}
        />
      )}
      {exportScope && (
        <ExportDialog
          onMissing={() => closeMissing(() => setExportScope(null))}
          onClose={() => closeOver(() => setExportScope(null))}
          scope={exportScope}
          docs={latest.current?.docs ?? workspace.docs}
          layout={workspace}
          desktop={desktop}
        />
      )}
      {settingsOpen !== null && (
        <SettingsDialog
          key={settingsAccounts.current ? "with an account" : "without"}
          onMissing={() => closeMissing(() => setSettingsOpen(null))}
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          section={settingsSection}
          settings={workspace.settings}
          onChange={updateSettings}
          docs={workspace.docs}
          onKeepVersions={keepVersionsFor}
          onRemoveOldVersions={removeOldVersions}
          desktop={!!desktop}
          onBackup={saveBackup}
          onRestore={() => {
            // Close first so the result or an error shows in the app.
            setSettingsOpen(false);
            backupInput.current?.click();
          }}
          listRestoreCopies={listRestoreCopies}
          onDownloadRestoreCopy={async (copy) => {
            try {
              const kept = await readRestoreCopy(copy.id);
              if (!kept)
                throw new Error("That copy of your writing is no longer kept.");
              download(
                `faden-before-restore-${copy.savedAt.slice(0, 10)}.json`,
                JSON.stringify(kept.workspace, null, 2),
                "application/json",
              );
            } catch (e) {
              setError((e as Error).message);
            }
          }}
          onRestoreCopy={(copy) => {
            setSettingsOpen(false);
            restoreFromCopy(copy.id);
          }}
          flushRef={flushSettings}
          waitingRef={settingsWaiting}
          newVersion={updateProps}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const previous = settingsReturnFocus.current;
            settingsReturnFocus.current = null;
            if (focusMovedOn()) return;
            if (previous?.isConnected && previous !== document.body)
              previous.focus();
            else focusWriting();
          }}
        />
      )}
      {projectReplace && workspace && (
        <ProjectReplaceDialog
          onMissing={() => closeMissing(() => setProjectReplace(null))}
          docs={treeDocs(workspace)}
          initial={projectReplace}
          desktop={!!desktop}
          onClose={() => closeOver(() => setProjectReplace(null))}
          onOpen={(id, text) => {
            // Gone since the search, as after a restore.
            if (!latest.current?.docs.some((d) => d.id === id)) return;
            setProjectReplace(null);
            selectDoc(id, text);
          }}
          onReplace={async (plans, description) => {
            const { replaceAcrossProject } = await import("./projectReplace");
            const replacing = replaceAcrossProject(plans, description, {
              read: () => latest.current,
              update: (change) => setWorkspace((w) => (w ? change(w) : w)),
              reload: () => {
                setEditorEpoch((v) => v + 1);
                setEditor(null);
                setSource(null);
              },
              desktop,
            });
            // It saves files on disk too, and reports any that fail.
            if (desktop) trackFileSave(replacing.then((r) => !r.failed.length));
            return replacing;
          }}
        />
      )}
      {/* The file panel has its own update button while it's in view, and
          the closed file list's strip has one: no note there. */}
      {!(sidebar && !focus) && mobile && (
        <UpdateNotice {...updateProps} bar={!focus && toolbar && !preview} />
      )}
    </div>
  );
  return page;
}
