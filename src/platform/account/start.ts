// Whether somebody signed in here: all that a start with accounts loads of this
// folder. The rest loads only once somebody did, or wants to.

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
 *  nothing and opens no database. */
export const signedInHere = () => (here ??= read());
export function onSignedInHere(tell: () => void) {
  // Another tab signed in or out.
  const look = ({ key }: StorageEvent) => {
    if (key === ACCOUNT_KEY || key === null) set(read());
  };
  window.addEventListener("storage", look);
  listeners.add(tell);
  return () => {
    window.removeEventListener("storage", look);
    listeners.delete(tell);
  };
}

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
