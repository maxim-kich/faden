import { lazy, Suspense, useRef, useState, useSyncExternalStore } from "react";
import { UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { fullName, initials, type WaitlistEntry } from "../core/waitlist";
import { joinedWaitlist, onWaitlistChange } from "../platform/waitlist";
import { Tool } from "./Tool";
import "./account.css";

const WaitlistDialog = lazy(() => import("./WaitlistDialog"));

/** Who joined the waitlist on this device, or null. */
const useJoined = () => useSyncExternalStore(onWaitlistChange, joinedWaitlist);

/** A round avatar: the initials once joined, a person before. */
function Avatar({ entry }: { entry: WaitlistEntry | null }) {
  return (
    <span className="account-avatar" aria-hidden>
      {entry ? initials(entry) : <UserRound size={13} />}
    </span>
  );
}

/** The account button. Before joining, "Join waitlist" opens the waitlist
 *  dialog. Once joined it shows the writer's first name and opens a small
 *  menu: who joined, that the waitlist counts them once their email is
 *  confirmed, and "Send the email again", which opens the dialog filled in. As a row in the
 *  file list's footer, or as an icon in the closed list's strip. */
export function AccountButton({
  strip,
  className,
  quiet,
}: {
  /** As an icon, with its name in a tooltip to the right. */
  strip?: boolean;
  className?: string;
  quiet?: boolean;
}) {
  const joined = useJoined();
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // The dialog unmounts as it closes, so it hands the focus back here
  // itself: to the button that opened it, footer or strip, if it is still
  // there (the phone's file sheet stays open under the dialog).
  const close = () => {
    setOpen(false);
    setTimeout(() => {
      if (button.current?.isConnected)
        button.current.focus({ preventScroll: true });
    });
  };
  const name = joined ? joined.firstName : "Join waitlist";
  const onClick = joined ? undefined : () => setOpen(true);
  const trigger = strip ? (
    <Tool
      ref={button}
      className={className}
      title={name}
      quiet={quiet || menu}
      tipSide="right"
      onClick={onClick}
    >
      <Avatar entry={joined} />
    </Tool>
  ) : (
    <Button
      ref={button}
      variant="ghost"
      className="account-button"
      onClick={onClick}
    >
      <Avatar entry={joined} />
      <span className="account-name">{name}</span>
    </Button>
  );
  return (
    <>
      {joined ? (
        <DropdownMenu open={menu} onOpenChange={setMenu}>
          <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
          <DropdownMenuContent
            side={strip ? "right" : "top"}
            align="start"
            className="w-64 shadow-(--shadow-float)"
          >
            <DropdownMenuLabel className="grid gap-0.5 [overflow-wrap:anywhere]">
              <span className="text-[13px] font-medium text-foreground">
                {fullName(joined)}
              </span>
              <span>{joined.email}</span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {/* The app can't know whether the email was confirmed. */}
            <DropdownMenuLabel>
              On the waitlist once your email is confirmed
            </DropdownMenuLabel>
            {/* The form again, filled in: for an email that was lost or ran
                out, or a wrong address. */}
            <DropdownMenuItem onSelect={() => setOpen(true)}>
              Send the email again
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        trigger
      )}
      {open && (
        <Suspense fallback={null}>
          <WaitlistDialog close={close} joined={joined} />
        </Suspense>
      )}
    </>
  );
}
