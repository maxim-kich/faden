// Leaving the page: a warning while something would be lost, and a last save
// as it goes.
import type { Session } from "../core/session";
import { leavingLoses } from "./closing";

/** Watches the page being left. Returns how to stop. */
export function watchLeaving(session: Session) {
  // The page's last save, also of typing that waits for a pause and of a
  // Settings edit still held back. Phones may only report the page hiding.
  const flush = () => {
    session.flushAll();
    if (session.unsaved()) session.save();
  };
  const beforeUnload = (event: BeforeUnloadEvent) => {
    // The last save starts here, while the page can still finish it: a
    // save begun only as the page hides may not get to write.
    flush();
    if (leavingLoses(session)) {
      event.preventDefault();
      event.returnValue = "";
    }
  };
  const hidden = () => {
    if (document.visibilityState === "hidden") flush();
  };
  window.addEventListener("beforeunload", beforeUnload);
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", hidden);
  return () => {
    document.removeEventListener("visibilitychange", hidden);
    window.removeEventListener("beforeunload", beforeUnload);
    window.removeEventListener("pagehide", flush);
  };
}
