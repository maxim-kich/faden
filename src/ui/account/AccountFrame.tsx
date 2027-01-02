// The window the account's screens share: the waitlist's, with its photo, or
// a plain one without.
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type FormEvent,
  type KeyboardEvent,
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
import { useFieldInView } from "../fieldInView";
import { WindowPhoto } from "../WindowPhoto";
import "../waitlist.css";
import "./account.css";
import { useWho } from "./who";
import { useWithoutCustomCss } from "./withoutCustomCss";

/** An underlined word that does something, or goes somewhere. */
export const Quiet = (props: React.ComponentProps<"button">) => (
  <button type="button" className="waitlist-link" {...props} />
);

export function AccountFrame({
  title,
  heading,
  close,
  submit,
  first,
  about,
  tall,
  photo = true,
  plain,
  buttons,
  keys,
  children,
}: {
  title: ReactNode;
  /** The title itself, if it may get the focus. */
  heading?: RefObject<HTMLHeadingElement | null>;
  /** Without it the window can't be closed. */
  close?: () => void;
  submit: () => void;
  /** What has the focus as the window opens. Without it, the window. */
  first?: RefObject<HTMLElement | null>;
  /** The id for what the window says, if it is read out as it opens. */
  about?: string;
  /** As all but the sign-in are, so that steps don't change its height. */
  tall?: boolean;
  /** The same window without it is only as high as what it says. */
  photo?: boolean;
  /** Smaller, like the app's other windows, and without the photo. */
  plain?: boolean;
  buttons: ReactNode;
  /** What listens to the keys pressed in it. */
  keys?: ComponentProps<"form">;
  children: ReactNode;
}) {
  useWithoutCustomCss();
  const own = {
    ref: useFieldInView(),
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
      {...keys}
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
      <Dialog open onOpenChange={(open) => !open && close?.()}>
        <Panel {...own} title={title} className="account-plain">
          {form}
        </Panel>
      </Dialog>
    );
  return (
    <Dialog open onOpenChange={(open) => !open && close?.()}>
      <DialogContent
        panel
        showCloseButton={false}
        className={`waitlist-dialog account-window ${tall ? "tall" : ""}`}
        {...own}
      >
        <div className="waitlist-sheet">
          <div className="panel-title">
            {/* Another element for each step: only then it is read out. */}
            <DialogTitle
              key={typeof title === "string" ? title : ""}
              ref={heading}
              tabIndex={heading && -1}
            >
              {title}
            </DialogTitle>
          </div>
          {form}
        </div>
        {photo && <WindowPhoto />}
        {close && (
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
      </DialogContent>
    </Dialog>
  );
}

/** How long something has to be on screen before anybody can have read it. */
const READ = 700;
/** Says whether `step` was: "new" if it has only just taken the place of
 *  another. It counts again once a hidden page is seen. */
function useRead(step: string) {
  const read = useRef<"new" | "not yet" | "read">("new");
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      clearTimeout(timer);
      read.current = "not yet";
      if (!document.hidden)
        timer = setTimeout(() => (read.current = "read"), READ);
    };
    look();
    if (!document.hidden) read.current = "new";
    document.addEventListener("visibilitychange", look);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [step]);
  return read;
}

/** Enter, and Space on a button, count only as a new press: the key that opened
 *  the window may still be held when its words can have been read. */
function useNewPress() {
  const pressed = useRef("");
  const isPress = ({ key, target }: KeyboardEvent) =>
    key === "Enter" || (key === " " && target instanceof HTMLButtonElement);
  return {
    onKeyDownCapture: (event: KeyboardEvent) => {
      if (!isPress(event)) return;
      if (event.repeat) event.preventDefault();
      else pressed.current = event.key;
    },
    // Letting go of Space is what presses a button.
    onKeyUpCapture: (event: KeyboardEvent) => {
      if (isPress(event) && pressed.current !== event.key)
        event.preventDefault();
    },
  };
}

/** Calls `gone` once a window that is `open` says something of a recovery key
 *  that may not hold any more: another tab made one since, or signed in again.
 *  `lookAgain` has to be done by the time it opens. */
export function useStillSo(open: boolean, gone: () => void) {
  const who = useWho();
  const now = who && [who.device, who.counts, who.waits].join();
  const before = useRef<typeof now>(undefined);
  const latest = useRef(gone);
  latest.current = gone;
  useEffect(() => {
    if (!open) before.current = undefined;
    else if (before.current === undefined) before.current = now;
    else if (now !== before.current) latest.current();
  }, [open, now]);
}

/** One of several steps in a window, or something it has to say: its words, and
 *  its buttons. The next step takes the place of the one before in the
 *  same window. */
export function AccountStep({
  title,
  close,
  aside,
  quiet,
  quietRef,
  main,
  danger,
  busy,
  first,
  unasked,
  readFirst,
  tooSoon,
  photo,
  plain,
  children,
}: {
  title: ReactNode;
  /** The X and Escape. Without it they do nothing. */
  close?: () => void;
  /** A third button, apart from the others: the question stays open. */
  aside?: [name: string, does: () => void];
  quiet?: [name: string, does: () => void];
  quietRef?: RefObject<HTMLButtonElement | null>;
  main?: [name: string, does: () => void];
  /** The main button deletes something. */
  danger?: boolean;
  busy?: boolean;
  /** What has the focus, if not the main button. The title without one. */
  first?: RefObject<HTMLElement | null>;
  /** It comes by itself: a key that is just pressed answers nothing. The title
   *  has the focus. */
  unasked?: boolean;
  /** It may come under a finger that is about to press what was there before:
   *  a button counts only once its words can have been read. */
  readFirst?: boolean;
  /** With it, a press on the main button that came so soon that it was meant
   *  for what stood there before does this. */
  tooSoon?: () => void;
  photo?: boolean;
  plain?: boolean;
  children: ReactNode;
}) {
  const about = useId();
  const button = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focus = first ?? (main && !unasked ? button : heading);
  const step = typeof title === "string" ? title : "";
  // Also when other buttons take the place of these.
  const read = useRead([step, quiet?.[0], main?.[0]].join());
  const newPress = useNewPress();
  const press = (does?: () => void) => () => {
    if (!readFirst || read.current === "read") does?.();
  };
  const submit = () => {
    if (tooSoon && read.current === "new") tooSoon();
    else press(main?.[1])();
  };
  useEffect(() => {
    focus.current?.focus();
    // With each step.
  }, [step, focus]);
  return (
    <AccountFrame
      title={title}
      heading={heading}
      close={close}
      submit={busy ? () => {} : submit}
      first={focus}
      about={about}
      tall
      photo={photo}
      plain={plain}
      keys={readFirst ? newPress : undefined}
      buttons={
        <>
          {aside && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mr-auto"
              onClick={press(aside[1])}
            >
              {aside[0]}
            </Button>
          )}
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
          {main && (
            <Button
              ref={button}
              type="submit"
              variant={danger ? "destructive" : undefined}
              size="sm"
              disabled={busy}
              aria-describedby={about}
            >
              {main[0]}
            </Button>
          )}
        </>
      }
    >
      {children}
    </AccountFrame>
  );
}
