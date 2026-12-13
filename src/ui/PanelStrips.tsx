import {
  Clock,
  File,
  Hash,
  PanelLeft,
  Plus,
  Search,
  Settings as SettingsIcon,
  TextSearch,
  Type,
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
import { useFolderWords } from "./folderWords";

/** How long the pointer rests on a button before what it opens shows, and
    how long it may be away before that closes again, in milliseconds. */
const HOVER_OPEN = 175;
const HOVER_CLOSE = 250;
/** From a strip button to what it opens: past the tray, onto the desk. */
const STRIP_GAP = 14;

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
      onPointerEnter: enter,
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

/** 28px square, with the file list rows' hover. */
const look = "size-7 hover:bg-sidebar-row-hover hover:text-foreground";
/** On, like the open file's row and the open statistics button: raised,
    and it stays so under the pointer. */
const on = cn(look, "hover:bg-sidebar-row-selected", "panel-strip-on");

/** The new look: the file list, closed, as a narrow strip of buttons on the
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
  openSettings,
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
  openSettings: () => void;
}) {
  const words = useFolderWords();
  const files = useHoverOpen(browse);
  const adding = useHoverOpen();
  return (
    <nav className="panel-strip files-strip" aria-label="Files">
      {/* The tray, a layer of its own so it can slide as the list closes. */}
      <div className="files-strip-tray" aria-hidden />
      <div className="panel-strip-group">
        <Tool className={look} title="Show files" onClick={showFiles}>
          <PanelLeft size={16} />
        </Tool>
        <Tool className={look} title="Search files" onClick={searchFiles}>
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
              quiet={adding.open}
              {...adding.trigger}
            >
              <Plus size={16} />
            </Tool>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="right"
            sideOffset={STRIP_GAP}
            align="start"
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
              quiet={files.open}
              {...files.trigger}
            >
              <File size={16} />
            </Tool>
          </PopoverTrigger>
          <PopoverContent
            side="right"
            sideOffset={STRIP_GAP}
            align="start"
            className="strip-tree w-64 max-h-[min(480px,var(--radix-popover-content-available-height))] overflow-y-auto p-1.5"
            aria-label="Files"
            {...files.content}
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              if (files.hovered.current) return;
              // From the keyboard or a click: on the open file's row.
              const content = e.currentTarget as HTMLElement;
              (
                content.querySelector<HTMLElement>('[aria-current="page"]') ??
                content.querySelector<HTMLElement>(".tree-name")
              )?.focus();
            }}
          >
            <nav aria-label="Documents" className="file-tree-root">
              {tree(() => files.onOpenChange(false))}
            </nav>
          </PopoverContent>
        </Popover>
      </div>
      <div className="panel-strip-foot">
        <Tool className={look} title="Settings" onClick={openSettings}>
          <SettingsIcon size={16} />
        </Tool>
      </div>
    </nav>
  );
}

/** One of the views card's switches. */
type View = { on: boolean; disabled?: boolean; toggle: () => void };

/** The new look: a card at the desk's right edge, level with the sheet's
    top, that switches the writing's views. Version history and find open
    beside it, between the sheet and the card; Markdown and formatting
    change how the writing shows. Each button says whether its view is on. */
export function ViewsCard({
  history,
  find,
  markdown,
  formatting,
}: {
  history: View;
  find: View;
  markdown: View;
  formatting: View;
}) {
  const views: [string, View, ReactNode][] = [
    ["Version history", history, <Clock size={16} />],
    ["Find", find, <TextSearch size={16} />],
    ["Markdown", markdown, <Hash size={16} />],
    ["Formatting", formatting, <Type size={16} />],
  ];
  return (
    <aside className="panel-strip views-card" aria-label="Views">
      <div className="panel-strip-group">
        {views.map(([title, view, icon]) => (
          <Tool
            key={title}
            title={title}
            className={view.on ? on : look}
            aria-pressed={view.on}
            disabled={view.disabled}
            onClick={view.toggle}
          >
            {icon}
          </Tool>
        ))}
      </div>
    </aside>
  );
}
