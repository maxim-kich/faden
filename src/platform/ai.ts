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
  /** Why the key, or the settings, this tab holds aren't saved: a save
   *  storage refused. Null for each when what it holds is what is saved. */
  unsaved: { key: string | null; settings: string | null };
};

// What storage holds is read afresh each time, so a change another tab made
// counts here too, with or without Settings open. A save storage refused is
// kept here instead, until the page closes or another tab saves its own.
let refused: {
  key?: { value: string | null; why: string };
  settings?: { value: AiSettings; why: string };
} = {};
let last: {
  rawKey: string | null;
  rawSettings: string | null;
  refused: typeof refused;
  state: AiState;
} | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((notify) => notify());

function stored() {
  try {
    return {
      rawKey: localStorage.getItem(AI_KEY_KEY),
      rawSettings: localStorage.getItem(AI_SETTINGS_KEY),
    };
  } catch {
    // Unreadable storage: the defaults, and what was typed since.
    return { rawKey: null, rawSettings: null };
  }
}
function settingsOf(raw: string | null) {
  try {
    return readAiSettings(JSON.parse(raw ?? "null"));
  } catch {
    return readAiSettings(null);
  }
}

/** The key and settings now. The same object until either changes. */
export function aiState(): AiState {
  listen();
  const { rawKey, rawSettings } = stored();
  if (
    last &&
    last.rawKey === rawKey &&
    last.rawSettings === rawSettings &&
    last.refused === refused
  )
    return last.state;
  const state: AiState = {
    key: refused.key ? refused.key.value : rawKey || null,
    settings: refused.settings?.value ?? settingsOf(rawSettings),
    unsaved: {
      key: refused.key?.why ?? null,
      settings: refused.settings?.why ?? null,
    },
  };
  last = { rawKey, rawSettings, refused, state };
  return state;
}

/** Calls `notify` when the key or settings change, here or in another tab. */
export function subscribeAi(notify: () => void) {
  listen();
  listeners.add(notify);
  return () => void listeners.delete(notify);
}

// Listens from the first read on, for as long as the page is open.
let listening = false;
function listen() {
  if (listening || typeof addEventListener !== "function") return;
  listening = true;
  addEventListener("storage", (event: StorageEvent) => {
    if (event.key === null) refused = {};
    else if (event.key === AI_KEY_KEY) {
      const { key: _, ...rest } = refused;
      refused = rest;
    } else if (event.key === AI_SETTINGS_KEY) {
      const { settings: _, ...rest } = refused;
      refused = rest;
    } else return;
    changed();
  });
}

/** Saves the key, or removes it with null or "". Throws AiSaveError when
 *  storage refuses; the key still counts until the page closes. */
export function saveAiKey(key: string | null) {
  const value = key?.trim() || null;
  try {
    if (value) localStorage.setItem(AI_KEY_KEY, value);
    else localStorage.removeItem(AI_KEY_KEY);
    const { key: _, ...rest } = refused;
    refused = rest;
  } catch (e) {
    const error = new AiSaveError(e);
    refused = { ...refused, key: { value, why: error.message } };
    throw error;
  } finally {
    changed();
  }
}

/** Saves a change to the settings, on top of what is saved now. Throws
 *  AiSaveError when storage refuses; the change still counts until the
 *  page closes. */
export function saveAiSettings(change: Partial<AiSettings>) {
  const settings = readAiSettings({ ...aiState().settings, ...change });
  try {
    localStorage.setItem(AI_SETTINGS_KEY, JSON.stringify(settings));
    const { settings: _, ...rest } = refused;
    refused = rest;
  } catch (e) {
    const error = new AiSaveError(e);
    refused = { ...refused, settings: { value: settings, why: error.message } };
    throw error;
  } finally {
    changed();
  }
}

const http: AiHttp = (url, init) => fetch(url, { ...init, cache: "no-store" });

/** The provider set up in Settings → AI. It reads the key and model from
 *  what is saved at each request, so a change in any tab counts at once.
 *  Nothing is sent until something asks it. */
export function aiProvider(): AiProvider {
  return openRouter({
    http,
    key: () => aiState().key,
    model: () => aiState().settings.model,
  });
}
