// The account button once somebody signed in here, and its menu. Loads on
// demand: the start shows only its place (AccountButton.tsx).
import { useState, type ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { signOut } from "../../platform/account/account";
import { AccountTrigger, type AccountLook } from "../AccountButton";
import { openSignIn } from "../AccountWindow";
import { focusAccountButton } from "./focus";
import { NOT_SIGNED_OUT } from "./words";
import { useWho } from "./who";
import "./menu.css";

export default function AccountMenu({
  waitlist,
  place,
  ...look
}: AccountLook & {
  /** The button for somebody who isn't signed in: also if what is kept here
   *  can't be read. */
  waitlist: ReactNode;
  /** The button's place, until it is known who it is. */
  place: ReactNode;
}) {
  const who = useWho();
  const [menu, setMenu] = useState(false);
  const [problem, setProblem] = useState(false);
  const [busy, setBusy] = useState(false);
  if (who === undefined) return place;
  if (who === null) return waitlist;
  const { email, signedOut } = who;

  async function leave() {
    if (busy) return;
    setBusy(true);
    setProblem(false);
    const { is } = await signOut();
    setBusy(false);
    if (is !== "ok") return setProblem(true);
    setMenu(false);
    focusAccountButton();
  }
  return (
    <DropdownMenu
      open={menu}
      onOpenChange={(open) => {
        setMenu(open);
        setProblem(false);
      }}
    >
      <DropdownMenuTrigger asChild>
        <AccountTrigger
          {...look}
          quiet={look.quiet || menu}
          avatar={[...email][0]?.toUpperCase()}
          name={email.slice(0, email.lastIndexOf("@"))}
          state={signedOut && "Signed out"}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={look.strip ? "right" : "top"}
        align="start"
        className="w-64 shadow-(--shadow-float)"
      >
        <DropdownMenuLabel className="grid gap-1.5 [overflow-wrap:anywhere]">
          <span>{email}</span>
          {signedOut && (
            <span className="account-state">
              <b>Signed out</b>
              <span>Sign in again to go on.</span>
            </span>
          )}
        </DropdownMenuLabel>
        {signedOut && (
          <DropdownMenuItem
            className="font-medium"
            onSelect={() => openSignIn({ email })}
          >
            Sign in again
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        {/* Open until it is done, to say if it couldn't be. */}
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            void leave();
          }}
        >
          Sign out
        </DropdownMenuItem>
        {problem && (
          <DropdownMenuLabel role="alert" className="text-destructive">
            {NOT_SIGNED_OUT}
          </DropdownMenuLabel>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
