import { useRef, type KeyboardEvent, type ReactNode } from "react";
import {
  PanelLeft,
  Plus,
  Search,
  Settings as SettingsIcon,
  X,
} from "lucide-react";
import SearchResults from "../SearchResults";
import type { TreeReorder } from "../treeReorder";
import { WritingStats } from "../WritingGoals";
import type { WritingGoals as Goals } from "../goals";
import type { Workspace } from "../types";
import { UpdateButton, type UpdateProps } from "../offline/OfflineUi";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { FdnWordmark } from "@/components/FdnWordmark";
import { flagOn } from "../flags";
import { Tool } from "./Tool";
import { NewFolderIcon, useFolderWords } from "./folderWords";

/** The new look: the search is a line of its own that Esc leaves, and the new file and
    folder buttons sit beside a "Library" heading over the tree. */
const stone = flagOn("stone");

/** Whether an Esc belongs to the file search: in the new look, Esc in a
    search with text only clears it, so the phone's file sheet stays open.
    (Its own Esc is seen before the search's.) */
export const searchTakesEscape = (event: Event, filter: string) =>
  stone &&
  !!filter &&
  event.target instanceof Element &&
  event.target.matches(".file-search input");

/** The files sidebar: search, new file and folder, the tree, Settings,
    statistics and the update button. The caller renders one element of it,
    either in the page or in the phone's file sheet. */
export function Sidebar({
  mobile,
  setSidebar,
  filter,
  setFilter,
  openWriterDialog,
  reorder,
  workspace,
  selectDoc,
  openSettings,
  updateGoals,
  updateProps,
  children,
}: {
  mobile: boolean;
  setSidebar: (open: boolean) => void;
  /** The file search. */
  filter: string;
  setFilter: (filter: string) => void;
  openWriterDialog: (next: {
    type: "newFile" | "newFolder";
    value: string;
  }) => void;
  reorder: TreeReorder;
  workspace: Workspace;
  selectDoc: (id: string, term?: string) => void;
  openSettings: () => void;
  updateGoals: (update: (goals: Goals) => Goals) => void;
  updateProps: UpdateProps;
  /** The file tree, shown when there is no search. */
  children: ReactNode;
}) {
  const words = useFolderWords();
  const panel = useRef<HTMLElement>(null);
  // Where focus was before the search took it, for Esc to return it.
  const before = useRef<HTMLElement | null>(null);
  // The new look: Esc clears the search and leaves it, back to where focus
  // was, or to the open file's row, or the tree's first row.
  const leaveSearch = (event: KeyboardEvent) => {
    if (!stone || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    setFilter("");
    const back = before.current;
    requestAnimationFrame(() => {
      const row =
        panel.current?.querySelector<HTMLElement>(
          '.tree-name[aria-current="page"]',
        ) ?? panel.current?.querySelector<HTMLElement>(".tree-name");
      const to = back?.isConnected ? back : row;
      if (to) to.focus();
      else (document.activeElement as HTMLElement | null)?.blur();
    });
  };
  const search = (
    <Label className="file-search">
      <Search size={14} />
      <Input
        className="h-auto rounded-none border-0 bg-transparent p-0 text-xs shadow-none focus-visible:ring-0 md:text-xs dark:bg-transparent"
        placeholder="Search"
        aria-label="Search files"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        onFocus={(e) => {
          before.current = e.relatedTarget as HTMLElement | null;
        }}
        onKeyDown={leaveSearch}
      />
      {filter && (
        <Tool title="Clear search" onClick={() => setFilter("")}>
          <X size={13} />
        </Tool>
      )}
    </Label>
  );
  const actions = (
    <>
      <Tool
        title={`New ${words.folder}`}
        onClick={() => openWriterDialog({ type: "newFolder", value: "" })}
      >
        <NewFolderIcon size={16} />
      </Tool>
      <Tool
        title="New file"
        onClick={() => openWriterDialog({ type: "newFile", value: "" })}
      >
        <Plus size={18} />
      </Tool>
    </>
  );
  return (
    <aside
      ref={panel}
      className={cn("sidebar", mobile && "h-full w-full border-0")}
      aria-label="Files"
    >
      <header className="sidebar-heading">
        <FdnWordmark height={18} className="brand" />
        <Tool title="Hide files" onClick={() => setSidebar(false)}>
          <PanelLeft size={17} />
        </Tool>
      </header>
      {stone ? (
        <>
          {search}
          {!filter && (
            <div className="tree-heading">
              <span>Library</span>
              {actions}
            </div>
          )}
        </>
      ) : (
        <div className={cn("file-controls", filter && "searching")}>
          {search}
          {!filter && <div className="file-actions">{actions}</div>}
        </div>
      )}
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
            children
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
}
