// What the account menu says of the account, and what helps. Only what needs the
// writer (`bad`) is also under the name on the button.
import type { Problem } from "../../core/account/answers";
import type { Standing } from "../../platform/account/keys";
import type { Who } from "../../platform/account/who";
import type { Standing as Sync } from "../../syncNews";
import { files } from "./words";

export type AccountState = {
  title: string;
  line: string;
  bad?: boolean;
  action?: {
    name: string;
    does:
      | "sign-in"
      | "first-key"
      | "add-this"
      | "update"
      | "join"
      | "many-deleted"
      | "switch-on"
      | "try-again"
      | "reload";
  };
};

/** Null while there is nothing to say: also until the server has answered. */
export function stateOf(
  who: Who,
  standing: Standing | Problem | null,
  sync?: Sync,
): AccountState | null {
  if (who.newer)
    return {
      title: "Stopped",
      line: "Faden needs an update to go on.",
      bad: true,
      action: { name: "Update Faden", does: "update" },
    };
  if (who.signedOut)
    return {
      title: "Signed out",
      line: "Sign in again to go on.",
      bad: true,
      action: { name: "Sign in again", does: "sign-in" },
    };
  if (standing?.is === "ok" && standing.keys === "unsure")
    return {
      title: "Stopped",
      line: "The keys here and on our server don’t fit together. Don’t sign out your other devices.",
      bad: true,
    };
  if (who.waiting === "first")
    return {
      title: "Waiting for our server",
      line: "Keep the recovery key you saved. Nothing is sent before our server has confirmed it.",
    };
  switch (standing?.is === "ok" && standing.keys) {
    case "first":
      return {
        title: "Not set up yet",
        line: "Nothing is sent before you have a recovery key.",
        bad: true,
        action: { name: "Make my recovery key", does: "first-key" },
      };
    case "needed":
      return {
        title: "Not added yet",
        line: "This device can’t open your writing yet.",
        bad: true,
        action: { name: "Add this device", does: "add-this" },
      };
    default:
      return sync ? syncState(sync) : null;
  }
}

const WAITS = "Until you decide, this device gets and sends no changes.";
const TRY_AGAIN = { name: "Try again", does: "try-again" } as const;
/** What sync waits for. A question is under the name on the button only once it
 *  was put off: until then its window or the card in the file list asks. */
function syncState(sync: Sync): AccountState | null {
  switch (sync.is) {
    case "off":
      return sync.restored
        ? {
            title: "Sync is off",
            line: RESTORED,
            bad: true,
            action: { name: "Switch on", does: "switch-on" },
          }
        : {
            title: "Sync is off",
            line: "What was sent stays on our server, locked.",
          };
    case "join": {
      const { here, there, later } = sync;
      const counts =
        there === undefined
          ? ""
          : `${files(here)} ${here === 1 ? "is" : "are"} here, ${there} in your account. `;
      return {
        title: "Not put together yet",
        line: counts + WAITS,
        bad: later,
        action: { name: "Put together", does: "join" },
      };
    }
    case "many-deleted": {
      const count = sync.files.length;
      return {
        title: "Needs your answer",
        line: `${files(count)} ${count === 1 ? "was" : "were"} deleted on another device. ${WAITS}`,
        bad: sync.later,
        action: { name: "Decide", does: "many-deleted" },
      };
    }
    case "joining":
      return {
        title: "Putting your files together",
        line: "You can go on writing.",
      };
    case "stopped":
      return { title: "Stopped", bad: true, ...STOPPED[sync.why] };
    default:
      return null;
  }
}
export const RESTORED =
  "You restored a backup. Its older texts shouldn’t replace newer ones on your other devices.";
const STOPPED: Record<
  Extract<Sync, { is: "stopped" }>["why"],
  Pick<AccountState, "line" | "action">
> = {
  "no-copy": {
    line: "Faden couldn’t save the safety copy, so your files aren’t together yet. It will try again by itself.",
    action: TRY_AGAIN,
  },
  "no-room-to-join": {
    line: "This device has no room for the safety copy and your files. Free some space, then try again.",
    action: TRY_AGAIN,
  },
  "no-room": {
    line: "This device has no room left for sync. Free some space, then try again.",
    action: TRY_AGAIN,
  },
  "old-storage": {
    line: "Faden couldn’t get your writing ready for sync. It is safe on this device. Reload Faden to try again.",
    action: { name: "Reload", does: "reload" },
  },
};
