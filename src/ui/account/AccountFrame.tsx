// The window the account's screens share: the waitlist's, with its photo.
import {
  useEffect,
  useId,
  useRef,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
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
  about,
  tall,
  buttons,
  children,
}: {
  title: string;
  close: () => void;
  submit: () => void;
  /** What has the focus as the window opens. Without it, the window. */
  first?: RefObject<HTMLElement | null>;
  /** The id for what the window says, if it is read out as it opens. */
  about?: string;
  /** As all but the sign-in are, so that steps don't change its height. */
  tall?: boolean;
  buttons: ReactNode;
  children: ReactNode;
}) {
  useWithoutCustomCss();
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        panel
        showCloseButton={false}
        className={`waitlist-dialog account-window ${tall ? "tall" : ""}`}
        aria-describedby={about}
        // `close` gives the focus back: what opened this may be gone.
        onCloseAutoFocus={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (first?.current ?? (event.currentTarget as HTMLElement)).focus();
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
            <div className="panel-body" id={about}>
              {children}
            </div>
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

/** One of several steps in a window, or something it has to say: its words, and
 *  one or two buttons. The next step takes the place of the one before in the
 *  same window. */
export function AccountStep({
  title,
  close,
  quiet,
  main,
  busy,
  first,
  unasked,
  children,
}: {
  title: string;
  /** The X and Escape. */
  close: () => void;
  quiet?: [name: string, does: () => void];
  main: [name: string, does: () => void];
  busy?: boolean;
  /** What has the focus, if not the main button. */
  first?: RefObject<HTMLElement | null>;
  /** It opens by itself: a key that is just pressed answers nothing. */
  unasked?: boolean;
  children: ReactNode;
}) {
  const about = useId();
  const button = useRef<HTMLButtonElement>(null);
  const focus = first ?? button;
  useEffect(() => {
    if (!unasked) focus.current?.focus();
    // With each step.
  }, [title, focus, unasked]);
  return (
    <AccountFrame
      title={title}
      close={close}
      submit={() => busy || main[1]()}
      first={unasked ? undefined : focus}
      about={about}
      tall
      buttons={
        <>
          {quiet && (
            <Button type="button" variant="ghost" size="sm" onClick={quiet[1]}>
              {quiet[0]}
            </Button>
          )}
          <Button
            ref={button}
            type="submit"
            size="sm"
            disabled={busy}
            aria-describedby={about}
          >
            {main[0]}
          </Button>
        </>
      }
    >
      {children}
    </AccountFrame>
  );
}
