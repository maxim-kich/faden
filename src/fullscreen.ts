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

export const toggleFullscreen = () => setFullscreen(!isFullscreen());

export function subscribeFullscreen(listener: () => void): () => void {
  listeners.add(listener);
  document.addEventListener("fullscreenchange", listener);
  return () => {
    listeners.delete(listener);
    document.removeEventListener("fullscreenchange", listener);
  };
}
