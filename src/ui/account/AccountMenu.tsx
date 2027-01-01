// What is in the menu of the signed-in account. Loads on demand (accounts.tsx).
import type { PointerEvent } from "react";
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

/** The press that opened the menu may end on an item that wasn't there: as a
 *  state comes, the menu grows over the button until it is placed anew. What is
 *  let go over the button chooses nothing. */
function notOverButton(event: PointerEvent<HTMLElement>) {
  const button = document.getElementById(
    event.currentTarget.getAttribute("aria-labelledby") ?? "",
  );
  if (!button) return;
  const { left, right, top, bottom } = button.getBoundingClientRect();
  const { clientX: x, clientY: y } = event;
  if (x >= left && x <= right && y >= top && y <= bottom)
    event.preventDefault();
}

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
      onPointerUpCapture={notOverButton}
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
