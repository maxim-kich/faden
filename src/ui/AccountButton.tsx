import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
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
import { fullName, initials } from "../core/waitlist";
import {
  checkWaitlist,
  joinedWaitlist,
  onWaitlistChange,
} from "../platform/waitlist";
import { openSignIn, useAccounts } from "../flagged";
import { lazyPart } from "../lazyPart";
import { Tool } from "./Tool";
import "./account.css";

const WaitlistDialog = lazyPart(() => import("./WaitlistDialog"), {
  name: "The waitlist",
});

/** Who joined the waitlist on this device, or null. */
const useJoined = () => useSyncExternalStore(onWaitlistChange, joinedWaitlist);

/** How the button is shown: as a row in the file list's footer, or as an icon
 *  in the closed list's strip. */
export type AccountLook = {
  /** As an icon, with its name in a tooltip to the right. */
  strip?: boolean;
  className?: string;
  quiet?: boolean;
};

/** The button itself, with a round avatar: the initials of who it is, a person
 *  for nobody. `children`: what stands beside it in a row, if not the name. */
export const AccountTrigger = forwardRef<
  HTMLButtonElement,
  AccountLook & {
    name: string;
    avatar?: ReactNode;
  } & ComponentProps<typeof Button>
>(function AccountTrigger(
  { strip, className, quiet, name, avatar, children, ...props },
  ref,
) {
  const round = (
    <span className="account-avatar" aria-hidden>
      {avatar || <UserRound size={13} />}
    </span>
  );
  return strip ? (
    <Tool
      {...props}
      ref={ref}
      className={className}
      title={name}
      quiet={quiet}
      tipSide="right"
    >
      {round}
    </Tool>
  ) : (
    <Button {...props} ref={ref} variant="ghost" className="account-button">
      {round}
      {children ?? <span className="account-name">{name}</span>}
    </Button>
  );
});

/** The account button: who signed in here where there are accounts, or the
 *  waitlist. */
export function AccountButton(look: AccountLook) {
  const Own = useAccounts()?.AccountButton;
  return Own ? (
    <Own {...look} />
  ) : (
    <WaitlistButton {...look} signIn={openSignIn} />
  );
}

/** What sync has to say, above the account button. */
export function PanelNews() {
  const Own = useAccounts()?.PanelNews;
  return Own && <Own />;
}
/** The button that opens the closed file list. */
export function FilesTool(
  props: Omit<ComponentProps<typeof Tool>, "title" | "ref">,
) {
  const Own = useAccounts()?.FilesTool ?? Tool;
  return <Own {...props} title="Show files" />;
}

/** The button before anybody signed in. Before joining, "Join waitlist" opens
 *  the waitlist dialog. Once joined it shows the writer's first name and opens
 *  a small menu: who joined, and whether they are on the waitlist. Until the
 *  email is confirmed, "Send the email again" opens the dialog filled in. Both
 *  have a way to sign in, where that is offered. */
export function WaitlistButton({
  signIn,
  ...look
}: AccountLook & {
  /** Opens the window to sign in. */
  signIn?: () => void;
}) {
  const { strip } = look;
  const joined = useJoined();
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // Whether the email was confirmed: asked as the app starts and as the
  // menu opens, at most once a minute, until the server says.
  useEffect(() => {
    void checkWaitlist();
  }, []);
  const toggleMenu = (opening: boolean) => {
    setMenu(opening);
    if (opening) void checkWaitlist();
  };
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
  const trigger = (
    <AccountTrigger
      {...look}
      ref={button}
      quiet={look.quiet || menu}
      avatar={joined ? initials(joined) : undefined}
      name={name}
      onClick={joined ? undefined : () => setOpen(true)}
    />
  );
  return (
    <>
      {joined ? (
        <DropdownMenu open={menu} onOpenChange={toggleMenu}>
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
            <DropdownMenuLabel>
              {joined.status === "confirmed"
                ? "You’re on the waitlist"
                : joined.status === "not-found"
                  ? // Deleted after 7 days unconfirmed, or its key dropped
                    // after newer joins: sending again tells which.
                    "Your waitlist entry wasn’t found"
                  : "On the waitlist once your email is confirmed"}
            </DropdownMenuLabel>
            {signIn && (
              <DropdownMenuItem onSelect={signIn}>Sign in</DropdownMenuItem>
            )}
            {/* The form again, filled in: for an email that was lost or ran
                out, or a wrong address. */}
            {joined.status !== "confirmed" && (
              <DropdownMenuItem onSelect={() => setOpen(true)}>
                Send the email again
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        trigger
      )}
      {open && (
        <WaitlistDialog
          close={close}
          joined={joined}
          onMissing={() => setOpen(false)}
          signIn={
            signIn &&
            (() => {
              setOpen(false);
              signIn();
            })
          }
        />
      )}
    </>
  );
}
