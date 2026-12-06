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
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (leavingLoses(session)) {
      event.preventDefault();
      event.returnValue = "";
    }
  };
  const flush = () => {
    if (session.unsaved()) session.save();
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
  document.addEventListener("visibilitychange", check);
  window.addEventListener("focus", check);
  return () => {
    window.removeEventListener("beforeunload", beforeUnload);
    window.removeEventListener("pagehide", flush);
    document.removeEventListener("visibilitychange", check);
    window.removeEventListener("focus", check);
  };
}
