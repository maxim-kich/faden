import {
  File,
  PanelLeft,
  Plus,
  Search,
  Settings as SettingsIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tool } from "./Tool";
import { AccountButton } from "./AccountButton";
import { useFolderWords } from "./folderWords";

/** How long the pointer rests on a button before what it opens shows, and
    how long it may be away before that closes again, in milliseconds. */
const HOVER_OPEN = 175;
const HOVER_CLOSE = 250;
/** From a strip button to what it opens: past the tray, onto the desk. */
const STRIP_GAP = 14;
/** The least room a flyout leaves to the window's edge; a longer file
    list scrolls inside it. */
const WINDOW_EDGE = 12;

/** Opens a popover or menu on a mouse hover as well as on a click, a tap or
    the keyboard. Opened by hovering, it closes when the pointer leaves both
    the button and what opened, and it neither takes nor gives back the
    focus, so the writing keeps its caret. */
function useHoverOpen(onOpen?: () => void) {
  const [open, setOpen] = useState(false);
  const timer = useRef(0);
  const hovered = useRef(false);
  const pressed = useRef(false);
  // Where the focus was when it opened by hovering.
  const before = useRef<HTMLElement | null>(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const after = (ms: number, next: boolean) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (next) {
        hovered.current = true;
        before.current = document.activeElement as HTMLElement | null;
        onOpen?.();
      }
      setOpen(next);
    }, ms);
  };
  const enter = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    if (!open) after(HOVER_OPEN, true);
    else clearTimeout(timer.current);
  };
  const leave = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    if (!open) clearTimeout(timer.current);
    else if (hovered.current) after(HOVER_CLOSE, false);
  };
  return {
    open,
    /** Opened by hovering: it doesn't move the focus. */
    hovered,
    onOpenChange: (next: boolean) => {
      clearTimeout(timer.current);
      // A click on the button of one opened by hovering keeps it open.
      if (!next && pressed.current && hovered.current) {
        hovered.current = pressed.current = false;
        return;
      }
      pressed.current = false;
      if (next) {
        hovered.current = false;
        onOpen?.();
      }
      setOpen(next);
    },
    trigger: {
      onPointerEnter: enter,
      onPointerLeave: leave,
      onPointerDownCapture: () => {
        pressed.current = true;
      },
    },
    content: {
      // Back on it before it closes: it stays. On one still fading out,
      // as when a dialog it opened goes away, it doesn't open again.
      onPointerEnter: (e: React.PointerEvent) => {
        if (e.pointerType === "mouse" && open) clearTimeout(timer.current);
      },
      onPointerLeave: leave,
      onOpenAutoFocus: (e: Event) => {
        if (hovered.current) e.preventDefault();
      },
      onCloseAutoFocus: (e: Event) => {
        if (!hovered.current) return;
        e.preventDefault();
        // Back where it was only if it was inside, or lost: never away
        // from where the writer has just put it, such as a click outside.
        const active = document.activeElement;
        const box = e.currentTarget as HTMLElement | null;
        if (!active || active === document.body || box?.contains(active))
          before.current?.focus({ preventScroll: true });
      },
    },
  };
}

/** 28px square, with the file list rows' hover. In a column of these a
    tooltip shows beside its button (tipSide), not over the next one up,
    where it would hold on while the pointer moves there. */
const look = "size-7 hover:bg-sidebar-row-hover hover:text-foreground";
/** On, like the open file's row and the open statistics button: raised,
    and it stays so under the pointer. */
const on = cn(look, "hover:bg-sidebar-row-selected", "panel-strip-on");

/** The file list, closed, as a narrow strip of buttons on the
    desk's left edge. Each opens the file list, or does what its button
    there does. */
export function FilesStrip({
  file,
  showFiles,
  searchFiles,
  newFile,
  newFolder,
  browse,
  tree,
  trash,
  openSettings,
  update,
}: {
  /** The open file's name, or the Scroll's. */
  file: string;
  showFiles: () => void;
  searchFiles: () => void;
  newFile: () => void;
  newFolder: () => void;
  /** Gets the file tree ready to show the open file's row. */
  browse: () => void;
  /** The file tree, for the open file's button; `close` closes it. */
  tree: (close: () => void) => ReactNode;
  /** The trash's row, under the tree. */
  trash: (close: () => void) => ReactNode;
  openSettings: () => void;
  /** The update button, above Settings while a new version waits. */
  update?: ReactNode;
}) {
  const words = useFolderWords();
  const files = useHoverOpen(browse);
  const adding = useHoverOpen();
  // While any of the strip's menus is open, none of its buttons has a
  // tooltip: it would lie over the menu.
  const busy = files.open || adding.open;
  return (
    <nav className="panel-strip files-strip" aria-label="Files">
      {/* The tray, a layer of its own so it can slide as the list closes. */}
      <div className="files-strip-tray" aria-hidden />
      <div className="panel-strip-group">
        <Tool
          className={look}
          title="Show files"
          quiet={busy}
          tipSide="right"
          onClick={showFiles}
        >
          <PanelLeft size={16} />
        </Tool>
        <Tool
          className={look}
          title="Search files"
          quiet={busy}
          tipSide="right"
          onClick={searchFiles}
        >
          <Search size={16} />
        </Tool>
        <DropdownMenu
          modal={false}
          open={adding.open}
          onOpenChange={adding.onOpenChange}
        >
          <DropdownMenuTrigger asChild>
            <Tool
              className={look}
              title={`New file or ${words.folder}`}
              // What it opens on hover says what it does: no tooltip.
              quiet
              tipSide="right"
              {...adding.trigger}
            >
              <Plus size={16} />
            </Tool>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="right"
            sideOffset={STRIP_GAP}
            align="start"
            className="shadow-(--shadow-float)"
            {...adding.content}
          >
            <DropdownMenuItem onSelect={newFile}>New file</DropdownMenuItem>
            <DropdownMenuItem onSelect={newFolder}>
              New {words.folder}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Popover open={files.open} onOpenChange={files.onOpenChange}>
          <PopoverTrigger asChild>
            <Tool
              title={file}
              label={`Browse files, ${file} open`}
              className={on}
              // What it opens on hover says what it does: no tooltip.
              quiet
              tipSide="right"
              {...files.trigger}
            >
              <File size={16} />
            </Tool>
          </PopoverTrigger>
          <PopoverContent
            side="right"
            sideOffset={STRIP_GAP}
            align="start"
            collisionPadding={WINDOW_EDGE}
            className="strip-tree w-64 shadow-(--shadow-float) max-h-[min(480px,calc(100dvh-24px))] overflow-y-auto overscroll-contain p-1.5"
            aria-label="Files"
            {...files.content}
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              const content = e.currentTarget as HTMLElement;
              const row =
                content.querySelector<HTMLElement>('[aria-current="page"]') ??
                content.querySelector<HTMLElement>(".tree-name");
              // A long list scrolls to the open file's row, and again once
              // the flyout has grown to full size, unless the writer has
              // scrolled it by then; from the keyboard or a click the focus
              // goes there too.
              if (!files.hovered.current) row?.focus({ preventScroll: true });
              row?.scrollIntoView({ block: "nearest" });
              const at = content.scrollTop;
              content.addEventListener(
                "animationend",
                () => {
                  if (content.scrollTop === at)
                    row?.scrollIntoView({ block: "nearest" });
                },
                { once: true },
              );
            }}
          >
            <nav aria-label="Documents" className="file-tree-root">
              {tree(() => files.onOpenChange(false))}
            </nav>
            {trash(() => files.onOpenChange(false))}
          </PopoverContent>
        </Popover>
      </div>
      <div className="panel-strip-foot">
        {update}
        <AccountButton strip className={look} quiet={busy} />
        <Tool
          className={look}
          title="Settings"
          quiet={busy}
          tipSide="right"
          onClick={openSettings}
        >
          <SettingsIcon size={16} />
        </Tool>
      </div>
    </nav>
  );
}

/** One of the views card's switches. */
export type View = {
  title: string;
  icon: ReactNode;
  on: boolean;
  disabled?: boolean;
  /** Why it can't be used just now. Unlike `disabled`, it keeps its place
   *  in the Tab order and shows the reason in its tooltip. */
  blocked?: string;
  /** Why it didn't work the last time, said in the same way; a click tries
   *  again. */
  failed?: string;
  /** A small number on the icon: open comments, say. */
  count?: number;
  /** Starts loading what it opens, when the pointer or focus reaches it. */
  preload?: () => void;
  toggle: () => void;
};

/** A card at the desk's right edge, level with the sheet's
    top, that switches the writing's views (version history, find,
    Markdown, formatting) and, under a divider, its mode (focus)
    and, under another, the writing's helpers (comments and
    proofreading), whose panels open there too. Each button says whether
    it is on. */
export function ViewsCard({
  views,
  modes,
  helpers = [],
  below,
}: {
  views: View[];
  modes: View[];
  helpers?: View[];
  /** The microphone, on a card of its own under this one. */
  below?: ReactNode;
}) {
  const button = (view: View) => (
    <Tool
      // Without the count after the comma: as it changes, the button stays
      // the same one and keeps the focus.
      key={view.title.split(",")[0]}
      title={view.blocked ?? view.failed ?? view.title}
      label={view.title}
      tipSide="left"
      className={view.on ? on : look}
      aria-description={view.blocked ?? view.failed}
      aria-pressed={view.on}
      disabled={view.disabled}
      aria-disabled={view.blocked ? true : undefined}
      onPointerEnter={view.preload}
      onFocus={view.preload}
      onClick={view.blocked ? undefined : view.toggle}
    >
      {view.icon}
      {!!view.count && (
        <span className="views-count" aria-hidden>
          {view.count}
        </span>
      )}
    </Tool>
  );
  return (
    <aside className="panel-strip views-card" aria-label="Views">
      <div className="panel-strip-group">
        {views.map(button)}
        <hr />
        {modes.map(button)}
        {helpers.length > 0 && <hr />}
        {helpers.map(button)}
      </div>
      {below}
    </aside>
  );
}
