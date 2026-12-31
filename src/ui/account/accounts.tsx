// What the start loads of accounts where they are on (flagged.ts): the account
// button, which window is open, and the link in an invitation's email. The
// signed-in menu and the windows load on demand.
import { useState, useSyncExternalStore } from "react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { lazyPart } from "../../lazyPart";
import { onSignedInHere, signedInHere } from "../../platform/account/start";
import {
  AccountTrigger,
  WaitlistButton,
  type AccountLook,
} from "../AccountButton";
import { stateOf } from "./states";
import { useStanding, useWho } from "./who";
import "./menu.css";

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
  const name = who.email.slice(0, who.email.lastIndexOf("@"));
  const state = stateOf(who, standing);
  const close = () => setMenu(false);
  return (
    <DropdownMenu open={menu} onOpenChange={setMenu}>
      <DropdownMenuTrigger asChild>
        <AccountTrigger
          {...look}
          quiet={look.quiet || menu}
          avatar={[...name][0]?.toUpperCase()}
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
          email={who.email}
          state={state}
          side={look.strip ? "right" : "top"}
          close={close}
          onMissing={close}
        />
      )}
    </DropdownMenu>
  );
}

const SignIn = lazyPart(() => import("./SignIn"), {
  name: "Sign in",
  idle: true,
});
const RecoveryKey = lazyPart(() => import("./RecoveryKey"), {
  name: "The window for your recovery key",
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
  | { is: "recovery-key" };
let opened: Opened | null = null;
let tell = () => {};
const set = (next: Opened | null) => {
  opened = next;
  tell();
};
const subscribe = (listener: () => void) => {
  tell = listener;
  return () => {
    tell = () => {};
  };
};
export const openSignIn = () => set({ is: "sign-in" });
export const openSignInAgain = (email: string) => set({ is: "sign-in", email });
export const openRecoveryKey = () => set({ is: "recovery-key" });
const close = () => set(null);

const LINK = "#sign-in=";
/** The address leaves the page's own at once, and nothing is sent. */
function followLink() {
  const { hash, href } = location;
  if (!hash.startsWith(LINK)) return;
  // All of it: a path that begins with two slashes is another site's by itself.
  history.replaceState(history.state, "", href.slice(0, -hash.length));
  set({ is: "sign-in", link: hash.slice(LINK.length) });
}
followLink();
window.addEventListener("hashchange", followLink);

/** Beside the app and not inside the file list, which goes when a phone is
 *  turned. */
export function AccountWindow() {
  const window = useSyncExternalStore(subscribe, () => opened);
  const signedIn = useSyncExternalStore(onSignedInHere, signedInHere);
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
      {window?.is === "recovery-key" && (
        <RecoveryKey close={close} onMissing={close} />
      )}
    </>
  );
}
