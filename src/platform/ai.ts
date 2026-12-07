// Settings → AI on this device: the writer's OpenRouter key and their choices,
// kept in localStorage. They are not part of the writing: the workspace, its
// backups (Back up, the desktop app's automatic ones) and exports never hold
// them, so a backup passed on never passes on the key. And the AI provider
// that uses them, with the browser's own fetch.
import { readAiSettings, type AiProvider, type AiSettings } from "../core/ai";
import { openRouter, type AiHttp } from "../core/openRouter";

// New names: see tests/kept-names.test.js.
export const AI_KEY_KEY = "faden.ai.key";
export const AI_SETTINGS_KEY = "faden.ai.settings";

/** A save this device's storage refused. Its message never holds the key. */
export class AiSaveError extends Error {
  constructor(cause: unknown) {
    super(
      `This browser didn’t let Faden save it${
        cause instanceof Error && cause.name === "QuotaExceededError"
          ? ", because its storage is full"
          : ""
      }. It is kept until Faden closes.`,
    );
    this.name = "AiSaveError";
  }
}

export type AiState = {
  /** The key, or null when there is none. */
  key: string | null;
  settings: AiSettings;
};

// What was saved, or what a refused save would have saved: until the page
// closes, the writer's last word counts even if storage refused it.
let state: AiState | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((notify) => notify());

function read(): AiState {
  let key: string | null = null;
  let raw: unknown = null;
  try {
    key = localStorage.getItem(AI_KEY_KEY) || null;
    raw = JSON.parse(localStorage.getItem(AI_SETTINGS_KEY) ?? "null");
  } catch {
    // Unreadable storage, or settings that aren't JSON: the defaults.
  }
  return { key, settings: readAiSettings(raw) };
}

/** The key and settings now. The same object until either changes. */
export function aiState(): AiState {
  return (state ??= read());
}

/** Calls `notify` when the key or settings change, here or in another tab. */
export function subscribeAi(notify: () => void) {
  if (!listeners.size) addEventListener("storage", fromOtherTab);
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) removeEventListener("storage", fromOtherTab);
  };
}
function fromOtherTab(event: StorageEvent) {
  if (
    event.key !== null &&
    event.key !== AI_KEY_KEY &&
    event.key !== AI_SETTINGS_KEY
  )
    return;
  state = read();
  changed();
}

/** Saves the key, or removes it with null or "". Throws AiSaveError when
 *  storage refuses; the key still counts until the page closes. */
export function saveAiKey(key: string | null) {
  const value = key?.trim() || null;
  state = { ...aiState(), key: value };
  changed();
  try {
    if (value) localStorage.setItem(AI_KEY_KEY, value);
    else localStorage.removeItem(AI_KEY_KEY);
  } catch (e) {
    throw new AiSaveError(e);
  }
}

/** Saves a change to the settings. Throws AiSaveError when storage refuses;
 *  the change still counts until the page closes. */
export function saveAiSettings(change: Partial<AiSettings>) {
  const settings = readAiSettings({ ...aiState().settings, ...change });
  state = { ...aiState(), settings };
  changed();
  try {
    localStorage.setItem(AI_SETTINGS_KEY, JSON.stringify(settings));
  } catch (e) {
    throw new AiSaveError(e);
  }
}

const http: AiHttp = (url, init) => fetch(url, { ...init, cache: "no-store" });

/** The provider set up in Settings → AI. It reads the key and model at each
 *  request. Nothing is sent until something asks it. */
export function aiProvider(): AiProvider {
  return openRouter({
    http,
    key: () => aiState().key,
    model: () => aiState().settings.model,
  });
}
