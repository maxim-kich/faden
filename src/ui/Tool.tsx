import { forwardRef, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
export const Tool = forwardRef<
  HTMLButtonElement,
  {
    title: string;
    /** Accessible name when it needs more than the tooltip, e.g. which row. */
    label?: string;
    /** Set only for toggles; exposed to assistive technology as pressed. */
    active?: boolean;
    /** No tooltip while this is set, such as while what the button opens
        is showing. Given at all, the tooltip is held here, so one that was
        showing when it was set stays closed after. */
    quiet?: boolean;
    /** Where the tooltip shows: above, unless a neighbour lies there. */
    tipSide?: "top" | "right" | "left";
  } & React.ComponentProps<typeof Button>
>(function Tool(
  { title, label, active, quiet, tipSide, children, className, ...props },
  ref,
) {
  const [tip, setTip] = useState(false);
  const [wasQuiet, setWasQuiet] = useState(quiet);
  if (quiet !== wasQuiet) {
    setWasQuiet(quiet);
    if (quiet) setTip(false);
  }
  const held =
    quiet === undefined
      ? {}
      : {
          open: tip && !quiet,
          onOpenChange: (o: boolean) => setTip(o && !quiet),
        };
  return (
    <Tooltip {...held}>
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
      <TooltipContent side={tipSide}>{title}</TooltipContent>
    </Tooltip>
  );
});
/** A file tree row's name. A name cut short with an ellipsis shows in full
    in a tooltip on hover and keyboard focus; a name that fits shows none. */
export const TreeName = forwardRef<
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
export function WriterMenu({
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
