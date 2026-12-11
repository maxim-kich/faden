// The shell every dialog shares, apart from Settings, which has the same
// frame around its own layout: a title or a field as the first row, what
// follows it, and a footer with the buttons. The styles are
// .dialog-panel and .panel-… in style.css.
import type { ComponentProps, ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";

/** A field whose row stands for its border, as in `.panel-search`. */
export const PANEL_FIELD =
  "rounded-none border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent";

export function Panel({
  title,
  hideTitle = false,
  subtitle,
  description,
  closeButton = true,
  children,
  ...props
}: Omit<ComponentProps<typeof DialogContent>, "title"> & {
  title: ReactNode;
  /** Only for screen readers, when a field is the first row instead. */
  hideTitle?: boolean;
  /** Shown under the title. */
  subtitle?: ReactNode;
  /** Only for screen readers. */
  description?: ReactNode;
  /** In the first row on touch and small screens. Off when the first row
   *  has buttons of its own. */
  closeButton?: boolean;
}) {
  return (
    <DialogContent
      panel
      showCloseButton={false}
      {...(!subtitle && !description && { "aria-describedby": undefined })}
      {...props}
    >
      <div className={hideTitle ? "sr-only" : "panel-title"}>
        <DialogTitle className="text-base">{title}</DialogTitle>
        {subtitle && (
          <DialogDescription className="truncate text-xs">
            {subtitle}
          </DialogDescription>
        )}
        {description && (
          <DialogDescription className="sr-only">
            {description}
          </DialogDescription>
        )}
      </div>
      {closeButton && (
        <DialogClose asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="panel-close"
            aria-label="Close dialog"
          >
            <X size={18} />
          </Button>
        </DialogClose>
      )}
      {children}
    </DialogContent>
  );
}

/** The last row: the dialog's buttons. */
export function PanelFooter({ children }: { children: ReactNode }) {
  return <div className="panel-footer">{children}</div>;
}
