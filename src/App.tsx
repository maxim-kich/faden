import {
  forwardRef,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { useEditorState, type Editor, type JSONContent } from "@tiptap/react";
import {
  Bold,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderPlus,
  Focus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  MoreHorizontal,
  PanelLeft,
  Plus,
  Redo2,
  Search,
  Settings as SettingsIcon,
  Undo2,
  X,
} from "lucide-react";
import WritingEditor, { getBlocks, anchorsForSource, linkAt } from "./Editor";
import type { SourceFormat, SourceHandle } from "./SourceEditor";
import SearchResults from "./SearchResults";
import FindBar, { type ReplaceOptions } from "./FindBar";
import SectionNav from "./SectionNav";
import { flagged } from "./flagged";
import { useCommentTracking, type PatchComments } from "./commentTracking";
import { carriedComments } from "./commentAnchors";
import { useLeaving } from "./useLeaving";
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
  limitHistory,
  restoreVersion,
  setVersionRetention,
} from "./history";
import { clearCustomCss, safeMode, useAppearance } from "./applyAppearance";
import { holdRestoredCss } from "./appearance";
import { useWritingFocus } from "./useWritingFocus";
import { AlignVerticalSpaceAround } from "lucide-react";
import { desktop, type DesktopFile } from "./desktop";
import {
  download,
  downloadBackup,
  getStoredWorkspace,
  discardRestoreCopy,
  keepRestoreCopy,
  listRestoreCopies,
  markRestoreCopyKept,
  pruneRestoreCopies,
  newRestoreCopyId,
  readRestoreCopy,
  loadWorkspace,
  makeDoc,
  OUT_OF_SPACE,
  saveWorkspace,
  savedElsewhere,
  restoring,
  workspaceSave,
  readBackup,
} from "./workspace";
import { sourceOnlyReason } from "./markdownPolicy";
import { countWords } from "./wordCount";
import { ReorderItems, useTreeReorder } from "./treeReorder";
import {
  allFolders,
  moveFolderOrder,
  parentOf,
  treeChildren,
  treeDocs,
} from "./treeOrder";
import WritingGoals, {
  useTrackedWorkspace,
  WritingStats,
} from "./WritingGoals";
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
  documentPath,
  incomingLinks,
  relativeDocumentLink,
  resolveDocumentLink,
  rewriteDocumentLinks,
} from "./documentLinks";
import {
  collision,
  folderName,
  folderPathsOf,
  inFolder,
  validFolder,
  validTitle,
} from "./core/names";
import type { Block, Revision, Workspace, WritingDoc } from "./types";
import type { ExportScope } from "./export/manuscript";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Dialog as UiDialog } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SearchList, HistoryPanel, VersionPreview } from "./onDemand";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { FdnWordmark } from "@/components/FdnWordmark";
import { NEWER_FORMAT_SAVED, SAVED_ELSEWHERE } from "./historyStorage";
import { OfflineBadge, UpdateButton, UpdateNotice } from "./offline/OfflineUi";
import { lazyPart } from "./lazyPart";
import { followPhoneBars, usePhone } from "./phoneBars";
import { PhoneTextStyle } from "./PhoneTextStyle";
import { Panel, PanelFooter, PANEL_FIELD } from "./Panel";
const SourceEditor = lazyPart(() => import("./SourceEditor"));
const SettingsDialog = lazy(() => import("./settings/SettingsDialog"));
import type { SettingsSectionId } from "./settings/SettingsDialog";
const ProjectReplaceDialog = lazy(() => import("./ProjectReplaceDialog"));
const ExportDialog = lazy(() => import("./ExportDialog"));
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
};
const Tool = forwardRef<
  HTMLButtonElement,
  {
    title: string;
    /** Accessible name when it needs more than the tooltip, e.g. which row. */
    label?: string;
    /** Set only for toggles; exposed to assistive technology as pressed. */
    active?: boolean;
  } & React.ComponentProps<typeof Button>
>(function Tool({ title, label, active, children, className, ...props }, ref) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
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
          aria-label={label ?? title}
          aria-pressed={active}
          {...props}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{title}</TooltipContent>
    </Tooltip>
  );
});
/** A file tree row's name. A name cut short with an ellipsis shows in full
    in a tooltip on hover and keyboard focus; a name that fits shows none. */
const TreeName = forwardRef<
  HTMLButtonElement,
  React.ComponentProps<typeof Button>
>(function TreeName(props, ref) {
  const button = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  return (
    <Tooltip
      open={open}
      // It lies over the next row up: leaving the name closes it at once.
      disableHoverableContent
      onOpenChange={(next) => {
        const span = button.current?.querySelector("span");
        const cut = !!span && span.scrollWidth > span.clientWidth;
        if (next && cut) setName(span.textContent ?? "");
        setOpen(next && cut);
      }}
    >
      <TooltipTrigger asChild>
        <Button
          {...props}
          ref={(el) => {
            button.current = el;
            if (typeof ref === "function") ref(el);
            else if (ref) ref.current = el;
          }}
        />
      </TooltipTrigger>
      <TooltipContent>{name}</TooltipContent>
    </Tooltip>
  );
});
function WriterMenu({
  open,
  onOpenChange,
  trigger,
  children,
  side = "bottom",
  align = "end",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactNode;
  children: ReactNode;
  side?: "bottom" | "right";
  align?: "start" | "end";
}) {
  const outside = useRef(false);
  return (
    <DropdownMenu
      modal={false}
      open={open}
      onOpenChange={(next) => {
        if (next) outside.current = false;
        onOpenChange(next);
      }}
    >
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        side={side}
        align={align}
        className="max-w-[calc(100vw-1rem)]"
        onPointerDownOutside={() => {
          outside.current = true;
        }}
        onCloseAutoFocus={(event) => {
          // Not back to the button when what was chosen has taken the focus,
          // as Find does. On a busy page the menu can be gone before that,
          // too early for it to notice by itself.
          const focused = document.activeElement;
          if (outside.current || (focused && focused !== document.body))
            event.preventDefault();
        }}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
function DeleteFileSummary({
  target,
  docs,
}: {
  target?: WritingDoc;
  docs: WritingDoc[];
}) {
  if (!target) return null;
  const linking = incomingLinks(target, docs);
  return (
    <div className="grid gap-2 text-sm">
      <p>
        “{target.title}” will be removed from this app. Selected files on your
        computer stay unchanged. Export a copy first if needed.
      </p>
      {linking.length > 0 && (
        <p className="text-muted-foreground">
          {linking.length === 1
            ? "1 file links"
            : `${linking.length} files link`}{" "}
          here and will have a broken link:{" "}
          {linking.map((d) => documentPath(d)).join(", ")}
        </p>
      )}
    </div>
  );
}
/** Shown in a tab that has nothing unsaved when another tab or window has
 *  saved since. */
const NEWER_SAVED =
  "Newer writing was saved in another tab or window. Reload this page to see it before you change anything here.";
/** Long enough for any save that still works, in milliseconds. */
const SAVE_WAIT = 10_000;
export default function App() {
  const [workspace, setWorkspace, latest] = useTrackedWorkspace();
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState(
    safeMode
      ? "Safe mode: custom CSS is off. Fix it in Settings → Appearance, then open Faden without ?safe."
      : "",
  );
  const [saveState, setSaveState] = useState("Saved");
  // Phones open to the document; the file sheet is one tap away.
  const [sidebar, setSidebar] = useState(
    () => !window.matchMedia("(max-width: 759px)").matches,
  );
  const [focus, setFocus] = useState(false);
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
  const [exportScope, setExportScope] = useState<ExportScope | null>(null);
  // Mounted on first open, then kept so it can animate closed.
  const [settingsOpen, setSettingsOpen] = useState<boolean | null>(null);
  /** The section Settings opens on; the first one when missing. */
  const [settingsSection, setSettingsSection] = useState<
    SettingsSectionId | undefined
  >();
  const settingsReturnFocus = useRef<HTMLElement | null>(null);
  // Saves a settings edit the dialog is still holding back.
  const flushSettings = useRef(() => {});
  // While Settings is open, it shows its own live preview.
  useAppearance(
    workspace?.settings.appearance,
    workspace?.settings.fontSize,
    !!settingsOpen,
  );
  const writingFocus = useWritingFocus(
    workspace?.settings,
    updateSettings,
    !!settingsOpen,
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
  editorRef.current = editor;

  const [source, setSource] = useState<SourceHandle | null>(null);
  const [sourceMode, setSourceMode] = useState(false);
  const [editorEpoch, setEditorEpoch] = useState(0);
  /** The blocks of the file switched to its Markdown source. */
  const switched = useRef<{ id: string; anchors: Block[] } | null>(null);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [selection, setSelection] = useState("");
  const [sourceBlockId, setSourceBlockId] = useState("");
  const stylePicked = useRef(false);
  const [titleDraft, setTitleDraft] = useState("");
  const revertTitle = useRef(false);
  const documentScroll = useRef<HTMLDivElement>(null);
  const [pendingFind, setPendingFind] = useState<string | null>(null);
  const [navigation, setNavigation] = useState<string[]>([]);
  const [findVisible, setFindVisible] = useState(false);
  const [findRequest, setFindRequest] = useState({ replace: false, n: 0 });
  const [projectReplace, setProjectReplace] = useState<ReplaceOptions | null>(
    null,
  );
  const [fileDirty, setFileDirty] = useState(false);
  // Version history: the floating panel and the read-only preview it opens.
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRound, setHistoryRound] = useState(0);
  const [saveVersionRequest, setSaveVersionRequest] = useState(0);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [showChanges, setShowChanges] = useState(false);
  const importInput = useRef<HTMLInputElement>(null),
    folderInput = useRef<HTMLInputElement>(null),
    backupInput = useRef<HTMLInputElement>(null);
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  /** The writing last saved. Any newer writing isn't saved yet. */
  const stored = useRef<Workspace | null>(null);
  const unsaved = () => latest.current !== stored.current;
  const saveFailure = useRef("");
  const modal = useRef<HTMLDivElement>(null);
  const [mobile, setMobile] = useState(
    () => window.matchMedia("(max-width: 759px)").matches,
  );
  const dialogReturnFocus = useRef<HTMLElement | null>(null);
  /** The file list row to focus instead when that one is gone: a folder's path
   *  or a file's id, as in `data-tree-path`. */
  const dialogReturnRow = useRef<string | null>(null);
  const resumeWritingAfterDialog = useRef(false);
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
    dialogReturnRow.current = null;
    const active = document.activeElement as HTMLElement | null;
    const menuContent = active?.closest('[data-slot="dropdown-menu-content"]');
    const triggerId = menuContent?.getAttribute("aria-labelledby");
    dialogReturnFocus.current =
      (triggerId ? document.getElementById(triggerId) : null) || active;
    setDialog(next);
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
  // A restore waits here for one render, so the writing it replaces
  // includes every edit queued before it. Nothing is replaced until a copy
  // of that writing is saved in the app (see RestoreCopies in
  // historyStorage.ts) and the download of it has been handed to the
  // browser, which may block it without saying so. Saving the copy takes a
  // moment; the restore then waits one more render and, if the writing
  // changed meanwhile, copies it again under the same id. The final check
  // and the swap are in a layout effect, so they happen before the browser
  // handles another keystroke in the old editor.
  const stagedRestore = useRef<{
    run: number;
    next: Workspace;
    /** What is saved, read on the recovery screen; null when the user
     *  agreed to restore without a copy. */
    saved?: unknown;
    /** The in-app copy kept for this restore, and the writing it holds. */
    copy?: { id: string; of: unknown };
  } | null>(null);
  const [restoreTick, setRestoreTick] = useState(0);
  // Each save is numbered as it starts. A restore's copy is marked kept,
  // and older copies pruned, only once a save that includes the restored
  // workspace succeeds: until then a reload brings back the writing the
  // restore replaced, and the copies from before it still matter. Until it
  // is kept, the copy stays pending, which no tab counts or removes.
  const saveCount = useRef(0);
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
    const failed = () => {
      drop();
      if (latest.current) setError(COPY_FAILED);
      else setLoadError(COPY_FAILED);
    };
    // The open writing if there is any by now, otherwise what is saved.
    const previous = latest.current ?? staged.saved;
    if (previous && staged.copy?.of !== previous) {
      const id = staged.copy?.id ?? newRestoreCopyId();
      keepRestoreCopy(id, previous).then(
        () => {
          if (staged.run !== restoreRun.current) return discardRestoreCopy(id);
          stagedRestore.current = { ...staged, copy: { id, of: previous } };
          setRestoreTick((v) => v + 1);
        },
        () => {
          // Nothing of this one was saved; a copy from an earlier pass was.
          if (staged.run === restoreRun.current) failed();
          else drop();
        },
      );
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
        fromSave: saveCount.current + 1,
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
    setEditor(null);
    setSource(null);
    setSourceMode(false);
    setBlocks([]);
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
  /**
   * Saves the newest writing once the saves before it are done, so an older
   * save never lands last. Resolves to whether it worked. A newer change has
   * a save of its own, which shows how it went.
   */
  function save(): Promise<boolean> {
    const snapshot = latest.current;
    if (!snapshot) return Promise.resolve(true);
    setSaveState("Saving…");
    const count = ++saveCount.current;
    const done = saveQueue.current
      .then(() => saveWorkspace(snapshot))
      .then(
        () => {
          stored.current = snapshot;
          saved(count);
          if (!unsaved()) setSaveState("Saved");
          // What an earlier save said no longer applies.
          setError((message) =>
            message === saveFailure.current ? "" : message,
          );
          return true;
        },
        (e: Error) => {
          if (latest.current === snapshot) {
            saveFailure.current = e.message;
            setSaveState("Not saved");
            setError(e.message);
          }
          return false;
        },
      );
    saveQueue.current = done;
    return done;
  }
  useEffect(() => {
    save();
  }, [workspace]);
  /** Saves to files on disk that are under way, each with the file's handle
   *  if it has one yet. Only to wait for them before closing: each runs, and
   *  shows its own problem, by itself. `saving` resolves to false if it
   *  failed. */
  const fileSaves = useRef(new Map<Promise<void>, string | undefined>());
  const fileFailures = useRef(0);
  function trackFileSave(saving: Promise<boolean>, handle?: string) {
    const done = saving
      .catch(() => false)
      .then((worked) => {
        if (!worked) fileFailures.current++;
        fileSaves.current.delete(done);
      });
    fileSaves.current.set(done, handle);
  }
  /** Finishes every save, also of what is written meanwhile: first in the
   *  app, then of files on disk. False if one failed, which is shown. */
  async function saveAll(failures = fileFailures.current) {
    for (;;) {
      flushSettings.current();
      if (fileFailures.current !== failures) return false;
      if (unsaved()) {
        const saves = saveQueue.current;
        await saves;
        if (!unsaved() || saveQueue.current !== saves) continue;
        const tried = latest.current;
        if (!(await save()) && latest.current === tried) return false;
      } else if (!fileSaves.current.size) return true;
      else await Promise.all(fileSaves.current.keys());
    }
  }
  /**
   * Before the window closes or reloads: true once nothing is left to save,
   * checked as it resolves; false if a save failed. A save may never finish
   * (a network drive that stopped answering), so this gives up waiting with
   * "slow". The saves themselves go on.
   */
  const finishSaves = (failures?: number) =>
    Promise.race([
      saveAll(failures),
      new Promise<"slow">((resolve) =>
        setTimeout(resolve, SAVE_WAIT, "slow" as const),
      ),
    ]);
  /** What the writer agreed to leave unfinished by closing anyway. */
  const leaving = useRef<{
    workspace: Workspace | null;
    files: Set<Promise<void>>;
  } | null>(null);
  /** The failed saves to files on disk when the page agreed to close: one
   *  more before the window unloads keeps it open. */
  const closedAt = useRef<number | null>(null);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      const left = leaving.current;
      if (
        (closedAt.current !== null &&
          fileFailures.current !== closedAt.current) ||
        (unsaved() && latest.current !== left?.workspace) ||
        [...fileSaves.current.keys()].some((f) => !left?.files.has(f))
      ) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const flush = () => {
      if (unsaved()) save();
    };
    window.addEventListener("beforeunload", beforeUnload);
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("pagehide", flush);
    };
  }, []);
  // Back in a tab another one saved over meanwhile: say so before the
  // writer changes anything here, which this tab could no longer save.
  useEffect(() => {
    const check = async () => {
      if (document.visibilityState !== "visible" || !stored.current) return;
      const shown = latest.current?.activeId;
      if ((await savedElsewhere(shown).catch(() => false)) && !unsaved())
        setError(NEWER_SAVED);
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, []);
  async function retrySave() {
    if (await save()) setError("");
  }
  // The desktop app's automatic backups, started as it opens (below). The
  // app lives as long as its page, so they are never stopped.
  const backups = useRef<Promise<void | { now(): Promise<void> }>>(null);
  const closing = useRef(false);
  async function closeWindow() {
    if (closing.current) return;
    closing.current = true;
    // Closing again once the window didn't unload: a save that failed since
    // the page agreed keeps it open.
    const since = closedAt.current ?? undefined;
    closedAt.current = null;
    /** Whether the writer chooses to close with saves unfinished. */
    const askToClose = async () => {
      const left = {
        workspace: latest.current,
        files: new Set(fileSaves.current.keys()),
      };
      const anyway = await desktop!.askToClose(unsaved(), [
        ...fileSaves.current.values(),
      ]);
      if (anyway) leaving.current = left;
      return anyway;
    };
    try {
      let done = await finishSaves(since);
      /** The writer chose to close with saves unfinished. */
      let anyway = done === "slow" && (await askToClose());
      let close = false;
      if (done === true || anyway) {
        // Never in the way of closing: it waits a few seconds at most. Then
        // the last word: what was begun meanwhile is saved first (unless the
        // writer chose to leave saves unfinished), and a save that failed
        // since keeps the window open.
        const failures = fileFailures.current;
        await (await backups.current)?.now();
        if (!anyway) {
          done = await finishSaves(failures);
          anyway = done === "slow" && (await askToClose());
        }
        close = anyway ? fileFailures.current === failures : done === true;
      }
      if (close) {
        closedAt.current = fileFailures.current;
        desktop!.confirmClose();
      } else desktop!.stayOpen();
    } finally {
      closing.current = false;
    }
  }
  useEffect(() => {
    if (desktop)
      backups.current ??= import("./storage/automaticBackups").then(
        (m) => m.automaticBackups(() => latest.current),
        () => {},
      );
    return desktop?.onBeforeClose(closeWindow);
  }, []);
  const doc = workspace?.docs.find((d) => d.id === workspace.activeId);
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
    crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(doc.markdown))
      .then((bytes) => {
        const hash = Array.from(new Uint8Array(bytes))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        if (current) setFileDirty(hash !== doc.fileHash);
      })
      .catch(() => {
        if (current) setFileDirty(true);
      });
    return () => {
      current = false;
    };
  }, [doc?.id, doc?.markdown, doc?.fileHandle, doc?.fileHash]);
  const usingSource = sourceMode || !!doc?.sourceOnlyReason;
  const ready = usingSource ? !!source : !!editor;
  const phone = usePhone();
  const app = useRef<HTMLDivElement>(null);
  const caret = useRef<Parameters<typeof followPhoneBars>[2]>(() => null);
  caret.current = () => {
    if (usingSource) return source?.caret();
    return editor && !editor.isDestroyed
      ? editor.view.coordsAtPos(editor.state.selection.head)
      : null;
  };
  const opened = !!doc;
  useEffect(() => {
    if (!phone || !app.current || !documentScroll.current) return;
    return followPhoneBars(app.current, documentScroll.current, () =>
      caret.current(),
    );
  }, [opened, phone]);
  // Re-render formatting controls when the caret moves, not only on edits.
  const format = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e && !e.isDestroyed
        ? {
            bold: e.isActive("bold"),
            italic: e.isActive("italic"),
            bulletList: e.isActive("bulletList"),
            orderedList: e.isActive("orderedList"),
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
    setWorkspace((w) => {
      if (!w) return w;
      let history = false;
      const docs = w.docs.map((d) => {
        if (d.id !== id) return d;
        const next = update(d);
        history = next.revisions !== d.revisions;
        return next;
      });
      // Keep each document's history within its safety cap.
      return history ? limitHistory({ ...w, docs }) : { ...w, docs };
    });
  /** The versions a document would keep if given `revisions` now. */
  const settleRevisions = (id: string, revisions: Revision[]) =>
    latest.current
      ? limitHistory({
          ...latest.current,
          docs: latest.current.docs.map((d) =>
            d.id === id ? { ...d, revisions } : d,
          ),
        }).docs.find((d) => d.id === id)?.revisions || []
      : revisions;
  useEffect(() => {
    setTitleDraft(doc?.title || "");
  }, [doc?.id, doc?.title]);
  useEffect(() => {
    if (dialog) setError("");
  }, [dialog?.type]);
  const selectDoc = (id: string, term?: string, record = true) => {
    const previous = latest.current?.activeId;
    if (previous === id && !term) {
      setDialog(null);
      setMenu(null);
      return;
    }
    if (record && previous && previous !== id)
      setNavigation((old) => [...old, previous]);
    setFindVisible(false);
    setWorkspace((w) => (w ? { ...w, activeId: id } : w));
    setEditor(null);
    setSource(null);
    setSourceMode(false);
    setBlocks([]);
    setSelection("");
    setMenu(null);
    setDialog(null);
    setPendingFind(term || null);
    if (window.innerWidth < 760) setSidebar(false);
  };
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
    setBlocks(next);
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
  function uniqueTitle(docs: WritingDoc[], title: string, folder: string) {
    let next = title,
      count = 2;
    while (collision(docs, { ...makeDoc(next, folder), id: "candidate" }))
      next = `${title} ${count++}`;
    return next;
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
      uniqueTitle(workspace.docs, title, folder),
      folder,
      markdown,
    );
    const d = revisions?.length ? { ...made, revisions } : made;
    setWorkspace((w) => {
      if (!w) return w;
      const next = {
        ...w,
        docs: [...w.docs, d],
        folders: [...new Set([...w.folders, ...folderPathsOf(folder)])],
        activeId: d.id,
      };
      // A fork's copied history has the same safety cap.
      return revisions?.length ? limitHistory(next) : next;
    });
    setTitleDraft(d.title);
    setEditor(null);
    setSource(null);
    setSourceMode(false);
    setBlocks([]);
    setDialog(null);
    setMenu(null);
    setFilter("");
  }
  function renameDocument(id: string, title: string, folder?: string) {
    if (!workspace) return false;
    const before = workspace.docs.find((d) => d.id === id);
    if (!before) return false;
    const after = {
      ...before,
      title: title.trim().replace(/\.md$/i, ""),
      folder: folder ?? before.folder,
    };
    if (!validTitle(after.title) || !validFolder(after.folder)) {
      setError("Use a file name without slashes, and a relative folder path.");
      return false;
    }
    if (collision(workspace.docs, after)) {
      setError("A file with that name already exists in this folder.");
      return false;
    }
    if (before.title === after.title && before.folder === after.folder)
      return true;
    const docs = rewriteDocumentLinks(workspace.docs, before, after);
    // Rewritten links record versions of the files they change.
    setWorkspace((w) =>
      w
        ? limitHistory({
            ...w,
            docs,
            folders: [
              ...new Set([...w.folders, ...folderPathsOf(after.folder)]),
            ],
          })
        : w,
    );
    setEditorEpoch((v) => v + 1);
    setEditor(null);
    setSource(null);
    if (id === workspace.activeId) setTitleDraft(after.title);
    return true;
  }
  /** Renames or moves a folder with everything inside it; links follow. */
  function moveFolder(before: string, value: string) {
    if (!workspace) return false;
    if (!value || !validFolder(value) || value.startsWith(`${before}/`)) {
      setError("Enter a valid folder path outside this folder.");
      return false;
    }
    if (value === before) return true;
    const remap = (path: string) =>
      path === before
        ? value
        : path.startsWith(`${before}/`)
          ? value + path.slice(before.length)
          : path;
    // Also the folders only a file's path makes: the tree shows them too.
    if (
      allFolders(workspace).some(
        (f) =>
          f !== before &&
          !f.startsWith(`${before}/`) &&
          remap(f).toLowerCase() === value.toLowerCase(),
      )
    ) {
      setError("That folder already exists.");
      return false;
    }
    const affected = workspace.docs.filter(
      (d) => d.folder === before || d.folder.startsWith(`${before}/`),
    );
    const moved = workspace.docs.map((d) => ({
      ...d,
      folder: remap(d.folder),
    }));
    if (moved.some((d) => collision(moved, d))) {
      setError("A file with that name already exists in the destination.");
      return false;
    }
    let docs = workspace.docs;
    for (const item of affected) {
      const current = docs.find((d) => d.id === item.id)!;
      docs = rewriteDocumentLinks(docs, current, {
        ...current,
        folder: remap(item.folder),
      });
    }
    setWorkspace(
      limitHistory({
        ...workspace,
        docs,
        folders: [
          ...new Set([
            ...workspace.folders.map(remap),
            ...folderPathsOf(value),
          ]),
        ],
        order: moveFolderOrder(workspace.order, before, value),
      }),
    );
    setCollapsed((old) => old.map(remap));
    setEditorEpoch((v) => v + 1);
    setEditor(null);
    setSource(null);
    return true;
  }
  function saveFile(saveAs = false) {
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
    input: {
      name: string;
      folder: string;
      markdown: string;
      file?: DesktopFile;
    }[],
  ) {
    if (!latest.current || !input.length) return;
    for (const item of input)
      if (!validFolder(item.folder) || !validTitle(item.name))
        throw new Error("This file has an unsupported name or folder path.");
    // New documents are made once, so building twice gives the same result.
    const made = input.map((item) => ({
      ...makeDoc(item.name, item.folder, item.markdown),
      ...(item.file
        ? { fileHandle: item.file.handle, fileHash: item.file.hash }
        : {}),
    }));
    // Built from whatever workspace is newest when it applies: a backup
    // restored while the files were read, or an edit not yet rendered.
    const build = (w: Workspace): Workspace => {
      const docs = [...w.docs],
        folders = new Set(w.folders);
      let first = "";
      input.forEach((item, index) => {
        const existing =
          item.file && docs.find((d) => d.fileHandle === item.file!.handle);
        if (existing && existing.fileHash === item.file!.hash) {
          first ||= existing.id;
          return;
        }
        const d = {
          ...made[index],
          // The same file read again keeps the notes made on it.
          ...(item.file && { comments: carriedComments(docs, item.file) }),
          title: uniqueTitle(
            docs,
            item.name + (existing ? " (from disk)" : ""),
            item.folder,
          ),
        };
        docs.push(d);
        folderPathsOf(item.folder).forEach((f) => folders.add(f));
        first ||= d.id;
      });
      return {
        ...w,
        docs,
        folders: [...folders],
        activeId: first || w.activeId,
      };
    };
    setWorkspace((w) => (w ? build(w) : w));
    setEditorEpoch((v) => v + 1);
    setEditor(null);
    setSource(null);
    setSourceMode(false);
    setBlocks([]);
    setMenu(null);
    setFilter("");
  }
  async function importFiles(files: FileList | null) {
    if (!files) return;
    try {
      const entries = [];
      for (const file of Array.from(files)) {
        if (!/\.(md|markdown|txt)$/i.test(file.name)) continue;
        if (file.size > 2_000_000)
          throw new Error(`${file.name} exceeds the 2 MB import limit.`);
        entries.push({
          name: file.name.replace(/\.(md|markdown|txt)$/i, ""),
          folder:
            file.webkitRelativePath?.split("/").slice(0, -1).join("/") || "",
          markdown: new TextDecoder("utf-8", {
            fatal: true,
            ignoreBOM: true,
          }).decode(await file.arrayBuffer()),
        });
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
          name: file.name.replace(/\.(md|markdown|txt)$/i, ""),
          folder: file.relativePath.split("/").slice(0, -1).join("/"),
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
    if (/^https?:|^mailto:/i.test(href)) {
      window.open(href, "_blank", "noopener,noreferrer");
      return;
    }
    const target = resolveDocumentLink(href, doc, workspace.docs);
    if (target) {
      if (target.id !== doc.id) selectDoc(target.id);
      else setError("");
    } else
      setError(
        "This link does not match a file. Check the file name and folder path.",
      );
  }
  function openLinkDialog() {
    if (!ready) return;
    linkTarget.current = null;
    let label = selection,
      href = "";
    if (!usingSource && editor) {
      href = linkAt(editor.state) || "";
      // Editing an existing link covers the whole link, not just the caret.
      if (href) editor.chain().extendMarkRange("link").run();
      const { from, to, empty } = editor.state.selection;
      if (!empty) {
        label = editor.state.doc.textBetween(from, to, " ");
        linkTarget.current = { from, to, label, href };
      }
    }
    setLinkLabel(label);
    setLinkAddress(href);
    openWriterDialog({ type: "link", value: "" });
  }
  function removeLink() {
    const target = linkTarget.current;
    if (editor && target)
      editor
        .chain()
        .focus()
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
    if (
      /^[a-z][a-z0-9+.-]*:/i.test(value) &&
      !/^(https?:|mailto:)/i.test(value)
    ) {
      setError("Use a document link, an https address, or an email link.");
      return;
    }
    if (usingSource) source?.insertLink(label || value, value);
    else if (editor) {
      const target = linkTarget.current;
      const text = label.trim() ? label : target?.label || value;
      if (target && text === target.label)
        // Same text: keep its other formatting and change only the address.
        editor
          .chain()
          .focus()
          .setTextSelection(target)
          .setLink({ href: value })
          .setTextSelection(target.to)
          .run();
      else
        editor
          .chain()
          .focus()
          .insertContentAt(target ?? editor.state.selection, {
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
    if (usingSource) source?.focus();
    else if (editor && !editor.isDestroyed) editor.view.focus();
  };
  /**
   * Back to the text, at once: what just closed (or `close` closes) is first
   * taken off the page, and the editor is the one shown after that. Waiting
   * for a frame instead would lose the next key on a busy page, or take the
   * focus back from wherever it had gone meanwhile. Never while rendering or
   * in an effect.
   */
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
  function closeFind() {
    setFindVisible(false);
    focusWriting();
  }
  function openFind(replace = false) {
    setFindVisible(true);
    setFindRequest((r) => ({ replace, n: r.n + 1 }));
  }
  function openProjectReplace(options?: Partial<ReplaceOptions>) {
    setMenu(null);
    if (!projectReplace)
      focusBeforeReplace.current = document.activeElement as HTMLElement | null;
    setProjectReplace({ query: "", replacement: "", ...options });
  }
  const preview = doc && findVersion(doc, previewId);
  // Find and version history slide out before they go (useLeaving.ts).
  const findLeaving = useLeaving(findVisible ? true : null);
  const historyLeaving = useLeaving(historyOpen ? historyRound : null);
  const patchComments: PatchComments = (id, update) =>
    patch(id, (d) => ({ ...d, comments: update(d.comments) }));
  // Undefined while comments are turned off (flags.ts). Their passages are
  // followed either way.
  const Comments = flagged.comments;
  const commentTracker = useCommentTracking({
    doc,
    editor,
    patchComments,
    dropUnwritten: !!Comments,
  });
  const comments = Comments?.useComments({
    doc,
    editor,
    usingSource,
    previewing: !!preview,
    focusMode: focus,
    findOpen: findVisible,
    historyOpen,
    // Comments take its place, and the focus.
    closeHistory: () => historyOpen && closeHistory(false),
    scroller: documentScroll,
    patchComments,
    tracker: commentTracker,
  });
  // The writing's scroll position, kept while a version is previewed.
  const scrollBeforePreview = useRef(0);
  const [historyNotice, setHistoryNotice] = useState("");
  // The new file's text takes focus once its editor is ready (duplicate).
  const focusWhenReady = useRef(false);
  useEffect(() => setPreviewId(null), [doc?.id]);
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
    setFindVisible(false);
    requestAnimationFrame(() => documentScroll.current?.scrollTo(0, 0));
  }
  function openHistory(save = false) {
    // A fresh panel each time, even over one still sliding out.
    if (!historyOpen) setHistoryRound((n) => n + 1);
    setHistoryOpen(true);
    setMenu(null);
    if (save) setSaveVersionRequest((n) => n + 1);
  }
  function closeHistory(refocus = true) {
    if (previewId) exitPreview(false);
    setHistoryOpen(false);
    setSaveVersionRequest(0);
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
    if (!doc) return;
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
    setEditorEpoch((v) => v + 1);
    setEditor(null);
    setSource(null);
    setBlocks([]);
    requestAnimationFrame(() => {
      documentScroll.current?.scrollTo(0, 0);
      if (historyOpen) document.getElementById("history-panel-title")?.focus();
    });
  }
  function duplicateVersion(version: Version) {
    if (!doc) return;
    const title = versionFileTitle(doc.title, version);
    const history = forkHistory(doc.revisions, version);
    newFile(doc.folder, title, version.markdown, history);
    setHistoryNotice(
      history.length
        ? `Forked ${versionTitle(version)} into a new file, with its ${history.length === 1 ? "earlier version" : `${history.length} earlier versions`}.`
        : `Forked ${versionTitle(version)} into a new file.`,
    );
    focusWhenReady.current = true;
  }
  function editorReady(focusable: { focus(): void }) {
    if (!focusWhenReady.current) return;
    focusWhenReady.current = false;
    requestAnimationFrame(() => focusable.focus());
  }
  function saveShortcut() {
    // Browsers autosave to this device. Ctrl/⌘+S confirms that instead of
    // filling Downloads; File menu → Export… downloads a copy.
    if (desktop) saveFile();
    else retrySave();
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
    focus,
    toggleHistory: () => {},
    escapeHistory,
    previewing: false,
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
    focus,
    toggleHistory: () => (historyOpen ? closeHistory() : openHistory()),
    escapeHistory,
    previewing: !!preview,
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
        // Find sits above version history, so it closes first.
        if (actions.current.findVisible) {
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
      // defaults are in keybindings.ts. Typewriter mode and full screen are
      // handled in useWritingFocus, comments in the editor.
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
        ] as const
      ).find((id) => isCommand(event, id));
      if (!command) return;
      event.preventDefault();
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
    };
    window.addEventListener("keydown", before, true);
    document.addEventListener("keydown", handler);
    return () => {
      window.removeEventListener("keydown", before, true);
      document.removeEventListener("keydown", handler);
    };
  }, []);
  function submitDialog(event: FormEvent) {
    event.preventDefault();
    if (!dialog || !workspace || !doc) return;
    setError("");
    const value = dialog.value.trim();
    if (dialog.type === "newFile") {
      if (!validTitle(value))
        return setError("Enter a file name without slashes.");
      newFile(dialog.folder || "", value);
      return;
    }
    if (dialog.type === "newFolder") {
      // "Essays/Notes" still makes both.
      const path = inFolder(dialog.folder || "", value);
      if (!value || !validFolder(value))
        return setError("Enter a valid folder name.");
      if (
        allFolders(workspace).some(
          (f) => f.toLowerCase() === path.toLowerCase(),
        )
      )
        return setError("That folder already exists.");
      setWorkspace({
        ...workspace,
        folders: [...new Set([...workspace.folders, ...folderPathsOf(path)])],
      });
    }
    if (dialog.type === "renameFile" && !renameDocument(dialog.id!, value))
      return;
    if (dialog.type === "renameFolder") {
      const folder = dialog.folder!;
      // Only its name: a slash would move it.
      if (!value || value.includes("/") || !validFolder(value))
        return setError("Enter a folder name without slashes.");
      const renamed = inFolder(parentOf(folder), value);
      if (!moveFolder(folder, renamed)) return;
      dialogReturnRow.current = renamed;
    }
    if (dialog.type === "deleteFile") {
      const docs = workspace.docs.filter((d) => d.id !== dialog.id);
      if (!docs.length) docs.push(makeDoc("Untitled"));
      setWorkspace({
        ...workspace,
        docs,
        activeId:
          workspace.activeId === dialog.id ? docs[0].id : workspace.activeId,
      });
      if (workspace.activeId === dialog.id) {
        setEditor(null);
        setSource(null);
        setSourceMode(false);
      }
    }
    if (dialog.type === "deleteFolder") {
      const folder = dialog.folder!;
      if (
        workspace.docs.some(
          (d) => d.folder === folder || d.folder.startsWith(`${folder}/`),
        )
      )
        return setError("Move or delete the files inside this folder first.");
      setWorkspace({
        ...workspace,
        folders: workspace.folders.filter(
          (f) => f !== folder && !f.startsWith(`${folder}/`),
        ),
      });
    }
    setDialog(null);
    setMenu(null);
  }
  /** Moves the dialog's file or folder into `destination`. */
  function moveInto(destination: string) {
    if (!dialog || !workspace) return;
    setError("");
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
      <main className="recovery">
        <h1>Your writing couldn’t be opened</h1>
        <p role="alert">{loadError}</p>
        <Button variant="ghost" onClick={load}>
          Try again
        </Button>
        <input
          ref={backupInput}
          type="file"
          hidden
          accept=".json"
          onChange={restoreBackup}
        />
        <Button variant="ghost" onClick={() => backupInput.current?.click()}>
          Restore backup…
        </Button>
        <Button
          variant="ghost"
          onClick={async () => {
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
        >
          Download saved workspace
        </Button>
        {/* A waiting version may be the one that can open it. */}
        <UpdateNotice
          saved={saveState === "Saved"}
          prepare={async () => !unsaved() && !stagedRestore.current}
        />
      </main>
    );
  if (!workspace || !doc)
    return (
      <main className="loading" role="status">
        Opening your writing…
      </main>
    );
  const folders = allFolders(workspace);
  const selectedWords = selection ? countWords(selection) : 0;
  const textLevel = usingSource
    ? blocks.find((b) => b.id === sourceBlockId)?.level || 0
    : format?.heading || 0;
  const setTextLevel = (level: number) => {
    if (usingSource) source?.format(level ? "heading" : "paragraph", level);
    else if (level)
      editor
        ?.chain()
        .focus()
        .setHeading({ level: level as 1 | 2 | 3 | 4 | 5 | 6 })
        .run();
    else editor?.chain().focus().setParagraph().run();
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
    !usingSource &&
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
  const linking = dialog?.type === "link";
  const moving = dialog?.type === "moveFile" || dialog?.type === "moveFolder";
  const namesFolder =
    dialog?.type === "newFolder" || dialog?.type === "renameFolder";
  const creating = dialog?.type === "newFile" || dialog?.type === "newFolder";
  const naming = namesFolder || creating || dialog?.type === "renameFile";
  const deleting =
    dialog?.type === "deleteFile" || dialog?.type === "deleteFolder";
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
    return (
      <SearchList
        kind={moving ? "folders" : "files"}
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
                  detail: f ? parentOf(f) || "Top level" : "Not in a folder",
                }))
            : workspace.docs
                .filter(
                  (d) =>
                    !(linking && d.id === doc.id) && found(documentPath(d)),
                )
                .map((d) => ({
                  id: d.id,
                  name: d.title,
                  detail: d.folder || "Top level",
                }))
        }
        onPick={(id) => {
          if (moving) return moveInto(id);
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
  const tree = (parent = "", depth = 0): ReactNode => (
    <>
      {treeChildren(workspace, parent, folders).map((child) => {
        if (child.kind === "folder") {
          const folder = child.path;
          return (
            <Collapsible
              key={folder}
              className="tree-folder"
              open={!collapsed.includes(folder)}
              onOpenChange={(open) =>
                setCollapsed((old) =>
                  open
                    ? old.filter((item) => item !== folder)
                    : [...old, folder],
                )
              }
            >
              <div
                {...reorder.row(
                  child,
                  parent,
                  depth,
                  !collapsed.includes(folder),
                )}
              >
                <CollapsibleTrigger asChild>
                  <TreeName
                    variant="ghost"
                    className="tree-name folder-name justify-start"
                    aria-expanded={!collapsed.includes(folder)}
                    onKeyDown={reorder.keyDown(child, parent)}
                  >
                    {collapsed.includes(folder) ? (
                      <ChevronRight size={14} />
                    ) : (
                      <ChevronDown size={14} />
                    )}
                    <Folder size={15} />
                    <span>{folder.split("/").at(-1)}</span>
                  </TreeName>
                </CollapsibleTrigger>
                <WriterMenu
                  open={menu === `folder:${folder}`}
                  onOpenChange={(open) =>
                    setMenu(open ? `folder:${folder}` : null)
                  }
                  side="right"
                  align="start"
                  trigger={
                    <Tool title="More" label={`Folder actions: ${folder}`}>
                      <MoreHorizontal size={15} />
                    </Tool>
                  }
                >
                  <DropdownMenuItem
                    onSelect={() => {
                      openWriterDialog({ type: "newFile", value: "", folder });
                      setMenu(null);
                    }}
                  >
                    New file
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      openWriterDialog({
                        type: "newFolder",
                        value: "",
                        folder,
                      });
                      setMenu(null);
                    }}
                  >
                    New folder
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      openWriterDialog({
                        type: "renameFolder",
                        value: folderName(folder),
                        folder,
                      });
                      setMenu(null);
                    }}
                  >
                    Rename
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      openWriterDialog({
                        type: "moveFolder",
                        value: "",
                        folder,
                      });
                      setMenu(null);
                    }}
                  >
                    Move
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      setExportScope({ kind: "folder", folder });
                      setMenu(null);
                    }}
                  >
                    Export…
                  </DropdownMenuItem>
                  <ReorderItems
                    reorder={reorder}
                    child={child}
                    parent={parent}
                    close={() => setMenu(null)}
                  />
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => {
                      openWriterDialog({
                        type: "deleteFolder",
                        value: "",
                        folder,
                      });
                      setMenu(null);
                    }}
                  >
                    Delete
                  </DropdownMenuItem>
                </WriterMenu>
              </div>
              <CollapsibleContent>
                {!collapsed.includes(folder) && tree(folder, depth + 1)}
              </CollapsibleContent>
            </Collapsible>
          );
        }
        const file = child.doc;
        const row = reorder.row(child, parent, depth);
        return (
          <div
            {...row}
            className={cn(row.className, file.id === doc.id && "selected")}
            key={file.id}
          >
            <TreeName
              variant="ghost"
              className="tree-name justify-start"
              onClick={() => selectDoc(file.id)}
              aria-current={file.id === doc.id ? "page" : undefined}
              onKeyDown={reorder.keyDown(child, parent)}
            >
              <FileText size={15} />
              <span>{file.title}</span>
            </TreeName>
            <WriterMenu
              open={menu === file.id}
              onOpenChange={(open) => setMenu(open ? file.id : null)}
              side="right"
              align="start"
              trigger={
                <Tool title="More" label={`File actions: ${file.title}`}>
                  <MoreHorizontal size={15} />
                </Tool>
              }
            >
              <DropdownMenuItem
                onSelect={() => {
                  openWriterDialog({
                    type: "renameFile",
                    value: file.title,
                    id: file.id,
                  });
                  setMenu(null);
                }}
              >
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  openWriterDialog({
                    type: "moveFile",
                    value: "",
                    id: file.id,
                  });
                  setMenu(null);
                }}
              >
                Move
              </DropdownMenuItem>
              <ReorderItems
                reorder={reorder}
                child={child}
                parent={parent}
                close={() => setMenu(null)}
              />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  openWriterDialog({
                    type: "deleteFile",
                    value: "",
                    id: file.id,
                  });
                  setMenu(null);
                }}
              >
                Delete
              </DropdownMenuItem>
            </WriterMenu>
          </div>
        );
      })}
    </>
  );
  const updateProps = {
    saved: saveState === "Saved",
    prepare: async () => {
      // Also gives the browser a moment to offer the new version.
      await new Promise((done) => setTimeout(done, 50));
      return (await finishSaves()) === true;
    },
  };
  const sidebarContent = (
    <aside
      className={cn("sidebar", mobile && "h-full w-full border-0")}
      aria-label="Files"
    >
      <header className="sidebar-heading">
        <FdnWordmark height={18} className="brand" />
        <Tool title="Hide files" onClick={() => setSidebar(false)}>
          <PanelLeft size={17} />
        </Tool>
      </header>
      <div className={cn("file-controls", filter && "searching")}>
        <Label className="file-search">
          <Search size={14} />
          <Input
            className="h-auto rounded-none border-0 bg-transparent p-0 text-xs shadow-none focus-visible:ring-0 md:text-xs dark:bg-transparent"
            placeholder="Search"
            aria-label="Search files"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {filter && (
            <Tool title="Clear search" onClick={() => setFilter("")}>
              <X size={13} />
            </Tool>
          )}
        </Label>
        {!filter && (
          <div className="file-actions">
            <Tool
              title="New folder"
              onClick={() => openWriterDialog({ type: "newFolder", value: "" })}
            >
              <FolderPlus size={16} />
            </Tool>
            <Tool
              title="New file"
              onClick={() => openWriterDialog({ type: "newFile", value: "" })}
            >
              <Plus size={18} />
            </Tool>
          </div>
        )}
      </div>
      <ScrollArea className="file-tree min-h-0 flex-1">
        <nav
          aria-label="Documents"
          className={cn("file-tree-root", reorder.rootTarget && "drop-target")}
          {...reorder.root}
        >
          <span className="sr-only" aria-live="polite">
            {reorder.status}
          </span>
          {filter ? (
            <SearchResults
              docs={workspace.docs}
              query={filter}
              onSelect={selectDoc}
            />
          ) : (
            tree()
          )}
        </nav>
      </ScrollArea>
      <footer className="sidebar-footer">
        <Button
          variant="ghost"
          className="sidebar-settings"
          onClick={() => openSettings()}
        >
          <SettingsIcon size={16} aria-hidden />
          Settings
        </Button>
        <WritingStats workspace={workspace} onGoals={updateGoals} />
        <UpdateButton {...updateProps} />
      </footer>
    </aside>
  );
  return (
    <div
      ref={app}
      className={`app ${focus ? "focus-mode" : ""} ${sidebar ? "sidebar-open" : "sidebar-closed"}`}
    >
      {writingFocus.notice}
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
              {!sidebar && (
                <Tool title="Show files" onClick={() => setSidebar(true)}>
                  <PanelLeft size={18} />
                </Tool>
              )}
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
            </div>
            <div className="topbar-actions">
              <span className="document-status">
                <WritingGoals
                  workspace={workspace}
                  doc={doc}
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
              {Comments && comments && <Comments.CommentCount c={comments} />}
              <Tool
                title={titled("Typewriter mode", "typewriter")}
                active={writingFocus.settings.typewriter}
                onClick={writingFocus.toggleTypewriter}
              >
                <AlignVerticalSpaceAround size={17} />
              </Tool>
              <Tool
                title={titled("Focus mode", "focusMode")}
                onClick={() => {
                  setFocus(true);
                  setMenu(null);
                }}
              >
                <Focus size={17} />
              </Tool>
              <WriterMenu
                open={menu === "app"}
                onOpenChange={(open) => setMenu(open ? "app" : null)}
                trigger={
                  <Tool title="File menu">
                    <MoreHorizontal size={19} />
                  </Tool>
                }
              >
                {/* In the browser, Markdown is one of the formats in Export…. */}
                {desktop && (
                  <DropdownMenuItem
                    onSelect={() => {
                      saveFile();
                      setMenu(null);
                    }}
                  >
                    Save selected file
                  </DropdownMenuItem>
                )}
                {desktop && (
                  <DropdownMenuItem
                    onSelect={() => {
                      saveFile(true);
                      setMenu(null);
                    }}
                  >
                    Save as…
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onSelect={() => {
                    setExportScope({ kind: "doc", id: doc.id });
                    setMenu(null);
                  }}
                >
                  Export…
                </DropdownMenuItem>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    {desktop ? "Open" : "Import"}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuSubContent>
                      <DropdownMenuItem
                        onSelect={() => {
                          setMenu(null);
                          if (desktop) openNative();
                          else importInput.current?.click();
                        }}
                      >
                        {desktop ? "Open files" : "Import files"}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => {
                          setMenu(null);
                          if (desktop) openNative(true);
                          else folderInput.current?.click();
                        }}
                      >
                        {desktop ? "Open folder" : "Import folder"}
                      </DropdownMenuItem>
                    </DropdownMenuSubContent>
                  </DropdownMenuPortal>
                </DropdownMenuSub>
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
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => openFind()}>
                  Find
                </DropdownMenuItem>
                {/* The check sits on the right, so the names line up. */}
                <DropdownMenuCheckboxItem
                  className="pr-8 pl-2 [&>span:first-child]:right-2 [&>span:first-child]:left-auto"
                  checked={toolbar}
                  onCheckedChange={setToolbar}
                >
                  Show formatting
                </DropdownMenuCheckboxItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => openHistory()}>
                  Version history
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => openHistory(true)}>
                  Save version…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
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
                  Delete file…
                </DropdownMenuItem>
              </WriterMenu>
            </div>
          </header>
        )}
        {focus && (
          <Button
            variant="ghost"
            className="exit-focus"
            onClick={() => setFocus(false)}
          >
            Exit focus <kbd>Esc</kbd>
          </Button>
        )}
        {error && !dialog && (
          <Alert
            variant="destructive"
            className="error-banner flex items-center gap-3"
          >
            <AlertDescription className="flex-1">{error}</AlertDescription>
            {(error === OUT_OF_SPACE ||
              error === NEWER_FORMAT_SAVED ||
              error === SAVED_ELSEWHERE) && (
              <Button variant="ghost" onClick={() => openSettings("storage")}>
                Storage and backup
              </Button>
            )}
            {error === NEWER_SAVED && (
              <Button variant="ghost" onClick={() => location.reload()}>
                Reload
              </Button>
            )}
            {saveState === "Not saved" && (
              <Button variant="ghost" onClick={retrySave}>
                Retry save
              </Button>
            )}
            <Tool title="Dismiss message" onClick={() => setError("")}>
              <X size={15} />
            </Tool>
          </Alert>
        )}
        {undoCopy && !dialog && (
          <Alert
            role="status"
            className="restore-banner flex items-center gap-3"
          >
            <AlertDescription className="flex-1">
              Backup restored. Your previous writing was kept.
            </AlertDescription>
            <Button variant="ghost" onClick={() => restoreFromCopy(undoCopy)}>
              Undo restore
            </Button>
            <Tool
              title="Dismiss restore message"
              onClick={() => setUndoCopy(null)}
            >
              <X size={15} />
            </Tool>
          </Alert>
        )}
        {!focus && toolbar && !preview && (
          <div
            className="formatbar"
            aria-label="Formatting"
            // On phones a tap on the bar leaves the focus in the writing, so
            // the keyboard stays up and the selection stays put.
            onMouseDown={(event) => phone && event.preventDefault()}
          >
            <Tool
              title={usingSource ? "Visual editor" : "Edit Markdown source"}
              active={usingSource}
              disabled={!!doc.sourceOnlyReason}
              onPointerEnter={SourceEditor.preload}
              onFocus={SourceEditor.preload}
              onClick={() => {
                // The blocks as the visual editor has them, for the source
                // to keep: held here, not written, until the writer edits.
                switched.current =
                  !usingSource && editor
                    ? {
                        id: doc.id,
                        anchors: anchorsForSource(editor, doc.markdown),
                      }
                    : null;
                setSourceMode((v) => !v);
                setEditor(null);
                setSource(null);
                setBlocks([]);
                setEditorEpoch((v) => v + 1);
              }}
            >
              Md
            </Tool>
            <Separator
              orientation="vertical"
              className="mx-1 h-4 w-px shrink-0"
            />
            {phone ? (
              <PhoneTextStyle
                level={textLevel}
                disabled={!ready}
                onPick={setTextLevel}
              />
            ) : (
              <Select
                disabled={!ready}
                onOpenChange={(open) => {
                  if (open) stylePicked.current = false;
                }}
                value={String(textLevel)}
                onValueChange={(value) => {
                  stylePicked.current = true;
                  const level = Number(value);
                  // Apply after the popup releases its focus trap so typing can
                  // resume in either editor rather than in a dismissed menu.
                  requestAnimationFrame(() => setTextLevel(level));
                }}
              >
                <SelectTrigger
                  aria-label="Text style"
                  className="h-8 w-[112px] gap-1 border-0 bg-transparent px-2 text-xs shadow-none max-[759px]:w-[100px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent
                  side="top"
                  onCloseAutoFocus={(event) => {
                    if (stylePicked.current) event.preventDefault();
                  }}
                >
                  <SelectItem value="0">Normal text</SelectItem>
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      Heading {n}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {[
              {
                name: "Bold",
                icon: Bold,
                format: "bold",
                run: () => editor?.chain().focus().toggleBold().run(),
              },
              {
                name: "Italic",
                icon: Italic,
                format: "italic",
                run: () => editor?.chain().focus().toggleItalic().run(),
              },
              {
                name: "Bullet list",
                icon: List,
                format: "bulletList",
                run: () => editor?.chain().focus().toggleBulletList().run(),
              },
              {
                name: "Numbered list",
                icon: ListOrdered,
                format: "orderedList",
                run: () => editor?.chain().focus().toggleOrderedList().run(),
              },
              {
                name: "Quote",
                icon: Quote,
                format: "blockquote",
                run: () => editor?.chain().focus().toggleBlockquote().run(),
              },
            ].map(({ name, icon: Icon, format: kind, run }) => (
              <Tool
                key={name}
                title={name}
                disabled={!ready}
                active={
                  !usingSource &&
                  !!format?.[kind as "bold" | "italic" | "bulletList"]
                }
                onClick={() =>
                  usingSource ? source?.format(kind as SourceFormat) : run()
                }
              >
                <Icon size={16} />
              </Tool>
            ))}
            <Tool
              title={titled("Link", "link")}
              active={!usingSource && !!format?.link}
              disabled={!ready}
              onClick={openLinkDialog}
            >
              <Link2 size={16} />
            </Tool>
            <Separator
              orientation="vertical"
              className="mx-1 h-4 w-px shrink-0 history-control"
            />
            <Tool
              title="Undo"
              className="history-control"
              disabled={
                !ready || (usingSource ? !source?.canUndo() : !format?.canUndo)
              }
              onClick={() =>
                usingSource
                  ? source?.undo()
                  : editor?.chain().focus().undo().run()
              }
            >
              <Undo2 size={16} />
            </Tool>
            <Tool
              title="Redo"
              className="history-control"
              disabled={
                !ready || (usingSource ? !source?.canRedo() : !format?.canRedo)
              }
              onClick={() =>
                usingSource
                  ? source?.redo()
                  : editor?.chain().focus().redo().run()
              }
            >
              <Redo2 size={16} />
            </Tool>
          </div>
        )}
        {(findVisible || findLeaving) && (
          <FindBar
            key={doc.id}
            leaving={!findVisible}
            editor={editor}
            source={source}
            usingSource={usingSource}
            text={doc.markdown}
            request={findRequest}
            onClose={closeFind}
            onReplaceInFiles={(options) => {
              closeFind();
              openProjectReplace(options);
            }}
          />
        )}
        <div className="document-scroll" ref={documentScroll}>
          {preview && (
            <VersionPreview
              key={preview.id}
              doc={doc}
              version={preview}
              showChanges={showChanges}
              onRestore={restore}
              onDuplicate={duplicateVersion}
              onExit={() => exitPreview()}
            />
          )}
          {/* The editor stays mounted under a preview to keep its undo history. */}
          <article className="document" hidden={!!preview}>
            {usingSource && doc.sourceOnlyReason && (
              <p className="source-notice" role="note">
                {doc.sourceOnlyReason} The visual editor returns when this
                syntax is removed.
              </p>
            )}
            {usingSource ? (
              <Suspense fallback={<p>Opening source…</p>}>
                <SourceEditor
                  key={`source-${doc.id}-${editorEpoch}`}
                  markdown={doc.markdown}
                  anchors={
                    switched.current?.id === doc.id
                      ? switched.current.anchors
                      : doc.sourceAnchors
                  }
                  fade={writingFocus.settings.typewriter}
                  onOpenLink={openLink}
                  onReady={(handle) => {
                    setSource(handle);
                    setSourceMode(true);
                    editorReady(handle);
                  }}
                  onChange={(markdown, next, byWriter) =>
                    byWriter
                      ? changed(doc.id, markdown, undefined, next, true)
                      : setBlocks(next)
                  }
                  onSelection={(id, quote) => {
                    setSourceBlockId(id);
                    setSelection(quote);
                  }}
                />
              </Suspense>
            ) : (
              <WritingEditor
                key={`${doc.id}-${editorEpoch}`}
                doc={doc}
                fade={writingFocus.settings.typewriter}
                commentHub={comments?.hub ?? commentTracker}
                onOpenLink={openLink}
                onReady={(ready) => {
                  setEditor(ready);
                  editorReady(ready.view);
                }}
                onUnsafe={(reason) => {
                  patch(doc.id, (d) => ({ ...d, sourceOnlyReason: reason }));
                  setEditor(null);
                }}
                onChange={(markdown, content, next, didChange, byWriter) => {
                  setBlocks(next);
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
            {Comments && comments && <Comments.CommentMargin c={comments} />}
          </article>
        </div>
        {(historyOpen || historyLeaving !== null) && (
          <HistoryPanel
            key={historyOpen ? historyRound : historyLeaving!}
            leaving={!historyOpen}
            doc={doc}
            previewId={preview ? preview.id : null}
            saveRequest={saveVersionRequest}
            notice={historyNotice}
            showChanges={showChanges}
            onShowChanges={setShowChanges}
            onPreview={(id) => (id ? showPreview(id) : exitPreview())}
            onClose={() => closeHistory()}
            onRevisions={(revisions) =>
              patch(doc.id, (d) => ({ ...d, revisions }))
            }
            settle={(revisions) => settleRevisions(doc.id, revisions)}
            onRestore={restore}
            onDuplicate={duplicateVersion}
          />
        )}
        {Comments && comments && <Comments.CommentsLayer c={comments} />}
        {editor && !usingSource && !focus && !preview && (
          <SectionNav editor={editor} scroller={documentScroll} />
        )}
        {editor && (
          <Popover
            open={showLinkActions}
            // Visibility follows the caret and editor focus. Only Escape hides
            // the actions while the caret stays in the same link.
            onOpenChange={() => {}}
          >
            <PopoverAnchor virtualRef={caretAnchor} />
            <PopoverContent
              side="bottom"
              align="start"
              sideOffset={6}
              className="link-actions flex w-auto max-w-[min(360px,calc(100vw-24px))] items-center gap-1 p-1"
              role="toolbar"
              aria-label="Link actions"
              // Typing continues in the text; these actions never take focus.
              onOpenAutoFocus={(event) => event.preventDefault()}
              onCloseAutoFocus={(event) => event.preventDefault()}
              onEscapeKeyDown={() => setLinkActionsDismissed(true)}
              onInteractOutside={(event) => {
                if ((event.target as Element | null)?.closest?.(".tiptap"))
                  event.preventDefault();
              }}
              onMouseDown={(event) => event.preventDefault()}
            >
              <span className="link-actions-href" title={format?.link || ""}>
                {format?.link}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => format?.link && openLink(format.link)}
              >
                Open
                <kbd className="max-[759px]:hidden">{shortcut("Enter")}</kbd>
              </Button>
              <Button variant="ghost" size="sm" onClick={openLinkDialog}>
                Edit
              </Button>
            </PopoverContent>
          </Popover>
        )}
      </main>
      <UiDialog
        open={!!dialog}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        {dialog && (
          <Panel
            ref={modal}
            hideTitle={!deleting}
            title={
              {
                newFile: "New file",
                newFolder: "New folder",
                renameFile: "Rename file",
                moveFile: "Move file",
                renameFolder: "Rename folder",
                moveFolder: "Move folder",
                deleteFile: "Delete file",
                deleteFolder: "Delete folder",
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
              if (resumeWritingAfterDialog.current) {
                resumeWritingAfterDialog.current = false;
                focusWriting();
                return;
              }
              // What opened it may be gone: moving or renaming draws a new
              // row in the file list, and deleting leaves none, so there
              // focus goes to the open file's.
              const previous = dialogReturnFocus.current;
              const row = dialogReturnRow.current;
              const next = previous?.isConnected
                ? previous
                : (row !== null &&
                    document.querySelector<HTMLElement>(
                      `[data-tree-path="${CSS.escape(row)}"] .tree-name`,
                    )) ||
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
                <PanelFooter list enter="Select" />
              </>
            ) : moving ? (
              <>
                {searchList(
                  dialog.value,
                  "Find a folder",
                  `Move “${dialogFile?.title ?? folderName(dialogFolder)}” to…`,
                )}
                {dialogError}
                <PanelFooter list enter="Move" />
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
                  <PanelFooter list enter="Select">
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
                      <Folder size={16} aria-hidden />
                    ) : (
                      <FileText size={16} aria-hidden />
                    )}
                    <Input
                      className={PANEL_FIELD}
                      aria-label={namesFolder ? "Folder name" : "File name"}
                      placeholder={namesFolder ? "Folder name…" : "File name…"}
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
                      docs={workspace.docs}
                    />
                  ) : dialog.type === "deleteFolder" ? (
                    <p>{`“${folderName(dialogFolder)}” will be removed if it contains no files.`}</p>
                  ) : (
                    // What the field is for, as there is no visible title.
                    !error && (
                      <p className="panel-hint">
                        {creating
                          ? `${namesFolder ? "New folder" : "New file"} ${
                              dialogFolder
                                ? `in “${folderName(dialogFolder)}”`
                                : "at the top level"
                            }`
                          : `Rename “${dialogFile?.title ?? folderName(dialogFolder)}”`}
                      </p>
                    )
                  )}
                </div>
                <PanelFooter
                  enter={naming ? (creating ? "Create" : "Rename") : undefined}
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    data-dialog-cancel
                    onClick={() => setDialog(null)}
                  >
                    Cancel
                  </Button>
                  {deleting ? (
                    <Button variant="destructive" size="sm" data-confirm>
                      Delete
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
      {exportScope && (
        <Suspense fallback={null}>
          <ExportDialog
            onClose={() => closeOver(() => setExportScope(null))}
            scope={exportScope}
            docs={latest.current?.docs ?? workspace.docs}
            layout={workspace}
            desktop={desktop}
          />
        </Suspense>
      )}
      {settingsOpen !== null && (
        <Suspense fallback={null}>
          <SettingsDialog
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
            section={settingsSection}
            settings={workspace.settings}
            onChange={updateSettings}
            docs={workspace.docs}
            onKeepVersions={keepVersionsFor}
            onRemoveOldVersions={removeOldVersions}
            desktop={!!desktop}
            onBackup={(settings) =>
              downloadBackup(
                JSON.stringify({ ...latest.current, settings }, null, 2),
              )
            }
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
                  throw new Error(
                    "That copy of your writing is no longer kept.",
                  );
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
            newVersion={updateProps}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const previous = settingsReturnFocus.current;
              settingsReturnFocus.current = null;
              if (previous?.isConnected && previous !== document.body)
                previous.focus();
              else focusWriting();
            }}
          />
        </Suspense>
      )}
      {projectReplace && workspace && (
        <Suspense fallback={null}>
          <ProjectReplaceDialog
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
                  setBlocks([]);
                },
                desktop,
              });
              // It saves files on disk too, and reports any that fail.
              if (desktop)
                trackFileSave(replacing.then((r) => !r.failed.length));
              return replacing;
            }}
          />
        </Suspense>
      )}
      {/* The file panel has its own update button while it's in view. */}
      {!(sidebar && !focus) && (
        <UpdateNotice {...updateProps} bar={!focus && toolbar && !preview} />
      )}
    </div>
  );
}
