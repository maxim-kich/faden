// What Settings → Storage and backup tells the writer about saving and storage: when
// the writing was last saved and backed up, how much space it takes, and
// whether the browser has promised to keep it.
//
// Browsers may clear a site's storage when the device runs low on space,
// unless the site's storage is persistent (navigator.storage.persist()).
// Persistence never protects against the writer clearing site data, so
// backups stay the real safety net.
import { useSyncExternalStore } from "react";
import { createStore } from "idb-keyval";
import { desktop } from "../desktop";
import { storedInTrash } from "../platform/trash";
import {
  HISTORY_PREFIX,
  RESTORE_COPY_PREFIX,
  RESTORE_PENDING_PREFIX,
  WORKSPACE_KEY,
} from "../historyStorage";
import { parseKey } from "../store/records";
import { MOVED_KEY, RECORDS_PREFIX } from "../store/saved";

/**
 * - persisted: the browser promised not to clear it to free up space.
 * - best-effort: not (yet) promised; asking may help.
 * - declined: asked, and the browser said no.
 * - unsupported: the browser doesn't let sites ask.
 */
export type Keeping =
  "unknown" | "persisted" | "best-effort" | "declined" | "unsupported";
export type StorageStatus = {
  keeping: Keeping;
  /** When the last save finished, in this session. */
  savedAt: number | null;
  /** Why the last save failed, until one succeeds again. A failed save of
   *  writing already stored isn't recorded: nothing is unsaved. */
  saveError: string | null;
  /** When a backup was last downloaded in this browser. */
  backedUpAt: number | null;
};

// Named before the rename to Faden and kept on purpose: browsers already
// store them. Never rename them; tests/kept-names.test.js pins them.
const BACKUP_KEY = "margin.lastBackup";
const DECLINED_KEY = "margin.storageDeclined";
/** After a no in Firefox, a backup doesn't ask again for a week. */
const ASK_AGAIN_AFTER = 7 * 24 * 60 * 60 * 1000;

function readNumber(key: string) {
  try {
    const value = Number(localStorage.getItem(key));
    return value > 0 ? value : null;
  } catch {
    return null;
  }
}
function writeNumber(key: string, value: number) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Private windows may refuse storage; the status just isn't remembered.
  }
}

let status: StorageStatus = {
  keeping: "unknown",
  savedAt: null,
  saveError: null,
  backedUpAt: typeof window === "undefined" ? null : readNumber(BACKUP_KEY),
};
const listeners = new Set<() => void>();
function set(patch: Partial<StorageStatus>) {
  status = { ...status, ...patch };
  listeners.forEach((notify) => notify());
}
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => listeners.delete(notify);
}
export const readStorageStatus = () => status;
export function useStorageStatus() {
  return useSyncExternalStore(subscribe, readStorageStatus);
}

// The writing this page's last save stored, known by identity as the session
// knows it (src/core/session.ts). Another tab, or the writer clearing site
// data, may change storage since.
let stored: unknown = null;
export function noteSaved(written: unknown) {
  stored = written;
  set({ savedAt: Date.now(), saveError: null });
}
/** A save of the writing already stored that fails leaves nothing unsaved,
 *  as the session tells it, so "Saved" stays true. */
export function noteSaveFailed(message: string, written: unknown) {
  if (written !== stored) set({ saveError: message });
}
export function noteBackup() {
  const now = Date.now();
  writeNumber(BACKUP_KEY, now);
  set({ backedUpAt: now });
  askAfterBackup();
}

const declinedRecently = () => {
  const at = readNumber(DECLINED_KEY);
  return at !== null && Date.now() - at < ASK_AGAIN_AFTER;
};

async function readKeeping() {
  if (!navigator.storage?.persisted || !navigator.storage.persist) {
    set({ keeping: "unsupported" });
    return;
  }
  try {
    const kept = await navigator.storage.persisted();
    set({
      keeping: kept
        ? "persisted"
        : declinedRecently()
          ? "declined"
          : "best-effort",
    });
  } catch {
    set({ keeping: "unsupported" });
  }
}

/** Asks the browser to keep Faden's storage. Firefox asks the writer. */
export async function askToKeep() {
  if (!navigator.storage?.persist) return false;
  try {
    const kept = await navigator.storage.persist();
    if (!kept) writeNumber(DECLINED_KEY, Date.now());
    set({ keeping: kept ? "persisted" : "declined" });
    return kept;
  } catch {
    set({ keeping: "declined" });
    return false;
  }
}

/** Firefox asks the writer with a prompt; other browsers decide quietly. */
const asksWithPrompt = () =>
  typeof navigator !== "undefined" && /Firefox\//.test(navigator.userAgent);

/** Safari itself, not another browser built on WebKit. */
export const isSafari = () =>
  typeof navigator !== "undefined" &&
  /Version\/[\d.]+.*Safari\//.test(navigator.userAgent) &&
  !/Chrome|Chromium|CriOS|FxiOS|EdgiOS|Edg\//.test(navigator.userAgent);

/**
 * Asks where the browser answers by itself, without asking the writer
 * (Chromium browsers and Safari): their answer follows how the site is
 * used (installed, bookmarked, visited often), so asking again later can
 * succeed, and costs nothing.
 */
function askQuietly() {
  if (
    asksWithPrompt() ||
    status.keeping === "persisted" ||
    status.keeping === "unsupported"
  )
    return;
  askToKeep();
}

let started = false;
/**
 * Protection is on by default as far as browsers allow. Where the browser
 * decides by itself, Faden asks on every visit, once the writer has typed,
 * and after an install or a backup. Firefox asks the writer with a prompt,
 * so it is asked only when the writer presses Protect or makes a backup
 * (and, after a no, not by a backup for a week).
 */
export function startStorageStatus() {
  if (started || desktop) return;
  started = true;
  const read = readKeeping();
  if (asksWithPrompt()) return;
  read.then(askQuietly);
  window.addEventListener("input", () => setTimeout(askQuietly, 5000), {
    capture: true,
    once: true,
  });
  window.addEventListener("appinstalled", askQuietly);
}

/** A backup is the writer saving what matters: a good moment to ask. */
function askAfterBackup() {
  if (desktop || !started) return;
  if (!asksWithPrompt()) askQuietly();
  else if (status.keeping === "best-effort") askToKeep();
}

export type SpaceUsed = {
  writing: number;
  history: number;
  restoreCopies: number;
  trash: number;
  offlineApp: number;
  /** The languages and the engine downloaded for it. */
  dictation: number;
  /** The browser's own figures; null where it doesn't give them. */
  usage: number | null;
  quota: number | null;
};

const sizeOf = (value: unknown) => {
  try {
    return new Blob([
      typeof value === "string" ? value : (JSON.stringify(value) ?? ""),
    ]).size;
  } catch {
    return 0;
  }
};

/** Faden's own records in IndexedDB, measured by kind. */
async function measureRecords() {
  const sizes = { writing: 0, history: 0, restoreCopies: 0 };
  const store = createStore("keyval-store", "keyval");
  await store(
    "readonly",
    (s) =>
      new Promise<void>((resolve, reject) => {
        const request = s.openCursor();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return resolve();
          const key = String(cursor.key);
          const size = sizeOf(cursor.value);
          // The records, and what was stored before them (kept as it was).
          if (key.startsWith(RECORDS_PREFIX))
            sizes[parseKey(key)?.kind === "version" ? "history" : "writing"] +=
              size;
          else if (key === WORKSPACE_KEY || key === MOVED_KEY)
            sizes.writing += size;
          else if (key.startsWith(HISTORY_PREFIX)) sizes.history += size;
          else if (
            key.startsWith(RESTORE_COPY_PREFIX) ||
            key.startsWith(RESTORE_PENDING_PREFIX)
          )
            sizes.restoreCopies += size;
          cursor.continue();
        };
      }),
  );
  return sizes;
}

/** The offline copy of the app the service worker keeps. */
async function measureOfflineApp() {
  if (typeof caches === "undefined") return 0;
  let total = 0;
  for (const name of await caches.keys()) {
    // The service worker's cache prefix, kept on purpose
    // (pwa/service-worker.js).
    if (!name.startsWith("margin-")) continue;
    const cache = await caches.open(name);
    for (const request of await cache.keys()) {
      const response = await cache.match(request);
      if (response) total += (await response.blob()).size;
    }
  }
  return total;
}

/** What dictation downloaded (platform/speech/files.ts), by the length noted
 *  with each file: reading them could take hundreds of megabytes. */
async function measureDictation() {
  // SPEECH_CACHE in platform/speech/kept.ts, which would bring the list of
  // files into the app's first load.
  const name = "faden-speech";
  // Opening one that isn't there would make it.
  if (typeof caches === "undefined" || !(await caches.has(name))) return 0;
  let total = 0;
  for (const response of await (await caches.open(name)).matchAll())
    total +=
      Number(response.headers.get("Content-Length")) ||
      // Kept before lengths were noted.
      (await response.blob()).size;
  return total;
}

async function estimate() {
  try {
    const { usage, quota } = (await navigator.storage?.estimate?.()) ?? {};
    return {
      usage: typeof usage === "number" ? usage : null,
      quota: typeof quota === "number" && quota > 0 ? quota : null,
    };
  } catch {
    return { usage: null, quota: null };
  }
}

export async function measureSpace(): Promise<SpaceUsed> {
  const [records, trash, offlineApp, dictation, browser] = await Promise.all([
    measureRecords(),
    storedInTrash().then(
      (stored) => stored.reduce<number>((n, value) => n + sizeOf(value), 0),
      () => 0,
    ),
    measureOfflineApp().catch(() => 0),
    measureDictation().catch(() => 0),
    estimate(),
  ]);
  return { ...records, trash, offlineApp, dictation, ...browser };
}

/** From this share of the browser's limit on, Space used shows it, with a bar. */
const SHOW_LIMIT_FROM = 0.5;
/** Above this share, Space used warns. */
const NEARLY_FULL = 0.8;

/**
 * What Space used shows: Faden's own total and, only once space is
 * getting tight, the share of the browser's limit. The limit is often most
 * of the disk, so below half it only makes the bar look empty.
 */
export function spaceShown(space: SpaceUsed) {
  const total =
    space.writing +
    space.history +
    space.restoreCopies +
    space.trash +
    space.offlineApp +
    space.dictation;
  const used =
    space.quota !== null
      ? Math.min(1, Math.max(total, space.usage ?? 0) / space.quota)
      : null;
  const share = used !== null && used >= SHOW_LIMIT_FROM ? used : null;
  return { total, share, nearlyFull: share !== null && share > NEARLY_FULL };
}

/** "1.2 MB" and the like, with the writer's number format. */
export function formatBytes(bytes: number) {
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  const digits = unit === 0 || value >= 100 ? 0 : value >= 10 ? 0 : 1;
  return `${value.toLocaleString(undefined, { maximumFractionDigits: digits })} ${units[unit]}`;
}

/** "just now", "5 minutes ago", "3 days ago". */
export function formatAgo(at: number, now = Date.now()) {
  const seconds = Math.round((now - at) / 1000);
  if (seconds < 45) return "just now";
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return format.format(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours < 24) return format.format(-hours, "hour");
  return format.format(-Math.round(hours / 24), "day");
}
