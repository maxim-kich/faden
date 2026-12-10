// Leaving the page: a warning while something would be lost, a last save as
// it goes, and a check, when the writer comes back, for writing another tab
// or window saved meanwhile.
import type { Session } from "../core/session";
import { savedElsewhere } from "./storage";
import { leavingLoses } from "./closing";

/**
 * Watches the page being left and returned to. `onNewerSaved` is called
 * when the writer is back in a page another tab or window saved over
 * meanwhile, while this one has nothing unsaved. Returns how to stop.
 */
export function watchLeaving(session: Session, onNewerSaved: () => void) {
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
  // Back in a tab another one saved over meanwhile: say so before the
  // writer changes anything here, which this tab could no longer save.
  const check = async () => {
    if (document.visibilityState !== "visible" || !session.stored()) return;
    const shown = session.get()?.activeId;
    if ((await savedElsewhere(shown).catch(() => false)) && !session.unsaved())
      onNewerSaved();
  };
  window.addEventListener("beforeunload", beforeUnload);
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", hidden);
  document.addEventListener("visibilitychange", check);
  window.addEventListener("focus", check);
  return () => {
    document.removeEventListener("visibilitychange", hidden);
    window.removeEventListener("beforeunload", beforeUnload);
    window.removeEventListener("pagehide", flush);
    document.removeEventListener("visibilitychange", check);
    window.removeEventListener("focus", check);
  };
}
