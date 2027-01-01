// What the start loads of accounts where they are on (flagged.ts): the account
// button, which window is open, and the link in an invitation's email. The
// signed-in menu and the windows load on demand.
import { useState, useSyncExternalStore } from "react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Session } from "../../core/session";
import { setSparedVersions } from "../../history";
import { lazyPart } from "../../lazyPart";
import { startUpdate } from "../../offline/offline";
import { forgetLink, takeLink } from "../../platform/account/on";
import { onSignedInHere, signedInHere } from "../../platform/account/start";
import { hasNotes } from "../../platform/syncHere";
import {
  AccountTrigger,
  WaitlistButton,
  type AccountLook,
} from "../AccountButton";
import { stateOf, type AccountState } from "./states";
import { answerSync } from "../../syncNews";
import { useNews, useStanding, useWho } from "./who";
import "./menu.css";

export { FilesTool, PanelNews } from "./PanelNews";

const AccountMenu = lazyPart(() => import("./AccountMenu"), {
  name: "The account menu",
  idle: true,
});

/** The account button: who signed in here, or the waitlist with a way to sign
 *  in. */
export function AccountButton(look: AccountLook) {
  const signedIn = useSyncExternalStore(onSignedInHere, signedInHere);
  return signedIn ? (
    <SignedInButton {...look} />
  ) : (
    <WaitlistButton {...look} signIn={openSignIn} />
  );
}
function SignedInButton(look: AccountLook) {
  const who = useWho();
  const standing = useStanding();
  const news = useNews();
  const [menu, setMenu] = useState(false);
  // Its place, until it is known who it is.
  if (who === undefined)
    return (
      <span className={look.strip ? undefined : "account-button"} aria-hidden>
        <span className="account-avatar" />
      </span>
    );
  // Nobody, or what is kept here can't be read.
  if (who === null) return <WaitlistButton {...look} signIn={openSignIn} />;
  // Of what a newer Faden keeps, even the address may not be readable.
  const name = who.email.slice(0, who.email.lastIndexOf("@")) || "Account";
  const state = stateOf(who, standing, news?.standing);
  const close = () => setMenu(false);
  return (
    <DropdownMenu open={menu} onOpenChange={setMenu}>
      <DropdownMenuTrigger asChild>
        <AccountTrigger
          {...look}
          quiet={look.quiet || menu}
          avatar={who.email && [...name][0].toUpperCase()}
          name={name}
        >
          {state?.bad ? (
            <span className="account-names">
              <span className="account-name">{name}</span>
              <span className="account-alert">{state.title}</span>
            </span>
          ) : undefined}
        </AccountTrigger>
      </DropdownMenuTrigger>
      {menu && (
        <AccountMenu
          who={who}
          state={state}
          side={look.strip ? "right" : "top"}
          onMissing={close}
        />
      )}
    </DropdownMenu>
  );
}

const SignIn = lazyPart(() => import("./SignIn"), {
  name: "The sign-in window",
  idle: true,
});
const RecoveryKey = lazyPart(() => import("./RecoveryKey"), {
  name: "The window for your recovery key",
});
const Devices = lazyPart(() => import("./Devices"), {
  name: "The account window",
  idle: true,
});
const Adding = lazyPart(() => import("./Adding"), {
  name: "The account window",
});
const DeleteAccount = lazyPart(() => import("./DeleteAccount"), {
  name: "The account window",
});
const SyncWindow = lazyPart(() => import("./SyncWindow"), {
  name: "The account window",
  idle: true,
});
/** The section in Settings. */
export const AccountSettings = lazyPart(() => import("./AccountSettings"), {
  idle: true,
});
const Watch = lazyPart(() => import("./Watch"), { idle: true });

type Opened =
  | {
      is: "sign-in";
      /** What stands after `#sign-in=`, as it came: a stranger may have made
       *  it. */
      link?: string;
      /** The address of the sign-in that is over. */
      email?: string;
    }
  | { is: "recovery-key" | "new-key" | "devices" | "sign-out" | "delete" }
  | { is: "add-this" | "add-another" }
  | { is: "sync"; asks: SyncAsks }
  | {
      is: "forget";
      /** The sign-in can't be read; the address was typed to sign in again. */
      damaged?: boolean;
      email?: string;
    };
/** A question of sync's, that it is off, or what came in after joining. */
export type SyncAsks = "join" | "many-deleted" | "off" | "joined";
let opened: Opened | null = null;
const listeners = new Set<() => void>();
const set = (next: Opened | null) => {
  opened = next;
  listeners.forEach((tell) => tell());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const openSignIn = () => set({ is: "sign-in" });
export const openSignInAgain = (email: string) => set({ is: "sign-in", email });
export const openRecoveryKey = () => set({ is: "recovery-key" });
export const openNewKey = () => set({ is: "new-key" });
export const openDevices = () => set({ is: "devices" });
export const openAddThisDevice = () => set({ is: "add-this" });
export const openAddAnotherDevice = () => set({ is: "add-another" });
export const openSignOut = () => set({ is: "sign-out" });
export const openDelete = () => set({ is: "delete" });
export const openSync = (asks: SyncAsks) => set({ is: "sync", asks });
export const openForget = (email?: string) =>
  set({ is: "forget", damaged: email !== undefined, email });
export const useWindowOpen = () =>
  useSyncExternalStore(subscribe, () => !!opened);

/** What only the app can do. It says how, each time it renders. */
let app: {
  openSettings: () => void;
  /** Saves the writing before an update. */
  prepare: () => Promise<boolean>;
  saveBackup: () => void;
};
export const ofTheApp = (its: typeof app) => void (app = its);
export const openAccountSettings = () => app.openSettings();
export const saveBackup = () => app.saveBackup();
/** What helps in a state, from the menu and from Settings. */
export function act(
  { does }: NonNullable<AccountState["action"]>,
  email: string,
) {
  if (does === "sign-in") openSignInAgain(email);
  else if (does === "first-key") openRecoveryKey();
  else if (does === "add-this") openAddThisDevice();
  else if (does === "join" || does === "many-deleted") openSync(does);
  else if (does === "switch-on") void answerSync.switchOn().catch(() => {});
  else if (does === "try-again") answerSync.tryAgain();
  // The browser asks first if the writing couldn't be saved.
  else if (does === "reload") void app.prepare().then(() => location.reload());
  else void startUpdate(app.prepare);
}

/** Whether Settings has a section for the account. */
export function useAccountSection() {
  const signedIn = useSyncExternalStore(onSignedInHere, signedInHere);
  const who = useWho();
  return signedIn && who !== null && !who?.newer;
}

/** The address leaves the page's own at once, and nothing is sent. */
function followLink() {
  const link = takeLink();
  if (link !== null) set({ is: "sign-in", link });
}
followLink();
window.addEventListener("hashchange", followLink);
if (signedInHere()) forgetLink();
onSignedInHere(() => void (signedInHere() && forgetLink()));

/** Beside the app and not inside the file list, which goes when a phone is
 *  turned. */
export function AccountWindow() {
  const window = useSyncExternalStore(subscribe, () => opened);
  const signedIn = useSyncExternalStore(onSignedInHere, signedInHere);
  // A late answer closes its own window, never one that was opened since.
  const close = () => {
    if (opened === window) set(null);
  };
  return (
    <>
      {signedIn && <Watch />}
      {window?.is === "sign-in" && (
        <SignIn
          link={window.link}
          email={window.email}
          close={close}
          onMissing={close}
        />
      )}
      {(window?.is === "recovery-key" || window?.is === "new-key") && (
        <RecoveryKey
          key={window.is}
          renew={window.is === "new-key"}
          close={close}
          onMissing={close}
        />
      )}
      {(window?.is === "add-this" || window?.is === "add-another") && (
        <Adding
          key={window.is}
          side={window.is}
          close={close}
          onMissing={close}
        />
      )}
      {window?.is === "sync" && (
        <SyncWindow
          key={window.asks}
          asks={window.asks}
          close={close}
          onMissing={close}
        />
      )}
      {window?.is === "delete" && (
        <DeleteAccount close={close} onMissing={close} />
      )}
      {(window?.is === "devices" ||
        window?.is === "sign-out" ||
        window?.is === "forget") && (
        <Devices
          key={window.is}
          start={window.is}
          {...(window.is === "forget" && window)}
          close={close}
          onMissing={close}
        />
      )}
    </>
  );
}

/** Before the first render: which versions stay whole is in the notes, and they
 *  take a moment to read. Until then an edit thins out none. Not where there
 *  are none, and a browser that doesn't answer isn't waited for. */
export async function spareFirst() {
  const slow = new Promise<true>((resolve) => setTimeout(resolve, 1000, true));
  if (signedInHere() || (await Promise.race([hasNotes(false), slow])))
    setSparedVersions("all");
}
/** Loads sync once somebody signed in here, or if there are notes from
 *  before. */
export function startSync(session: Session) {
  let stop: (() => void) | null = () => {};
  let loading = false;
  const start = async () => {
    if (loading) return;
    if (!signedInHere() && !(await hasNotes(false))) {
      // It was too slow to say so before.
      if (!loading) setSparedVersions([]);
      return;
    }
    if (loading) return;
    loading = true;
    // Without its code nothing is sent. The next start tries again.
    const part = await import("../../syncWriting").catch(() => null);
    if (part) stop &&= part.syncWriting(session);
  };
  const forget = onSignedInHere(() => void start());
  void start();
  return () => {
    forget();
    stop?.();
    stop = null;
  };
}
