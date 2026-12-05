import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { shortcut } from "../platform";

/** The small toolbar under a link at the caret: its address, Open and Edit.
    Whether there is an editor to show it for is decided by the caller. */
export function LinkActions({
  open,
  anchor,
  link,
  dismiss,
  openLink,
  openLinkDialog,
}: {
  open: boolean;
  /** A virtual anchor at the caret. */
  anchor: NonNullable<ComponentProps<typeof PopoverAnchor>["virtualRef"]>;
  /** The address of the link at the caret. */
  link: string | null | undefined;
  /** Hides the actions while the caret stays in the same link. */
  dismiss: () => void;
  openLink: (href: string) => void;
  openLinkDialog: () => void;
}) {
  return (
    <Popover
      open={open}
      // Visibility follows the caret and editor focus. Only Escape hides
      // the actions while the caret stays in the same link.
      onOpenChange={() => {}}
    >
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={6}
        className="link-actions flex w-auto max-w-[min(360px,calc(100vw-24px))] items-center gap-1 p-1"
        role="toolbar"
        aria-label="Link actions"
        // Typing continues in the text; these actions never take focus.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={dismiss}
        onInteractOutside={(event) => {
          if ((event.target as Element | null)?.closest?.(".tiptap"))
            event.preventDefault();
        }}
        onMouseDown={(event) => event.preventDefault()}
      >
        <span className="link-actions-href" title={link || ""}>
          {link}
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => link && openLink(link)}
        >
          Open
          <kbd className="max-[759px]:hidden">{shortcut("Enter")}</kbd>
        </Button>
        <Button variant="ghost" size="sm" onClick={openLinkDialog}>
          Edit
        </Button>
      </PopoverContent>
    </Popover>
  );
}
