// Settings → AI on this device: which service answers, its key, model and
// address, and the writer's choices, kept in localStorage. They are not part
// of the writing: the workspace, its backups (Back up, the desktop app's
// automatic ones) and exports never hold them, so a backup passed on never
// passes on a key. The AI provider that uses them is in ai.ts.
//
// What is stored, each under its own name so that a tab still running the
// code from before the choice of service keeps working beside a newer one:
// - faden.ai.key: the OpenRouter key, as before.
// - faden.ai.settings: {model, edits}: OpenRouter's model and Approve or
//   Auto, as before. That code saves it with only these two fields.
// - faden.ai.provider: {use, address, model}: the service in use
//   ("openrouter" or "custom") and the other service's address and model.
//   Missing: OpenRouter, as before there was a choice.
// - faden.ai.customKey: the other service's key, when it needs one.
import {
  readAiConnection,
  readAiSettings,
  type AiConnection,
  type AiService,
  type AiSettings,
} from "../core/ai";
import { aiAddress } from "../core/aiAddress";

// New names: see tests/kept-names.test.js.
export const AI_KEY_KEY = "faden.ai.key";
export const AI_SETTINGS_KEY = "faden.ai.settings";
export const AI_CONNECTION_KEY = "faden.ai.provider";
export const AI_CUSTOM_KEY_KEY = "faden.ai.customKey";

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
  /** The OpenRouter key, or null when there is none. */
  key: string | null;
  /** The other service's key, or null when there is none. */
  customKey: string | null;
  /** OpenRouter's model, and Approve or Auto for every service. */
  settings: AiSettings;
  /** The service in use, and the other service's address and model. */
  connection: AiConnection;
  /** Why what this tab holds isn't saved: a save storage refused. Null for
   *  each when what it holds is what is saved. */
  unsaved: {
    key: string | null;
    customKey: string | null;
    settings: string | null;
    connection: string | null;
  };
};

type Part = keyof AiState["unsaved"];
const NAMES: Record<Part, string> = {
  key: AI_KEY_KEY,
  customKey: AI_CUSTOM_KEY_KEY,
  settings: AI_SETTINGS_KEY,
  connection: AI_CONNECTION_KEY,
};
const PARTS = Object.keys(NAMES) as Part[];

// What storage holds is read afresh each time, so a change another tab made
// counts here too, with or without Settings open. A save storage refused is
// kept here instead, until the page closes or another tab saves its own.
let refused: Partial<Record<Part, { value: unknown; why: string }>> = {};
let last: {
  raw: Record<Part, string | null>;
  refused: typeof refused;
  state: AiState;
} | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((notify) => notify());

function stored(): Record<Part, string | null> {
  const raw = {} as Record<Part, string | null>;
  for (const part of PARTS)
    try {
      raw[part] = localStorage.getItem(NAMES[part]);
    } catch {
      // Unreadable storage: the defaults, and what was typed since.
      raw[part] = null;
    }
  return raw;
}
function json(raw: string | null) {
  try {
    return JSON.parse(raw ?? "null") as unknown;
  } catch {
    return null;
  }
}

/** The keys, settings and service now. The same object until one changes. */
export function aiState(): AiState {
  listen();
  const raw = stored();
  if (
    last &&
    last.refused === refused &&
    PARTS.every((part) => last!.raw[part] === raw[part])
  )
    return last.state;
  const kept = <T>(part: Part, read: (raw: string | null) => T): T =>
    refused[part] ? (refused[part].value as T) : read(raw[part]);
  const state: AiState = {
    key: kept("key", (r) => r || null),
    customKey: kept("customKey", (r) => r || null),
    settings: kept("settings", (r) => readAiSettings(json(r))),
    connection: kept("connection", (r) => readAiConnection(json(r))),
    unsaved: {
      key: refused.key?.why ?? null,
      customKey: refused.customKey?.why ?? null,
      settings: refused.settings?.why ?? null,
      connection: refused.connection?.why ?? null,
    },
  };
  last = { raw, refused, state };
  return state;
}

/** Calls `notify` when anything here changes, in this tab or another. */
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
    else {
      const part = PARTS.find((p) => NAMES[p] === event.key);
      if (!part) return;
      const { [part]: _, ...rest } = refused;
      refused = rest;
    }
    changed();
  });
}

function save(part: Part, value: unknown, text: string | null) {
  try {
    if (text === null) localStorage.removeItem(NAMES[part]);
    else localStorage.setItem(NAMES[part], text);
    const { [part]: _, ...rest } = refused;
    refused = rest;
  } catch (e) {
    const error = new AiSaveError(e);
    refused = { ...refused, [part]: { value, why: error.message } };
    throw error;
  } finally {
    changed();
  }
}

/** Saves a service's key, or removes it with null or "". Throws AiSaveError
 *  when storage refuses; the key still counts until the page closes. */
export function saveAiKey(
  key: string | null,
  service: AiService = "openrouter",
) {
  const value = key?.trim() || null;
  save(service === "openrouter" ? "key" : "customKey", value, value);
}

/** Saves a change to OpenRouter's model or to Approve and Auto, on top of
 *  what is saved now. Throws AiSaveError when storage refuses; the change
 *  still counts until the page closes. */
export function saveAiSettings(change: Partial<AiSettings>) {
  const settings = readAiSettings({ ...aiState().settings, ...change });
  save("settings", settings, JSON.stringify(settings));
}

/** Saves a change to the service in use, or the other service's address or
 *  model. Throws AiSaveError as saveAiSettings does. */
export function saveAiConnection(change: Partial<AiConnection>) {
  const connection = readAiConnection({ ...aiState().connection, ...change });
  save("connection", connection, JSON.stringify(connection));
}

/** The service in use, as proofreading needs it. */
export function aiInUse(state = aiState()) {
  const { connection, settings } = state;
  if (connection.use === "openrouter")
    return {
      use: connection.use,
      name: "OpenRouter",
      model: settings.model,
      local: false,
      /** Set up enough to send a request. */
      ready: !!state.key,
    };
  const where = aiAddress(connection.address);
  return {
    use: connection.use,
    name: where.ok ? where.host : "the service in Settings → AI",
    model: connection.model,
    local: where.ok && where.local,
    ready: where.ok && !!connection.model,
  };
}
