/**
 * Feature flags: features that are built but not offered to writers yet, or
 * offered but easy to turn off again.
 *
 * A flag list names the flags it changes, separated by commas: "comments"
 * turns that one on, "-comments" turns it off. Names it doesn't know are
 * skipped, so an old list never breaks anything. A later list wins:
 *
 * 1. `defaults` below: what everyone gets.
 * 2. FADEN_FLAGS while building (or for `npm run dev`).
 * 3. FADEN_FLAGS when starting the desktop app, or `onSite` on staging.
 * 4. This browser's own list, kept in localStorage. It is not part of the
 *    writing, its settings or backups.
 * 5. The list in the address, for this visit only.
 *
 * In the address:
 * - `?flags=comments` turns comments on for this visit: it stays in the
 *   address, so a reload keeps them, and nothing is remembered. A link
 *   passed around never turns a flag on for good.
 * - `?flags=comments&remember` makes it this browser's own list, and leaves
 *   the address, so it isn't passed on with a copied one.
 * - `?flags=` with nothing after it forgets this browser's own list.
 *
 * Flags are read once, when the app starts, and stay the same until it is
 * opened again. A flag decides only what a writer sees and can do, never
 * what is stored.
 *
 * To add one, add it to `defaults` and ask `flagOn("…")`. Large parts
 * belong in flagged.ts, so they load only when their flag is on.
 */
const defaults = {
  /** Comments on passages: adding, showing and answering them. */
  comments: false,
  /** Speaking into the page. Offered to everyone; the writer's own switch in
   *  Settings → Dictation starts off (platform/dictationSwitch.ts). Also
   *  needs something to listen with (platform/voice.ts). */
  dictation: true,
  /** Signing in to an account (ui/account/), in the web app only, for whoever
   *  opens it. */
  accounts: false,
  /** The same for everybody, but loaded only once somebody presses "Sign in",
   *  opens an invitation's link or is signed in, or where sync has notes
   *  (platform/account/on.ts). Off
   *  until the owner turns it on (docs/maintainers/accounts.md). Turned off
   *  again, it hides accounts from everybody in a release: the writing stays
   *  and sync stops, but the sign-in, the keys and the notes are kept, and a
   *  later release goes on with them. */
  invited: false,
};

export type Flag = keyof typeof defaults;
export type Flags = Record<Flag, boolean>;

export const FLAGS_KEY = "faden.flags";

type FlagList = string | null | undefined;

/** The defaults, changed by each list in turn. */
export function resolveFlags(...lists: FlagList[]): Flags {
  const flags: Flags = { ...defaults };
  for (const list of lists)
    for (const entry of (list ?? "").split(",")) {
      const [, off, name] = entry.trim().match(/^(-?)(.*)$/) ?? [];
      if (name && Object.prototype.hasOwnProperty.call(flags, name))
        flags[name as Flag] = !off;
    }
  return flags;
}

/** This browser's own list, then the one for this visit. */
function browserLists(): FlagList[] {
  if (typeof location === "undefined") return [];
  const params = new URLSearchParams(location.search);
  const asked = params.get("flags");
  try {
    if (asked === null || (asked && !params.has("remember")))
      return [localStorage.getItem(FLAGS_KEY), asked];
    if (asked) localStorage.setItem(FLAGS_KEY, asked);
    else localStorage.removeItem(FLAGS_KEY);
    // Done, so it doesn't need to stay in the address. (Without storage it
    // stays, and counts for this visit.)
    const url = new URL(location.href);
    url.searchParams.delete("flags");
    url.searchParams.delete("remember");
    history.replaceState(history.state, "", url);
  } catch {
    // No storage: only the list in the address counts.
  }
  return [asked];
}

// Set by vite.config.ts; not there in the unit tests.
declare const __FADEN_FLAGS__: string;
const built = typeof __FADEN_FLAGS__ === "string" ? __FADEN_FLAGS__ : "";
const launched =
  typeof window === "undefined" ? "" : window.fadenDesktop?.flags;

/** What only staging shows. Both sites get the very same build, so the address
 *  tells. */
export const onSite = (host: string) =>
  host === "staging.writer.fdn.md" ? "invited" : "";
const host = typeof location === "undefined" ? "" : location.hostname;

const flags = resolveFlags(built, launched, onSite(host), ...browserLists());

export const flagOn = (flag: Flag): boolean => flags[flag];
