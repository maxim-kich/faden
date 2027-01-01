// Whether the app has accounts: all that every start asks of this folder.
import { desktop } from "../../desktop";
import { flagOn } from "../../flags";
import { onSignedInHere, signedInHere } from "./start";

/** An invitation's link: the address it was sent to comes after this. */
const LINK = "#sign-in=";

/** Whether an invitation's link was opened in this tab. */
const linkOpened = () =>
  location.hash.startsWith(LINK) || !!history.state?.fadenInvited;
/** Takes the link out of the address. The tab's history remembers that there
 *  was one, and nothing of it: a phone may load the page again while the writer
 *  looks for the code in their mail. */
export function takeLink() {
  const { hash, href } = location;
  if (!hash.startsWith(LINK)) return null;
  const state =
    isHidden || signedInHere()
      ? history.state
      : { ...history.state, fadenInvited: true };
  // All of it: a path that begins with two slashes is another site's by itself.
  history.replaceState(state, "", href.slice(0, -hash.length));
  return hash.slice(LINK.length);
}
/** From here on the sign-in itself says so, until the writer signs out. */
export function forgetLink() {
  if (!history.state?.fadenInvited) return;
  const { fadenInvited, ...rest } = history.state;
  history.replaceState(rest, "");
}

/** The desktop app has none yet. */
const invited = !desktop && flagOn("invited");
const isUsed = () => invited && (linkOpened() || signedInHere());
/** As the app starts. */
export const accountsOn = (!desktop && flagOn("accounts")) || isUsed();
const isHidden = !accountsOn && !invited;
// Whose address it is doesn't stay in sight, though nothing opens.
if (isHidden) {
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
