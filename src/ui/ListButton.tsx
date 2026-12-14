import { useRef, useState } from "react";
import { CheckIcon, ChevronDownIcon, List, ListOrdered } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { Tool } from "./Tool";
import { formatBinding } from "../keybindings";
import { mac } from "../platform";

import type { ListKind } from "../core/lists";

export const LIST_KINDS: {
  kind: ListKind;
  name: string;
  icon: typeof List;
  /** Its fixed shortcut (keybindings.ts). */
  keys: string;
}[] = [
  { kind: "bulletList", name: "Bullet list", icon: List, keys: "mod+shift+8" },
  {
    kind: "orderedList",
    name: "Numbered list",
    icon: ListOrdered,
    keys: "mod+shift+7",
  },
];

/** The kind last chosen from the menu, kept for this session so the bar
    shows it again after it hides for focus mode or a preview. */
let lastChosen: ListKind = "bulletList";

/** One list button with a menu of list kinds beside it. The button applies
    or removes the kind it shows: the list the caret is in, or else the
    kind last chosen from the menu. */
export function ListButton({
  separate,
  folded,
  phone,
  disabled,
  current,
  apply,
  isAlready,
  focusWriting,
}: {
  /** The new look: one button per kind, with no menu. */
  separate?: boolean;
  /** The new look on phones, where two 44px buttons don't fit: one button
      that opens the kinds, each a toggle. */
  folded?: boolean;
  phone: boolean;
  disabled: boolean;
  /** The kind of list the caret is in, if any. */
  current: ListKind | null;
  /** Toggles that kind of list where the caret is. */
  apply: (kind: ListKind) => void;
  /** Whether the text at the caret is already that kind of list, where
      `current` can't say (the Markdown source). */
  isAlready: (kind: ListKind) => boolean;
  /** Gives the writing the focus back without changing it. */
  focusWriting: () => void;
}) {
  const [chosen, setChosen] = useState(lastChosen);
  const [open, setOpen] = useState(false);
  const shown = current ?? chosen;
  const { name, icon: Icon } = LIST_KINDS.find((k) => k.kind === shown)!;
  const picked = useRef(false);
  const arrow = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLDivElement>(null);
  /** Whether closing the phone's row gives the focus back to the arrow. */
  const giveBack = useRef(false);
  const choose = (kind: ListKind) => {
    lastChosen = kind;
    setChosen(kind);
    // Choosing the kind already there keeps the list rather than removing it.
    if (kind !== current && !isAlready(kind)) apply(kind);
    else focusWriting();
  };
  const arrowButton = (
    <Button
      ref={arrow}
      type="button"
      variant="ghost"
      disabled={disabled}
      aria-label="List kinds"
      className="list-kinds h-8 min-w-0 px-0 text-muted-foreground"
    >
      <ChevronDownIcon className="size-3 opacity-70" />
    </Button>
  );
  if (folded)
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Tool
            ref={arrow}
            title="Lists"
            quiet={open}
            disabled={disabled}
            data-on={current ? "" : undefined}
          >
            <Icon size={16} />
          </Tool>
        </PopoverTrigger>
        <PopoverContent
          ref={row}
          side="top"
          sideOffset={10}
          collisionPadding={8}
          aria-label="Lists"
          className="flex w-auto gap-0.5 p-1"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            giveBack.current = document.activeElement === arrow.current;
            if (giveBack.current)
              row.current?.querySelector<HTMLElement>("button")?.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (!giveBack.current) event.preventDefault();
          }}
          onMouseDown={(event) => event.preventDefault()}
        >
          {LIST_KINDS.map(({ kind, name, icon: KindIcon }) => (
            <Button
              key={kind}
              type="button"
              variant="ghost"
              className="h-11 px-3"
              aria-label={name}
              aria-pressed={current === kind || isAlready(kind)}
              onClick={() => {
                giveBack.current = false;
                setOpen(false);
                lastChosen = kind;
                setChosen(kind);
                apply(kind);
              }}
            >
              <KindIcon size={16} />
            </Button>
          ))}
        </PopoverContent>
      </Popover>
    );
  if (separate)
    return (
      <div className="list-kind-buttons flex" role="group" aria-label="Lists">
        {LIST_KINDS.map(({ kind, name, icon: KindIcon, keys }) => (
          <Tool
            key={kind}
            title={`${name} (${formatBinding(keys, mac)})`}
            label={name}
            disabled={disabled}
            active={current === kind}
            onClick={() => apply(kind)}
          >
            <KindIcon size={16} />
          </Tool>
        ))}
      </div>
    );
  return (
    // The button and its arrow share one outline (see style.css), so they
    // read as one control while staying two buttons.
    <div
      className="list-button flex items-center rounded-md"
      role="group"
      aria-label="Lists"
    >
      <Tool
        title={name}
        disabled={disabled}
        active={current === shown}
        onClick={() => apply(shown)}
      >
        <Icon size={16} />
      </Tool>
      {phone ? (
        // Like the phone's text styles: a tap leaves the focus in the
        // writing, so the keyboard stays up and the selection stays put.
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>{arrowButton}</PopoverTrigger>
          <PopoverContent
            ref={row}
            side="top"
            sideOffset={10}
            collisionPadding={8}
            aria-label="List kinds"
            className="flex w-auto gap-0.5 p-1"
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              giveBack.current = document.activeElement === arrow.current;
              if (giveBack.current)
                row.current
                  ?.querySelector<HTMLElement>('[aria-pressed="true"]')
                  ?.focus();
            }}
            onCloseAutoFocus={(event) => {
              if (!giveBack.current) event.preventDefault();
            }}
            onMouseDown={(event) => event.preventDefault()}
          >
            {LIST_KINDS.map(({ kind, name, icon: KindIcon }) => (
              <Button
                key={kind}
                type="button"
                variant="ghost"
                className={cn("h-10 px-2.5", kind === shown && "bg-accent")}
                aria-label={name}
                aria-pressed={kind === shown}
                onClick={() => {
                  giveBack.current = false;
                  setOpen(false);
                  choose(kind);
                }}
              >
                <KindIcon size={16} />
              </Button>
            ))}
          </PopoverContent>
        </Popover>
      ) : (
        <DropdownMenu
          open={open}
          onOpenChange={(next) => {
            if (next) picked.current = false;
            setOpen(next);
          }}
        >
          <DropdownMenuTrigger asChild>{arrowButton}</DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align="start"
            aria-label="List kinds"
            onCloseAutoFocus={(event) => {
              // The writing takes the focus back instead.
              if (picked.current) event.preventDefault();
            }}
          >
            {LIST_KINDS.map(({ kind, name, icon: KindIcon }) => (
              <DropdownMenuItem
                key={kind}
                // A choice of one, marked like the text styles' list.
                role="menuitemradio"
                aria-checked={kind === shown}
                onSelect={() => {
                  picked.current = true;
                  // Apply after the menu releases its focus trap so typing
                  // resumes in the writing rather than in a dismissed menu.
                  requestAnimationFrame(() => choose(kind));
                }}
              >
                <KindIcon />
                {name}
                <CheckIcon
                  className={cn("ml-auto", kind !== shown && "invisible")}
                />
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
