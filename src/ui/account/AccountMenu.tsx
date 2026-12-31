// What is in the menu of the signed-in account. Loads on demand (accounts.tsx).
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import type { Who } from "../../platform/account/who";
import {
  act,
  openAccountSettings,
  openDevices,
  openForget,
  openSignOut,
} from "./accounts";
import type { AccountState } from "./states";

export default function AccountMenu({
  who,
  state,
  side,
}: {
  who: Who;
  state: AccountState | null;
  side: "right" | "top";
}) {
  const action = state?.action;
  return (
    <DropdownMenuContent
      side={side}
      align="start"
      className="w-64 shadow-(--shadow-float)"
    >
      <DropdownMenuLabel className="grid gap-1.5 [overflow-wrap:anywhere]">
        {who.email && <span>{who.email}</span>}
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
          onSelect={() => act(action, who.email)}
        >
          {action.name}
        </DropdownMenuItem>
      )}
      {/* What a newer Faden keeps isn't touched by this one. */}
      {!who.newer && (
        <>
          <DropdownMenuSeparator />
          {!who.signedOut && (
            <DropdownMenuItem onSelect={openDevices}>Devices</DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={openAccountSettings}>
            Account settings
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {who.signedOut ? (
            <DropdownMenuItem onSelect={() => openForget()}>
              Forget on this device
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={openSignOut}>Sign out</DropdownMenuItem>
          )}
        </>
      )}
    </DropdownMenuContent>
  );
}
