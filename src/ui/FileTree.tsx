import {
  memo,
  useRef,
  type CSSProperties,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { ChevronRight, File, FolderOpen, MoreHorizontal } from "lucide-react";
import { ReorderItems, type TreeReorder } from "../treeReorder";
import { treeChildren } from "../treeOrder";
import { folderName } from "../core/names";
import type { Workspace, WritingDoc } from "../types";
import type { ExportScope } from "../export/manuscript";
import {
  DropdownMenuItem,
  DropdownMenuSwitchItem,
} from "@/components/ui/dropdown-menu";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Tool, TreeName, WriterMenu } from "./Tool";
import { ProofreadMark } from "./ProofreadButtons";
import { FolderIcon, FolderWordsProvider } from "./folderWords";
import { scrollMarkAbove, scrollMarkOf } from "../core/scrollMarks";
import { folderWords } from "../core/folderWords";

/* Plain outline icons, an open folder while it is open, one chevron that
   turns, and a guide line down each open folder (style.css). */

/** Why a folder's Scroll switch can't be turned off in its own menu. */
const scrollNote = (above: string) => `Turned on in “${folderName(above)}”`;
/** An id for that note, from the folder's path. */
const noteId = (folder: string) => `scroll-note-${encodeURIComponent(folder)}`;

/** The dialogs a tree row's menu opens. */
type TreeDialog = {
  type:
    | "newFile"
    | "newFolder"
    | "renameFile"
    | "moveFile"
    | "renameFolder"
    | "moveFolder"
    | "deleteFile"
    | "deleteFolder";
  value: string;
  id?: string;
  folder?: string;
};

/** A folder's chevron when its name opens a Scroll: a click on it opens
 *  or closes the folder in the panel and nothing else. Not a button of its
 *  own, so Tab doesn't stop twice on each folder; ← and → do the same. */
function ChevronSlot({
  icon,
  onToggle,
}: {
  icon: ReactNode;
  onToggle: () => void;
}) {
  return (
    <i
      className="tree-chevron"
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {icon}
    </i>
  );
}

/** The file tree: folders and files in the writer's order, each row with
    its menu. Dragging and keyboard moves come from `reorder`, which the
    caller owns. Rows keep `data-tree-path` and `aria-current`: focus
    returns to a row by them after a dialog closes. */
export function FileTree({
  workspace,
  folders,
  collapsed,
  setCollapsed,
  reorder,
  doc,
  selectDoc,
  menu,
  setMenu,
  openWriterDialog,
  setExportScope,
  scroll,
  openScroll,
  scrollMarks,
  setScrollMark,
}: {
  workspace: Workspace;
  folders: string[];
  /** Folders the writer has closed. */
  collapsed: string[];
  setCollapsed: Dispatch<SetStateAction<string[]>>;
  reorder: TreeReorder;
  /** The open file. */
  doc: WritingDoc;
  selectDoc: (id: string) => void;
  /** Which row's menu is open: a file id or `folder:<path>`. */
  menu: string | null;
  setMenu: (menu: string | null) => void;
  openWriterDialog: (next: TreeDialog) => void;
  setExportScope: (scope: ExportScope) => void;
  /** The folder open as a Scroll, if one is. */
  scroll?: string | null;
  /** Opens a folder as a Scroll. In a Scroll folder its name does that,
   *  and only the chevron (or ← and → on the name) opens and closes it
   *  here. */
  openScroll: (folder: string) => void;
  /** The folders switched on as Scrolls. */
  scrollMarks: readonly string[];
  /** Switches a folder on or off as a Scroll, from its menu. */
  setScrollMark: (folder: string, on: boolean) => void;
}) {
  const live = useRef<Live>(null!);
  live.current = { reorder, selectDoc, setMenu, openWriterDialog };
  // A plain function, not a component, so folders nest exactly as before.
  const tree = (parent = "", depth = 0): ReactNode => (
    <>
      {treeChildren(workspace, parent, folders).map((child) => {
        if (child.kind === "folder") {
          const folder = child.path;
          // The folder whose switch makes this one a Scroll, if any.
          const scrollFrom = scrollMarkOf(folder, scrollMarks);
          // One above whose switch decides; the folder's own switch is
          // kept for when that one is turned off.
          const scrollAbove = scrollMarkAbove(folder, scrollMarks);
          const words = folderWords(!!scrollFrom);
          const expanded = !collapsed.includes(folder);
          const icon =
            expanded && !scrollFrom ? (
              <FolderOpen size={15} />
            ) : (
              <FolderWordsProvider value={words}>
                <FolderIcon size={15} />
              </FolderWordsProvider>
            );
          const folderRow = reorder.row(child, parent, depth, expanded);
          const setExpanded = (open: boolean) =>
            setCollapsed((old) =>
              open ? old.filter((item) => item !== folder) : [...old, folder],
            );
          const chevron = <ChevronRight className="tree-turn size-3" />;
          return (
            <Collapsible
              key={folder}
              className="tree-folder"
              style={{ "--depth": depth } as CSSProperties}
              open={expanded}
              onOpenChange={setExpanded}
            >
              <div
                {...folderRow}
                className={cn(
                  folderRow.className,
                  scroll === folder && "selected",
                )}
              >
                {scrollFrom ? (
                  <TreeName
                    variant="ghost"
                    className="tree-name folder-name justify-start"
                    aria-expanded={expanded}
                    aria-current={scroll === folder ? "page" : undefined}
                    onClick={() => openScroll(folder)}
                    onKeyDown={(event) => {
                      const key = event.key;
                      if (
                        (key === "ArrowRight" || key === "ArrowLeft") &&
                        !event.altKey &&
                        !event.ctrlKey &&
                        !event.metaKey &&
                        !event.shiftKey
                      ) {
                        event.preventDefault();
                        setExpanded(key === "ArrowRight");
                        return;
                      }
                      reorder.keyDown(child, parent)(event);
                    }}
                  >
                    {/* The chevron alone opens and closes the folder here. */}
                    <ChevronSlot
                      onToggle={() => setExpanded(!expanded)}
                      icon={chevron}
                    />
                    {icon}
                    <span>{folder.split("/").at(-1)}</span>
                  </TreeName>
                ) : (
                  <CollapsibleTrigger asChild>
                    <TreeName
                      variant="ghost"
                      className="tree-name folder-name justify-start"
                      aria-expanded={expanded}
                      onKeyDown={reorder.keyDown(child, parent)}
                    >
                      {chevron}
                      {icon}
                      <span>{folder.split("/").at(-1)}</span>
                    </TreeName>
                  </CollapsibleTrigger>
                )}
                <WriterMenu
                  open={menu === `folder:${folder}`}
                  onOpenChange={(open) =>
                    setMenu(open ? `folder:${folder}` : null)
                  }
                  side="right"
                  align="start"
                  trigger={
                    <Tool
                      title="More"
                      label={`${words.Folder} actions: ${folder}`}
                    >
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
                    New {words.folder}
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
                    Export
                  </DropdownMenuItem>
                  <ReorderItems
                    reorder={reorder}
                    child={child}
                    parent={parent}
                    close={() => setMenu(null)}
                  />
                  {scrollAbove ? (
                    // Switched on by a folder above, and turned off there:
                    // the switch says where when hovered (the wrapper takes
                    // the hover a disabled item doesn't), and always to
                    // assistive technology.
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <div>
                          <DropdownMenuSwitchItem
                            checked
                            disabled
                            aria-describedby={noteId(folder)}
                          >
                            Scroll
                          </DropdownMenuSwitchItem>
                          <span id={noteId(folder)} hidden>
                            {scrollNote(scrollAbove)}
                          </span>
                        </div>
                      </TooltipTrigger>
                      <TooltipContent side="right">
                        {scrollNote(scrollAbove)}
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    <DropdownMenuSwitchItem
                      checked={!!scrollFrom}
                      onCheckedChange={(on) => setScrollMark(folder, on)}
                    >
                      Scroll
                    </DropdownMenuSwitchItem>
                  )}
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
        const { doc: file, key } = child;
        return (
          <FileRow
            key={key}
            doc={file}
            parent={parent}
            depth={depth}
            current={file.id === doc.id && !scroll}
            hover={reorder.hover?.path === key ? reorder.hover : null}
            openIn={menu === key ? workspace : null}
            live={live}
          />
        );
      })}
    </>
  );
  return tree();
}

/** What the rows call: always the newest, though most rows were drawn before. */
type Live = Pick<
  Parameters<typeof FileTree>[0],
  "reorder" | "selectDoc" | "setMenu" | "openWriterDialog"
>;

/** A file's row. An edit draws the app several times, and a library can have
 *  a thousand rows: one is drawn again only if its own props changed (`memo`).
 *  So whatever it shows comes from them, and whatever it calls from `live`. */
const FileRow = memo(function FileRow({
  doc: file,
  parent,
  depth,
  current,
  openIn,
  live,
}: {
  doc: WritingDoc;
  parent: string;
  depth: number;
  /** It is the open file. */
  current: boolean;
  /** Where something dragged would land beside it: `reorder.row` shows it. */
  hover: TreeReorder["hover"];
  /** The writing while the row's menu is open: that says where it can move. */
  openIn: Workspace | null;
  live: RefObject<Live>;
}) {
  const child = { kind: "doc" as const, key: file.id, doc: file };
  const row = () => live.current.reorder.row(child, parent, depth);
  return (
    <div
      {...row()}
      onDragStart={(event) => row().onDragStart(event)}
      onDragEnd={() => row().onDragEnd()}
      onDragOver={(event) => row().onDragOver(event)}
      onDrop={(event) => row().onDrop(event)}
      className={cn(row().className, current && "selected")}
    >
      <TreeName
        variant="ghost"
        className="tree-name justify-start"
        onClick={() => live.current.selectDoc(file.id)}
        aria-current={current ? "page" : undefined}
        onKeyDown={(event) =>
          live.current.reorder.keyDown(child, parent)(event)
        }
      >
        <File size={15} />
        <span>{file.title}</span>
      </TreeName>
      <ProofreadMark docId={file.id} />
      <WriterMenu
        open={!!openIn}
        onOpenChange={(open) => live.current.setMenu(open ? file.id : null)}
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
            live.current.openWriterDialog({
              type: "renameFile",
              value: file.title,
              id: file.id,
            });
            live.current.setMenu(null);
          }}
        >
          Rename
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            live.current.openWriterDialog({
              type: "moveFile",
              value: "",
              id: file.id,
            });
            live.current.setMenu(null);
          }}
        >
          Move
        </DropdownMenuItem>
        <ReorderItems
          reorder={live.current.reorder}
          child={child}
          parent={parent}
          close={() => live.current.setMenu(null)}
        />
        <DropdownMenuItem
          variant="destructive"
          onSelect={() => {
            live.current.openWriterDialog({
              type: "deleteFile",
              value: "",
              id: file.id,
            });
            live.current.setMenu(null);
          }}
        >
          Delete
        </DropdownMenuItem>
      </WriterMenu>
    </div>
  );
});
