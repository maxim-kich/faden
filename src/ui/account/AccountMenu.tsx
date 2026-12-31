// What is in the menu of the signed-in account. Loads on demand (accounts.tsx).
import { useState } from "react";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { signOut } from "../../platform/account/account";
import type { Who } from "../../platform/account/who";
import { openSignInAgain } from "./accounts";
import { focusAccountButton } from "./focus";
import { NOT_SIGNED_OUT } from "./words";

export default function AccountMenu({
  who: { email, signedOut },
  side,
  close,
}: {
  who: Who;
  side: "right" | "top";
  close: () => void;
}) {
  const [problem, setProblem] = useState(false);
  const [busy, setBusy] = useState(false);
  async function leave() {
    if (busy) return;
    setBusy(true);
    setProblem(false);
    const { is } = await signOut();
    setBusy(false);
    if (is !== "ok") return setProblem(true);
    close();
    focusAccountButton();
  }
  return (
    <DropdownMenuContent
      side={side}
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
          onSelect={() => openSignInAgain(email)}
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
  );
}
