// Whether the app has accounts: all that every start asks of this folder.
import { desktop } from "../../desktop";
import { flagOn } from "../../flags";
import { onSignedInHere, signedInHere } from "./start";

/** An invitation's link: the address it was sent to comes after this. */
const LINK = "#sign-in=";

/** Takes the link out of the address. */
export function takeLink() {
  const { hash, href } = location;
  if (!hash.startsWith(LINK)) return null;
  // All of it: a path that begins with two slashes is another site's by itself.
  history.replaceState(history.state, "", href.slice(0, -hash.length));
  return hash.slice(LINK.length);
}

/** The desktop app has none yet. */
const invited = !desktop && flagOn("invited");
const isUsed = () =>
  invited && (location.hash.startsWith(LINK) || signedInHere());
/** As the app starts. */
export const accountsOn = (!desktop && flagOn("accounts")) || isUsed();
/** Whether there is a way to sign in, which loads them. */
export const signInOffered = accountsOn || invited;
// Whose address it is doesn't stay in sight, though nothing opens.
if (!signInOffered) {
  takeLink();
  window.addEventListener("hashchange", takeLink);
}

/** Calls `turnOn` once they are used after all: by a link opened in this tab, a
 *  sign-in in another one, or where sync has `notes`. */
export function onAccountsUsed(
  notes: () => Promise<boolean>,
  turnOn: () => void,
) {
  if (accountsOn || !invited) return;
  const look = () => void (isUsed() && turnOn());
  notes().then(
    (has) => void (has && turnOn()),
    () => {},
  );
  onSignedInHere(look);
  window.addEventListener("hashchange", look);
}
