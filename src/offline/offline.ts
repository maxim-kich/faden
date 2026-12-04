/// <reference types="vite/client" />
// The web app's offline support: registers the service worker built from
// pwa/service-worker.js and tells the page when a new version is waiting.
// The desktop app and the development server never register a worker.
import { useSyncExternalStore } from "react";
import { desktop } from "../desktop";
import { startStorageStatus } from "../storage/storageStatus";

type InstallPrompt = Event & { prompt(): Promise<void> };
export type OfflineState = {
  /** A new version is installed and waits for the writer to reload. */
  update: boolean;
  /** The writer asked to update, and it is under way. */
  updating: boolean;
  /** The last update attempt stopped: the writing wasn't saved. */
  blocked: boolean;
  /** This version's files are cached; Faden opens with no connection. */
  ready: boolean;
  /** False where service workers are unavailable (or in the desktop app). */
  supported: boolean;
  online: boolean;
  /** Chromium's install prompt, kept for Settings → Storage and backup. */
  install: InstallPrompt | null;
  installed: boolean;
};

let state: OfflineState = {
  update: false,
  updating: false,
  blocked: false,
  ready: false,
  supported: false,
  // The desktop app needs no connection, so it never shows as offline.
  online: !!desktop || typeof navigator === "undefined" || navigator.onLine,
  install: null,
  installed:
    typeof window !== "undefined" &&
    (window.matchMedia?.("(display-mode: standalone)").matches ||
      // Safari on iPhone and iPad, opened from the home screen.
      (navigator as Navigator & { standalone?: boolean }).standalone === true),
};
const listeners = new Set<() => void>();
function set(patch: Partial<OfflineState>) {
  state = { ...state, ...patch };
  listeners.forEach((notify) => notify());
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => listeners.delete(notify);
}
export function useOffline() {
  return useSyncExternalStore(subscribe, () => state);
}

/** False on the development server, which never registers a worker. */
export const production = import.meta.env.PROD;

let registration: ServiceWorkerRegistration | null = null;
const CHECK_EVERY = 30 * 60 * 1000;
const MIN_CHECK_GAP = 10 * 60 * 1000;

export function startOfflineSupport() {
  if (desktop) return;
  startStorageStatus();
  window.addEventListener("online", () => set({ online: true }));
  window.addEventListener("offline", () => set({ online: false }));
  if (!("serviceWorker" in navigator)) return;
  if (!production) {
    // A worker left by a production build on this address would serve stale
    // files over the development server.
    navigator.serviceWorker
      .getRegistrations()
      .then((all) => all.forEach((r) => r.unregister()))
      .catch(() => {});
    return;
  }
  set({ supported: true });
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    set({ install: event as InstallPrompt });
  });
  window.addEventListener("appinstalled", () =>
    set({ install: null, installed: true }),
  );
  // After the page has loaded, so the first visit isn't slowed by caching.
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}

async function register() {
  const sw = navigator.serviceWorker;
  let controlled = !!sw.controller;
  try {
    registration = await sw.register("/sw.js", { updateViaCache: "none" });
  } catch {
    set({ supported: false });
    return;
  }
  const reg = registration;
  const watch = (worker: ServiceWorker | null) =>
    worker?.addEventListener("statechange", () => {
      // With no controller this is the first install, not an update.
      if (worker.state === "installed" && sw.controller) set({ update: true });
    });
  if (reg.waiting && sw.controller) set({ update: true });
  watch(reg.installing);
  reg.addEventListener("updatefound", () => watch(reg.installing));
  sw.addEventListener("controllerchange", () => {
    // This tab or another chose to update. This one keeps running its
    // version (its files stay cached) until it reloads.
    if (controlled) set({ update: true });
    controlled = true;
  });
  sw.ready.then(() => set({ ready: true }));
  // New deploys reach open tabs: check when Faden comes back into view or
  // its window gains focus, and every half hour while it stays open.
  let lastCheck = Date.now();
  const check = () => {
    if (Date.now() - lastCheck < MIN_CHECK_GAP || !navigator.onLine) return;
    lastCheck = Date.now();
    reg.update().catch(() => {});
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") check();
  });
  // A window that stays in view, such as the installed app beside another,
  // is never hidden, but is focused again when the writer comes back to it.
  window.addEventListener("focus", check);
  setInterval(check, CHECK_EVERY);
}

/**
 * Moves to the waiting version. `prepare` saves the writing and says whether
 * it is safe to reload; if not, the page stays and this resolves to false.
 */
export async function applyUpdate(prepare: () => Promise<boolean>) {
  if (!(await prepare())) return false;
  // Without one, another tab has updated already: a reload picks it up.
  const waiting = registration?.waiting;
  if (waiting) {
    await new Promise((done) => {
      navigator.serviceWorker.addEventListener("controllerchange", done, {
        once: true,
      });
      // In case it never takes over.
      setTimeout(done, 4000);
      // Named before the rename to Faden and kept on purpose: installed copies'
      // workers listen for it (pwa/service-worker.js).
      waiting.postMessage("margin:activate");
    });
    // The writer may have gone on writing meanwhile.
    if (!(await prepare())) return false;
  }
  location.reload();
  return true;
}

/**
 * What the update controls run: one attempt at a time, whichever control
 * started it, and each control shows how it went.
 */
export async function startUpdate(prepare: () => Promise<boolean>) {
  if (state.updating) return;
  set({ updating: true });
  let ok = false;
  try {
    ok = await applyUpdate(prepare);
  } finally {
    // Also when reloading, which the writer may still cancel.
    set({ updating: false, blocked: !ok });
  }
}

/** The writing is saved now, so an update can go ahead again. */
export function clearUpdateBlocked() {
  if (state.blocked) set({ blocked: false });
}

export async function install() {
  const prompt = state.install;
  if (!prompt) return;
  set({ install: null });
  await prompt.prompt().catch(() => {});
}
