import { useRef, useState } from "react";
import { List, ListOrdered } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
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

/** The kind last chosen on a phone, kept for this session so its button
    shows it again after the bar hides for focus mode or a preview. */
let lastChosen: ListKind = "bulletList";

/** The list buttons: one button per kind, or on a phone, where two 44px
    buttons don't fit, one button that opens the kinds, each a toggle. */
export function ListButton({
  phone,
  disabled,
  current,
  apply,
  isAlready,
}: {
  phone: boolean;
  disabled: boolean;
  /** The kind of list the caret is in, if any. */
  current: ListKind | null;
  /** Toggles that kind of list where the caret is. */
  apply: (kind: ListKind) => void;
  /** Whether the text at the caret is already that kind of list, where
      `current` can't say (the Markdown source). */
  isAlready: (kind: ListKind) => boolean;
}) {
  const [chosen, setChosen] = useState(lastChosen);
  const [open, setOpen] = useState(false);
  const shown = current ?? chosen;
  const { icon: Icon } = LIST_KINDS.find((k) => k.kind === shown)!;
  const arrow = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLDivElement>(null);
  /** Whether closing the phone's row gives the focus back to its button. */
  const giveBack = useRef(false);
  if (phone)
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
}
