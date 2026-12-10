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
}) {
  const words = useFolderWords();
  // A plain function, not a component, so folders nest exactly as before.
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
                    <FolderIcon size={15} />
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
