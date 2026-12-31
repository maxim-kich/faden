// The window the account's screens share: the waitlist's, with its photo, or
// a plain one without.
import {
  useEffect,
  useId,
  useLayoutEffect,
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
import { Panel, PanelFooter } from "../../Panel";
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
  plain,
  buttons,
  children,
}: {
  title: ReactNode;
  close: () => void;
  submit: () => void;
  /** What has the focus as the window opens. Without it, the window. */
  first?: RefObject<HTMLElement | null>;
  /** The id for what the window says, if it is read out as it opens. */
  about?: string;
  /** As all but the sign-in are, so that steps don't change its height. */
  tall?: boolean;
  /** Without the photo, and only as high as what it says. */
  plain?: boolean;
  buttons: ReactNode;
  children: ReactNode;
}) {
  useWithoutCustomCss();
  const own = {
    "aria-describedby": about,
    // `close` gives the focus back: what opened this may be gone.
    onCloseAutoFocus: (event: Event) => event.preventDefault(),
    onOpenAutoFocus: (event: Event) => {
      event.preventDefault();
      (first?.current ?? (event.currentTarget as HTMLElement)).focus();
    },
  };
  const form = (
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
  );
  if (plain)
    return (
      <Dialog open onOpenChange={(open) => !open && close()}>
        <Panel {...own} title={title} className="account-plain">
          {form}
        </Panel>
      </Dialog>
    );
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        panel
        showCloseButton={false}
        className={`waitlist-dialog account-window ${tall ? "tall" : ""}`}
        {...own}
      >
        <div className="waitlist-sheet">
          <div className="panel-title">
            <DialogTitle>{title}</DialogTitle>
          </div>
          {form}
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

/** How long something has to be on screen before anybody can have read it. */
const READ = 700;
/** Says whether `step` was. It counts again once a hidden page is seen. */
function useRead(step: string) {
  const read = useRef(false);
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      clearTimeout(timer);
      read.current = false;
      if (!document.hidden)
        timer = setTimeout(() => (read.current = true), READ);
    };
    look();
    document.addEventListener("visibilitychange", look);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [step]);
  return read;
}

/** One of several steps in a window, or something it has to say: its words, and
 *  one or two buttons. The next step takes the place of the one before in the
 *  same window. */
export function AccountStep({
  title,
  close,
  quiet,
  quietRef,
  main,
  busy,
  first,
  unasked,
  readFirst,
  plain,
  children,
}: {
  title: ReactNode;
  /** The X and Escape. */
  close: () => void;
  quiet?: [name: string, does: () => void];
  quietRef?: RefObject<HTMLButtonElement | null>;
  main: [name: string, does: () => void];
  busy?: boolean;
  /** What has the focus, if not the main button. */
  first?: RefObject<HTMLElement | null>;
  /** It opens by itself: a key that is just pressed answers nothing. */
  unasked?: boolean;
  /** It may come under a finger that is about to press what was there before:
   *  a button counts only once its words can have been read. */
  readFirst?: boolean;
  plain?: boolean;
  children: ReactNode;
}) {
  const about = useId();
  const button = useRef<HTMLButtonElement>(null);
  const focus = first ?? button;
  const step = typeof title === "string" ? title : "";
  // Also when other buttons take the place of these.
  const read = useRead([step, quiet?.[0], main[0]].join());
  const press = (does: () => void) => () => {
    if (!readFirst || read.current) does();
  };
  useEffect(() => {
    if (!unasked) focus.current?.focus();
    // With each step.
  }, [step, focus, unasked]);
  return (
    <AccountFrame
      title={title}
      close={close}
      submit={busy ? () => {} : press(main[1])}
      first={unasked ? undefined : focus}
      about={about}
      tall
      plain={plain}
      buttons={
        <>
          {quiet && (
            <Button
              ref={quietRef}
              type="button"
              variant="ghost"
              size="sm"
              aria-describedby={quietRef && about}
              onClick={press(quiet[1])}
            >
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
