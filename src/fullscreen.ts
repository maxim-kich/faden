// Real fullscreen: the Fullscreen API in the browser, the window itself in
// the desktop app (so it gets its own space on macOS, like other apps).
import { desktop } from "./desktop";

let desktopOn = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

if (desktop?.onFullScreenChange) {
  let heard = false;
  desktop.onFullScreenChange((on) => {
    heard = true;
    desktopOn = on;
    notify();
  });
  // The window's state at start, unless a change already said otherwise.
  desktop.isFullScreen?.().then((on) => {
    if (heard) return;
    desktopOn = on;
    notify();
  });
}

export function fullscreenAvailable(): boolean {
  if (desktop) return !!desktop.setFullScreen;
  return typeof document !== "undefined" && !!document.fullscreenEnabled;
}

export function isFullscreen(): boolean {
  if (desktop) return desktopOn;
  return !!document.fullscreenElement;
}

export async function setFullscreen(on: boolean): Promise<void> {
  if (on === isFullscreen()) return;
  if (desktop) {
    await desktop.setFullScreen?.(on);
    return;
  }
  try {
    if (on) await document.documentElement.requestFullscreen();
    else await document.exitFullscreen();
  } catch {
    // Refused (no user gesture, or a browser without it): stay as is.
  }
}

/**
 * Fills the screen or leaves it, and resolves once the window has finished
 * changing size (a Mac animates it for a while, and the desktop app hears
 * of it only as it ends), or at once when the browser says no.
 */
export function changeFullscreen(on: boolean): Promise<void> {
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      clearTimeout(quiet);
      clearTimeout(limit);
      removeEventListener("resize", resized);
      unsubscribe();
      resolve();
    };
    // Changed, then no more resizing for a moment.
    const resized = () => {
      if (isFullscreen() !== on) return;
      clearTimeout(quiet);
      quiet = setTimeout(done, 120);
    };
    const limit = setTimeout(done, 1500);
    addEventListener("resize", resized);
    const unsubscribe = subscribeFullscreen(resized);
    void setFullscreen(on).then(() => {
      // Refused in the browser.
      if (!desktop && isFullscreen() !== on) done();
      else resized();
    });
  });
}

export const toggleFullscreen = () => setFullscreen(!isFullscreen());

export function subscribeFullscreen(listener: () => void): () => void {
  listeners.add(listener);
  document.addEventListener("fullscreenchange", listener);
  return () => {
    listeners.delete(listener);
    document.removeEventListener("fullscreenchange", listener);
  };
}
