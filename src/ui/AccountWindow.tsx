// What the start loads of the account's windows: which one is open, and the
// link in an invitation's email. The windows load on demand (ui/account/).
import { useSyncExternalStore } from "react";
import { lazyPart } from "../lazyPart";
import { accountsOn } from "../platform/account/start";

const SignIn = lazyPart(() => import("./account/SignIn"), { name: "Sign in" });
export const preloadSignIn = () => void SignIn.preload();

type Opened = {
  /** What stands after `#sign-in=`, as it came: a stranger may have made it. */
  link?: string;
  /** The address of the sign-in that is over. */
  email?: string;
};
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
export const openSignIn = (from: Opened = {}) => set(from);
const close = () => set(null);

const LINK = "#sign-in=";
/** The address leaves the page's own at once, and nothing is sent. */
function followLink() {
  const { hash, pathname, search } = location;
  if (!hash.startsWith(LINK)) return;
  history.replaceState(history.state, "", pathname + search);
  openSignIn({ link: hash.slice(LINK.length) });
}
if (accountsOn) {
  followLink();
  window.addEventListener("hashchange", followLink);
}

/** Beside the app and not inside the file list, which goes when a phone is
 *  turned. */
export function AccountWindow() {
  const from = useSyncExternalStore(subscribe, () => opened);
  return from && <SignIn {...from} close={close} onMissing={close} />;
}
