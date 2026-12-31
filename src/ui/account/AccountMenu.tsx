// What is in the menu of the signed-in account. Loads on demand (accounts.tsx).
import { useState } from "react";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { signOut } from "../../platform/account/account";
import { openRecoveryKey, openSignInAgain } from "./accounts";
import { focusAccountButton } from "./focus";
import type { AccountState } from "./states";
import { NOT_SIGNED_OUT } from "./words";

export default function AccountMenu({
  email,
  state,
  side,
  close,
}: {
  email: string;
  state: AccountState | null;
  side: "right" | "top";
  close: () => void;
}) {
  const action = state?.action;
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
        {state && (
          <span className={state.bad ? "account-state bad" : "account-state"}>
            <b>{state.title}</b>
            <span>{state.line}</span>
          </span>
        )}
      </DropdownMenuLabel>
      {action && (
        <DropdownMenuItem
          className="font-medium"
          onSelect={() =>
            action.does === "sign-in"
              ? openSignInAgain(email)
              : openRecoveryKey()
          }
        >
          {action.name}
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
