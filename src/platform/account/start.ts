// All that a start loads of accounts: whether the app has them, and whether
// somebody signed in here. The rest of this folder loads only once somebody
// did, or wants to.
import { desktop } from "../../desktop";
import { flagOn } from "../../flags";

/** The desktop app has no accounts yet. */
export const accountsOn = flagOn("accounts") && !desktop;

// New name: see tests/kept-names.test.js.
/** Whether somebody signed in here, so that the start needn't open a database
 *  to learn that nobody did. The database is what counts. */
export const ACCOUNT_KEY = "faden.account";

let here: boolean | undefined;
const listeners = new Set<() => void>();
const set = (signedIn: boolean) => {
  if (here === signedIn) return;
  here = signedIn;
  listeners.forEach((tell) => tell());
};
function read() {
  try {
    return localStorage.getItem(ACCOUNT_KEY) === "1";
  } catch {
    return false;
  }
}

/** Whether there is a sign-in here, perhaps one the server has ended. Asks
 *  nothing and opens no database. Always false while accounts are off. */
export const signedInHere = () => accountsOn && (here ??= read());
export function onSignedInHere(tell: () => void) {
  listeners.add(tell);
  return () => void listeners.delete(tell);
}
// Another tab signed in or out.
if (accountsOn)
  window.addEventListener("storage", ({ key }) => {
    if (key === ACCOUNT_KEY || key === null) set(read());
  });

/** Without `localStorage` it holds until the page is closed. */
export function markSignedIn(signedIn: boolean) {
  try {
    if (signedIn) localStorage.setItem(ACCOUNT_KEY, "1");
    else localStorage.removeItem(ACCOUNT_KEY);
  } catch {
    // As above.
  }
  set(signedIn);
}
