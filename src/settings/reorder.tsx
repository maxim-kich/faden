// Changing the order of a list in Settings, by a handle on each item: with a
// mouse, a pen or a finger, or with its arrow keys. Used for the AI
// providers and for dictation's languages.
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { GripVertical } from "lucide-react";

/** `ids`: the list as it is kept. `move` keeps an item's new place. */
export function useReorder(
  ids: string[],
  nameOf: (id: string) => string,
  move: (id: string, to: number) => void,
) {
  // The order while an item is dragged, what a screen reader hears after a
  // move, and the handle that keeps the focus.
  const [dragging, setDragging] = useState<{
    id: string;
    order: string[];
  } | null>(null);
  const [said, setSaid] = useState("");
  const focusHandle = useRef<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const which = focusHandle.current;
    if (!which) return;
    focusHandle.current = null;
    list.current
      ?.querySelector<HTMLElement>(`[data-handle="${which}"]`)
      ?.focus();
  });
  const moveTo = (which: string, to: number, keepFocus: boolean) => {
    // Another tab may have taken it off the list meanwhile.
    if (!ids.includes(which) || to < 0 || to >= ids.length) return;
    move(which, to);
    setSaid(`${nameOf(which)} moved to position ${to + 1} of ${ids.length}.`);
    if (keepFocus) focusHandle.current = which;
  };
  // Dragging by the handle: the item goes where the pointer is, between the
  // others' middles; let go to keep it.
  const startDrag = (which: string, event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    setDragging({ id: which, order: ids });
  };
  const orderAt = (event: ReactPointerEvent) => {
    if (!dragging || !list.current) return null;
    const handles = [
      ...list.current.querySelectorAll<HTMLElement>("[data-handle]"),
    ];
    const at = handles.filter((handle) => {
      if (handle.dataset.handle === dragging.id) return false;
      const r = handle.closest("li")!.getBoundingClientRect();
      return event.clientY > r.top + r.height / 2;
    }).length;
    const rest = dragging.order.filter((id) => id !== dragging.id);
    rest.splice(at, 0, dragging.id);
    return rest;
  };
  const dragTo = (event: ReactPointerEvent) => {
    const to = orderAt(event);
    if (dragging && to && to.join() !== dragging.order.join())
      setDragging({ ...dragging, order: to });
  };
  // Where the pointer is as it lets go: the last move may not be drawn yet.
  const endDrag = (event: ReactPointerEvent) => {
    if (!dragging) return;
    const to = (orderAt(event) ?? dragging.order).indexOf(dragging.id);
    setDragging(null);
    if (to !== ids.indexOf(dragging.id)) moveTo(dragging.id, to, false);
  };
  const order = (dragging?.order ?? ids).filter((id) => ids.includes(id));
  return {
    list,
    /** The ids as they stand on the screen. */
    order,
    dragged: dragging?.id ?? null,
    said,
    /** For the list itself. */
    follow: {
      onPointerMove: dragTo,
      onPointerUp: endDrag,
      onPointerCancel: () => setDragging(null),
    },
    /** For an item's MoveHandle. */
    handle: (id: string) => {
      const index = order.indexOf(id);
      return {
        id,
        label: `Move ${nameOf(id)}, number ${index + 1} of ${order.length}`,
        onDragStart: (event: ReactPointerEvent) => startDrag(id, event),
        onStep: (by: number) => moveTo(id, index + by, true),
      };
    },
  };
}

export type MoveHandleProps = {
  id: string;
  label: string;
  onDragStart(event: ReactPointerEvent): void;
  onStep(by: number): void;
};

/** What an item is moved by. It works by touch without scrolling the page. */
export function MoveHandle({
  id,
  label,
  onDragStart,
  onStep,
}: MoveHandleProps) {
  return (
    <button
      type="button"
      data-handle={id}
      aria-label={label}
      aria-description="Drag, or use the up and down arrow keys."
      title="Drag to change the order"
      onPointerDown={onDragStart}
      onKeyDown={(event) => {
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          onStep(event.key === "ArrowUp" ? -1 : 1);
        }
      }}
      className="cursor-pointer touch-none rounded-md p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
    >
      <GripVertical className="size-4" aria-hidden />
    </button>
  );
}
