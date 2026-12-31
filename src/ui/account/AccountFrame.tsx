// The window the account's screens share: the waitlist's, with its photo.
import type { FormEvent, ReactNode, RefObject } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { PanelFooter } from "../../Panel";
import { WindowPhoto } from "../WindowPhoto";
import "../waitlist.css";
import "./account.css";
import { useWithoutCustomCss } from "./withoutCustomCss";

/** An underlined word that does something, or goes somewhere. */
export const Quiet = (props: React.ComponentProps<"button">) => (
  <button type="button" className="waitlist-link" {...props} />
);

export function AccountFrame({
  title,
  close,
  submit,
  first,
  buttons,
  children,
}: {
  title: string;
  close: () => void;
  submit: () => void;
  /** What has the focus as the window opens. */
  first: RefObject<HTMLElement | null>;
  buttons: ReactNode;
  children: ReactNode;
}) {
  useWithoutCustomCss();
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        panel
        showCloseButton={false}
        className="waitlist-dialog account-window"
        aria-describedby={undefined}
        // `close` gives the focus back: what opened this may be gone.
        onCloseAutoFocus={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          first.current?.focus();
        }}
      >
        <div className="waitlist-sheet">
          <div className="panel-title">
            <DialogTitle>{title}</DialogTitle>
          </div>
          <form
            className="panel-form"
            noValidate
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              submit();
            }}
          >
            <div className="panel-body">{children}</div>
            <PanelFooter>{buttons}</PanelFooter>
          </form>
        </div>
        <WindowPhoto />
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
      </DialogContent>
    </Dialog>
  );
}
