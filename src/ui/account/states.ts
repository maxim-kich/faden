// What the account menu says of the account, and what helps. Only what needs the
// writer (`bad`) is also under the name on the button.
import type { Problem } from "../../core/account/answers";
import type { Standing } from "../../platform/account/keys";
import type { Who } from "../../platform/account/who";

export type AccountState = {
  title: string;
  line: string;
  bad?: boolean;
  action?: {
    name: string;
    does: "sign-in" | "first-key" | "add-this" | "update";
  };
};

/** Null while there is nothing to say: also until the server has answered. */
export function stateOf(
  who: Who,
  standing: Standing | Problem | null,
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
      return null;
  }
}
