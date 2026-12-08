import { useRef, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

/** The text styles in one row. Unlike a select, it doesn't take the focus on
 *  a tap, so the on-screen keyboard stays up and the selection stays put.
 *  Opened from its own button's focus (Tab, then Enter), it does. */
export function PhoneTextStyle({
  level,
  disabled,
  onPick,
}: {
  level: number;
  disabled: boolean;
  onPick: (level: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLDivElement>(null);
  /** Whether closing gives the focus back to the button. */
  const giveBack = useRef(false);
  const name = (n: number) => (n ? `Heading ${n}` : "Normal text");
  const short = (n: number) => (n ? `H${n}` : "Aa");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          disabled={disabled}
          aria-label={`Text style: ${name(level)}`}
          className="h-8 w-[50px] justify-between gap-1 px-2 text-xs font-normal"
        >
          {short(level)}
          <ChevronDownIcon className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        ref={row}
        side="top"
        sideOffset={10}
        collisionPadding={8}
        aria-label="Text style"
        className="flex w-auto gap-0.5 p-1"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          giveBack.current = document.activeElement === trigger.current;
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
        {[0, 1, 2, 3, 4, 5, 6].map((n) => (
          <Button
            key={n}
            type="button"
            variant="ghost"
            className={`h-10 px-2.5 ${n === level ? "bg-accent" : ""}`}
            aria-label={name(n)}
            aria-pressed={n === level}
            onClick={() => {
              // The focus goes back to the writing instead.
              giveBack.current = false;
              setOpen(false);
              onPick(n);
            }}
          >
            {short(n)}
          </Button>
        ))}
      </PopoverContent>
    </Popover>
  );
}
