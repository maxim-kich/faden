// What the account menu says of the account, and what helps. Only what needs the
// writer (`bad`) is also under the name on the button.
import type { Problem } from "../../core/account/answers";
import type { Standing } from "../../platform/account/keys";
import type { Who } from "../../platform/account/who";
import type { Left, Round, SyncNews } from "../../syncNews";
import { files } from "./words";

export type AccountState = {
  title: string;
  /** Without one it is only how sync goes: a short line under the email. */
  line?: string;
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
  news: SyncNews | null,
  round?: Round | Offline,
): AccountState | null {
  if (who.newer) return NEWER;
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
      return news && syncState(news, round);
  }
}

const NEWER: AccountState = {
  title: "Stopped",
  line: "Faden needs an update to go on.",
  bad: true,
  action: { name: "Update Faden", does: "update" },
};

const WAITS = "Until you decide, this device gets and sends no changes.";
const TRY_AGAIN = { name: "Try again", does: "try-again" } as const;
/** What sync waits for. A question is under the name on the button only once it
 *  was put off: until then its window or the card in the file list asks. */
function syncState(
  { standing: sync, left }: SyncNews,
  round?: Round | Offline,
): AccountState | null {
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
      // Of its rounds only what holds them up.
      return !round || /^(done|sending|other-tab)$/.test(round.is)
        ? { title: "Putting your files together", line: GO_ON }
        : roundState(round, left);
    case "stopped":
      return { title: "Stopped", bad: true, ...STOPPED[sync.why] };
    default:
      return round ? roundState(round, left) : null;
  }
}

/** The browser says that it is offline (`useRound`). */
export type Offline = { is: "offline" };
const GO_ON = "You can go on writing.";
const clock = (at: number) =>
  new Date(at).toLocaleTimeString(undefined, { timeStyle: "short" });
const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;
/** How the last round went, or the one that goes on. */
function roundState(
  round: Round | Offline,
  left: SyncNews["left"] = [],
): AccountState {
  switch (round.is) {
    case "done": {
      // One that only misses a version was sent itself.
      const count = left.filter(({ what }) => what === "file").length;
      return count
        ? {
            title: `${files(count)} can’t be sent`,
            line: "Everything else is up to date.",
            bad: true,
          }
        : { title: `Up to date (${clock(round.checked)})` };
    }
    case "sending":
      return {
        title:
          round.of === undefined
            ? "Syncing"
            : `Syncing ${round.sent} of ${round.of}`,
      };
    case "offline":
      return { title: "Offline", line: "Goes on when you’re online again." };
    case "no-answer":
      return {
        title: "Our server doesn’t answer",
        line: "Faden tries again by itself.",
      };
    case "other-tab":
      return { title: "Syncing in another tab" };
    case "wait":
      return {
        title: "Sent enough for now",
        line: `Goes on by itself at ${clock(round.until)}.`,
      };
    case "full":
      return {
        title: "Your space is full",
        line: `${megabytes(round.used)} of ${megabytes(round.limit)} used. New files stay on this device only.`,
        bad: true,
      };
    case "not-kept":
      return {
        title: "Can’t sync here",
        line: "This browser can’t keep what sync needs. It may be a private window.",
        bad: true,
      };
    case "no-crypto":
      return {
        title: "Can’t sync here",
        line: "This browser can’t lock your writing. Try a newer one.",
        bad: true,
      };
    case "newer":
      return NEWER;
    case "damaged":
      return {
        title: "Stopped",
        line: "Faden can’t go on by itself. Your writing is safe on this device.",
        bad: true,
      };
  }
}
/** What Settings says of a file that can't go, around its name. */
export function whyLeft({ why, what }: Left): [before: string, after: string] {
  const safe = "can’t be sent. It is safe on this device.";
  if (what === "version") return ["A named version of ", ` ${safe}`];
  if (why === "too-large") return ["", " is too large."];
  if (why === "refused") return ["", " wasn’t accepted by our server."];
  return [
    "Our server’s copy of ",
    " can’t be read. Your text is safe on this device.",
  ];
}
export const RESTORED =
  "You restored a backup. Its older texts shouldn’t replace newer ones on your other devices.";
const NO_ROOM = {
  line: "This device has no room left for sync. Free some space, then try again.",
  action: TRY_AGAIN,
};
const STOPPED: Record<
  Extract<SyncNews["standing"], { is: "stopped" }>["why"],
  Pick<AccountState, "line" | "action">
> = {
  "no-copy": {
    line: "Faden couldn’t save the safety copy, so your files aren’t together yet. It will try again by itself.",
    action: TRY_AGAIN,
  },
  "no-room-to-join": NO_ROOM,
  "no-room": NO_ROOM,
  "old-storage": {
    line: "Faden couldn’t get your writing ready for sync. It is safe on this device. Reload Faden to try again.",
    action: { name: "Reload", does: "reload" },
  },
};
