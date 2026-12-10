import type { Dispatch, ReactNode, SetStateAction } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileText,
  MoreHorizontal,
} from "lucide-react";
import { ReorderItems, type TreeReorder } from "../treeReorder";
import { treeChildren } from "../treeOrder";
import { folderName } from "../core/names";
import type { Workspace, WritingDoc } from "../types";
import type { ExportScope } from "../export/manuscript";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { Tool, TreeName, WriterMenu } from "./Tool";
import { ProofreadMark } from "./ProofreadButtons";
import { FolderIcon, useFolderWords } from "./folderWords";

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
  /** With Scrolls on: a folder's name opens its Scroll, and only the
   *  chevron (or ← and → on the name) opens and closes it here. */
  openScroll?: (folder: string) => void;
}) {
  const words = useFolderWords();
  // A plain function, not a component, so folders nest exactly as before.
  const tree = (parent = "", depth = 0): ReactNode => (
    <>
      {treeChildren(workspace, parent, folders).map((child) => {
        if (child.kind === "folder") {
          const folder = child.path;
          const expanded = !collapsed.includes(folder);
          const folderRow = reorder.row(child, parent, depth, expanded);
          const setExpanded = (open: boolean) =>
            setCollapsed((old) =>
              open ? old.filter((item) => item !== folder) : [...old, folder],
            );
          const chevron = expanded ? (
            <ChevronDown size={14} />
          ) : (
            <ChevronRight size={14} />
          );
          return (
            <Collapsible
              key={folder}
              className="tree-folder"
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
                {openScroll ? (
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
                    <FolderIcon size={15} />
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
                      <FolderIcon size={15} />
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
            className={cn(
              row.className,
              file.id === doc.id && !scroll && "selected",
            )}
            key={file.id}
          >
            <TreeName
              variant="ghost"
              className="tree-name justify-start"
              onClick={() => selectDoc(file.id)}
              aria-current={file.id === doc.id && !scroll ? "page" : undefined}
              onKeyDown={reorder.keyDown(child, parent)}
            >
              <FileText size={15} />
              <span>{file.title}</span>
            </TreeName>
            <ProofreadMark docId={file.id} />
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
  return tree();
}
