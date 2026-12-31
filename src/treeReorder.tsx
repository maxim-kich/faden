import {
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import type { Workspace } from "./types";
import {
  folderKey,
  landingBelow,
  parentOf,
  placeBeside,
  stepInOrder,
  treeChildren,
  type TreeChild,
  type TreeOrder,
} from "./treeOrder";

type Dragged = { id: string } | { folder: string };
type Place = "before" | "after" | "inside";
/** The row under the pointer, and the depth its line is drawn at. */
type Hover = { path: string; place: Place; depth: number } | null;

/** What identifies a row in the DOM: a folder's path or a file's id. */
const rowPath = (child: TreeChild) =>
  child.kind === "folder" ? child.path : child.doc.id;
const label = (child: TreeChild) =>
  child.kind === "folder" ? child.name : child.doc.title;

/**
 * Dragging in the file tree: onto a folder moves into it, onto the upper or
 * lower edge of a row puts the item between its siblings, with a line where
 * it will land. Below the last row of an open folder, something from beside
 * that folder lands after it. Alt+↑/↓ on a row and the row menu's Move up /
 * Move down do the same from the keyboard.
 */
export function useTreeReorder({
  workspace,
  moveDoc,
  moveFolder,
  setOrder,
  expand,
}: {
  workspace: Workspace | null;
  /** Moves a file to another folder; false if it can't go there. */
  moveDoc: (id: string, folder: string) => boolean;
  /** Renames or moves a folder; false if it can't. */
  moveFolder: (before: string, after: string) => boolean;
  /** Updates the order from the newest workspace. */
  setOrder: (update: (w: Workspace) => TreeOrder) => void;
  expand: (folder: string) => void;
}) {
  const dragged = useRef<Dragged | null>(null);
  const [hover, setHover] = useState<Hover>(null);
  const [rootTarget, setRootTarget] = useState(false);
  const [status, setStatus] = useState("");

  function startDrag(event: DragEvent<HTMLElement>, item: Dragged) {
    dragged.current = item;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(
      "text/plain",
      "id" in item ? item.id : item.folder,
    );
  }
  function endDrag() {
    dragged.current = null;
    setHover(null);
    setRootTarget(false);
  }
  /** The folder the dragged item is in now. */
  const homeOf = (item: Dragged) =>
    "id" in item
      ? workspace?.docs.find((d) => d.id === item.id)?.folder
      : parentOf(item.folder);
  /** Can the dragged item move into `folder`? */
  function canEnter(folder: string) {
    const item = dragged.current;
    if (!item || !workspace) return false;
    if ("id" in item)
      return workspace.docs.find((d) => d.id === item.id)?.folder !== folder;
    return (
      parentOf(item.folder) !== folder &&
      folder !== item.folder &&
      !folder.startsWith(`${item.folder}/`)
    );
  }
  /** Can the dragged item go before or after `child`, in `parent`? */
  function canPlace(child: TreeChild, parent: string, place: Place) {
    const item = dragged.current;
    if (!item || !workspace) return false;
    const key = "id" in item ? item.id : folderKey(item.folder);
    // A folder can't go inside itself.
    if (
      "folder" in item &&
      (parent === item.folder || parent.startsWith(`${item.folder}/`))
    )
      return false;
    if (homeOf(item) !== parent) return true;
    // Beside itself, or a spot that leaves it where it is.
    const keys = treeChildren(workspace, parent).map((c) => c.key);
    const at = keys.indexOf(key);
    const target = keys.indexOf(child.key);
    return !(
      target === at ||
      (place === "before" && target === at + 1) ||
      (place === "after" && target === at - 1)
    );
  }
  function placeFor(
    event: DragEvent<HTMLElement>,
    child: TreeChild,
    open: boolean,
  ): Place {
    const box = event.currentTarget.getBoundingClientRect();
    const y = (event.clientY - box.top) / (box.height || 1);
    if (child.kind === "doc") return y < 0.5 ? "before" : "after";
    // A folder's middle moves into it; so does its lower edge while its
    // files are shown below.
    if (y < 0.3) return "before";
    const filled =
      open && workspace && treeChildren(workspace, child.path).length > 0;
    if (y > 0.7 && !filled) return "after";
    return "inside";
  }
  /** Where the dragged item lands from this row. */
  function landing(
    event: DragEvent<HTMLElement>,
    child: TreeChild,
    parent: string,
    open: boolean,
  ) {
    const place = placeFor(event, child, open);
    const home = dragged.current && homeOf(dragged.current);
    return place === "after" && workspace && typeof home === "string"
      ? { place, ...landingBelow(workspace, child, parent, home) }
      : { place, child, parent };
  }
  function valid(child: TreeChild, parent: string, place: Place) {
    return place === "inside"
      ? child.kind === "folder" && canEnter(child.path)
      : canPlace(child, parent, place);
  }
  function drop(child: TreeChild, parent: string, place: Place) {
    const item = dragged.current;
    if (!item || !workspace) return;
    endDrag();
    const into = place === "inside" && child.kind === "folder";
    const folder = into ? child.path : parent;
    let key: string;
    if ("id" in item) {
      const doc = workspace.docs.find((d) => d.id === item.id);
      if (!doc || (doc.folder !== folder && !moveDoc(doc.id, folder))) return;
      key = doc.id;
    } else {
      const name = item.folder.split("/").at(-1)!;
      const dest = folder ? `${folder}/${name}` : name;
      if (parentOf(item.folder) !== folder && !moveFolder(item.folder, dest))
        return;
      key = folderKey(dest);
    }
    if (into) expand(child.path);
    else
      setOrder((w) =>
        placeBeside(w, parent, key, child.key, place as "before" | "after"),
      );
  }

  /** Props for one row of the tree. */
  function row(child: TreeChild, parent: string, depth: number, open = false) {
    const path = rowPath(child);
    const shown = hover?.path === path ? hover.place : null;
    return {
      "data-tree-path": path,
      className: [
        "tree-row",
        shown === "inside" && "drop-target",
        shown === "before" && "drop-before",
        shown === "after" && "drop-after",
      ]
        .filter(Boolean)
        .join(" "),
      style: {
        // Each level steps in 15px; the name's own padding (style.css)
        // lines the top level up with the search icon.
        paddingLeft: depth * 15,
        "--drop-indent": `${11 + depth * 15}px`,
        // The tree sets its steps from this (style.css).
        "--depth": depth,
        "--drop-depth": shown ? hover!.depth : depth,
      } as CSSProperties,
      draggable: true,
      onDragStart: (event: DragEvent<HTMLElement>) =>
        startDrag(
          event,
          child.kind === "folder" ? { folder: child.path } : { id: path },
        ),
      onDragEnd: endDrag,
      onDragOver(event: DragEvent<HTMLElement>) {
        if (!dragged.current) return;
        event.stopPropagation();
        setRootTarget(false);
        const at = landing(event, child, parent, open);
        const { place } = at;
        if (!valid(at.child, at.parent, place)) {
          setHover(null);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const line = at.parent ? at.parent.split("/").length : 0;
        if (
          hover?.path !== path ||
          hover.place !== place ||
          hover.depth !== line
        )
          setHover({ path, place, depth: line });
      },
      onDrop(event: DragEvent<HTMLElement>) {
        if (!dragged.current) return;
        const at = landing(event, child, parent, open);
        if (!valid(at.child, at.parent, at.place)) return;
        event.preventDefault();
        event.stopPropagation();
        drop(at.child, at.parent, at.place);
      },
    };
  }
  /** Props for the tree itself: dropping on empty space moves to the top. */
  const root = {
    onDragOver(event: DragEvent<HTMLElement>) {
      if (!dragged.current) return;
      setHover(null);
      if (!canEnter("")) {
        setRootTarget(false);
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setRootTarget(true);
    },
    onDrop(event: DragEvent<HTMLElement>) {
      const item = dragged.current;
      if (!item || !canEnter("")) return;
      event.preventDefault();
      endDrag();
      if ("id" in item) moveDoc(item.id, "");
      else moveFolder(item.folder, item.folder.split("/").at(-1)!);
    },
  };

  function canStep(child: TreeChild, parent: string, step: -1 | 1) {
    if (!workspace) return false;
    const keys = treeChildren(workspace, parent).map((c) => c.key);
    const to = keys.indexOf(child.key) + step;
    return to >= 0 && to < keys.length;
  }
  function move(child: TreeChild, parent: string, step: -1 | 1) {
    if (!workspace || !canStep(child, parent, step)) return;
    const keys = treeChildren(workspace, parent).map((c) => c.key);
    const position = keys.indexOf(child.key) + step + 1;
    setOrder((w) => stepInOrder(w, parent, child.key, step));
    setStatus(`${label(child)} moved to ${position} of ${keys.length}`);
  }
  /** Alt+↑/↓ on a row's name moves it, and keeps it focused. */
  function keyDown(child: TreeChild, parent: string) {
    return (event: KeyboardEvent<HTMLElement>) => {
      if (
        !event.altKey ||
        event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        !["ArrowUp", "ArrowDown"].includes(event.key)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      move(child, parent, event.key === "ArrowUp" ? -1 : 1);
      const path = rowPath(child);
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(
            `[data-tree-path="${CSS.escape(path)}"] .tree-name`,
          )
          ?.focus(),
      );
    };
  }

  return {
    row,
    hover,
    root,
    rootTarget,
    keyDown,
    canStep,
    move,
    /** Read out after a keyboard move, for screen readers. */
    status,
  };
}
export type TreeReorder = ReturnType<typeof useTreeReorder>;

/**
 * Move up / Move down for a row's menu. Ends with a separator, to sit above
 * the menu's Delete.
 */
export function ReorderItems({
  reorder,
  child,
  parent,
  close,
}: {
  reorder: TreeReorder;
  child: TreeChild;
  parent: string;
  close: () => void;
}) {
  return (
    <>
      <DropdownMenuItem
        disabled={!reorder.canStep(child, parent, -1)}
        onSelect={() => {
          reorder.move(child, parent, -1);
          close();
        }}
      >
        Move up
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={!reorder.canStep(child, parent, 1)}
        onSelect={() => {
          reorder.move(child, parent, 1);
          close();
        }}
      >
        Move down
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}
