/// <reference types="vite/client" />
// The web app's offline support: registers the service worker built from
// pwa/service-worker.js and tells the page when a new version is waiting.
// The desktop app and the development server never register a worker.
import { useSyncExternalStore } from "react";
import { desktop } from "../desktop";
import { startStorageStatus } from "../storage/storageStatus";
import {
  WHICH_VERSION,
  movedOn,
  newestWaiting,
  takeOver,
} from "../platform/newestUpdate";

type InstallPrompt = Event & { prompt(): Promise<void> };
export type OfflineState = {
  /** A new version is installed and waits for the writer to reload. */
  update: boolean;
  /** The writer asked to update, and it is under way. */
  updating: boolean;
  /** The last update attempt stopped: the writing wasn't saved. */
  blocked: boolean;
  /** The last update attempt stopped: the new version didn't take over in
   *  time, so the page stayed. Update can be pressed again. */
  stalled: boolean;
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
  stalled: false,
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
/**
 * The worker that first controlled this page, whose version it runs: at
 * start-up, or the first to take it over later (also before `load`).
 */
let original: ServiceWorker | null = null;
const CHECK_EVERY = 30 * 60 * 1000;
/** How long the update controls stay busy after asking for a reload. */
const RELOAD_WAIT = 15 * 1000;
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
  const sw = navigator.serviceWorker;
  original = sw.controller;
  // Answers with the version this page was built as, which the build
  // writes into it (pwa/vite-plugin.ts). Started at once, so the question
  // isn't missed while the page loads.
  sw.addEventListener("message", (event) => {
    if (event.data !== WHICH_VERSION) return;
    event.ports[0]?.postMessage(ownBuild());
  });
  sw.startMessages();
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
  original ??= sw.controller;
  try {
    registration = await sw.register("/sw.js", { updateViaCache: "none" });
  } catch {
    set({ supported: false });
    return;
  }
  const reg = registration;
  const watch = (worker: ServiceWorker | null) =>
    worker?.addEventListener("statechange", () => {
      // With no controller this is the first install, not an update. Safari
      // can tell of that one only once it controls this page already.
      if (
        worker.state === "installed" &&
        sw.controller &&
        sw.controller !== worker
      )
        set({ update: true });
    });
  if (reg.waiting && sw.controller) set({ update: true });
  watch(reg.installing);
  reg.addEventListener("updatefound", () => watch(reg.installing));
  sw.addEventListener("controllerchange", () => {
    // This tab or another chose to update. This one keeps running its
    // version (its files stay cached) until it reloads.
    if (controlled) set({ update: true });
    else original ??= sw.controller;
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

/** The version this page was built as, which the build writes into it
 *  (pwa/vite-plugin.ts). */
const ownBuild = () =>
  document.querySelector('meta[name="build"]')?.getAttribute("content") ?? null;

/** How an update attempt ended, when the page didn't reload. */
export type UpdateResult =
  { ok: true } | { ok: false; error: "unsaved" | "stalled" | "current" };

/**
 * Moves to the newest version (see platform/newestUpdate.ts). `prepare`
 * saves the writing and says whether it is safe to reload; if not, the page
 * stays and this resolves to "unsaved". The page reloads only once the
 * version picked controls it, or, with none to pick, if the site has moved
 * on from this page's version already. If the version picked doesn't take
 * over in time, the page stays: "stalled". With nothing to pick and nothing
 * moved on, there is nothing to update to: "current".
 */
export async function applyUpdate(
  prepare: () => Promise<boolean>,
): Promise<UpdateResult> {
  if (!(await prepare())) return { ok: false, error: "unsaved" };
  const reg = registration;
  if (reg) {
    const worker = await newestWaiting(reg, navigator.onLine);
    let moved: boolean;
    if (worker)
      moved = await takeOver({
        container: navigator.serviceWorker,
        registration: reg,
        worker,
        send: (waiting) => {
          // Named before the rename to Faden and kept on purpose: installed
          // copies' workers listen for it (pwa/service-worker.js).
          waiting.postMessage("margin:activate");
        },
      });
    else {
      // Nothing waits: if the site has moved on already (another tab
      // updated), a reload loads that version; otherwise there is nothing
      // to update to.
      const site = await movedOn({
        registration: reg,
        container: navigator.serviceWorker,
        original,
        ownBuild: ownBuild(),
      });
      if (site === "current") return { ok: false, error: "current" };
      moved = true;
    }
    if (!moved) return { ok: false, error: "stalled" };
    // The writer may have gone on writing meanwhile.
    if (!(await prepare())) return { ok: false, error: "unsaved" };
  }
  location.reload();
  return { ok: true };
}

/**
 * What the update controls run: one attempt at a time, whichever control
 * started it, and each control shows how it went.
 */
export async function startUpdate(prepare: () => Promise<boolean>) {
  if (state.updating) return;
  set({ updating: true, stalled: false });
  let result: UpdateResult = { ok: false, error: "stalled" };
  try {
    result = await applyUpdate(prepare);
  } catch {
    // Something unexpected: the page stays, and Update can be tried again.
    // Not a problem with saving, which `prepare` reports itself.
  } finally {
    if (result.ok) {
      // Reloading: busy until the page goes, as the new one can take a
      // moment to arrive. If the reload is cancelled and the page stays,
      // Update can be used again after a while.
      set({ blocked: false, stalled: false });
      setTimeout(() => set({ updating: false }), RELOAD_WAIT);
    } else
      set({
        updating: false,
        blocked: result.error === "unsaved",
        stalled: result.error === "stalled",
        // Nothing to update to: the control goes.
        ...(result.error === "current" ? { update: false } : {}),
      });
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
