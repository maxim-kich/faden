// Settings → AI on this device: the writer's AI providers in the order they
// chose, their keys, models and addresses, and the writer's choices, kept in
// localStorage. They are not part of the writing: the workspace, its backups
// (Back up, the desktop app's automatic ones) and exports never hold them,
// so a backup passed on never passes on a key. And the AI provider that
// uses them, with the browser's own fetch.
//
// What is stored, each under its own name, so a tab still running older
// code keeps working beside a newer one:
// - faden.ai.key: the OpenRouter key, as before.
// - faden.ai.settings: {model, edits}: OpenRouter's model and Approve or
//   Auto, as before. Older code saves it with only these two fields.
// - faden.ai.providers: the list, in order: [{id: "openrouter", kind:
//   "openrouter"} | {id, kind: "openai", name, address, model}]. Until the
//   writer changes the list it isn't stored, and is read from what came
//   before it (see aiProvidersBefore).
// - faden.ai.secret.<id>: each provider's key, encrypted (aiSecrets.ts).
// - faden.ai.key, faden.ai.customKey, faden.ai.key.<id>: a key in plain text,
//   as earlier versions kept it, or as kept here in a browser that can't
//   encrypt (then the screen says so). Read; where it can be, encrypted into
//   faden.ai.secret.<id> and removed, the first time this code reads it.
// - faden.ai.provider: the choice of one of two that came first: read, never
//   written again.
import {
  aiProvidersBefore,
  readAiConnection,
  readAiProviders,
  readAiSettings,
  type AiModel,
  type AiProvider,
  type AiProviderEntry,
  type AiSettings,
} from "../core/ai";
import { aiAddress } from "../core/aiAddress";
import { openAiCompatible, type AiAsked } from "../core/openAiCompatible";
import { openRouter, type AiHttp } from "../core/openRouter";
import { canEncrypt, seal, unseal } from "./aiSecrets";

// New names: see tests/kept-names.test.js.
export const AI_KEY_KEY = "faden.ai.key";
export const AI_SETTINGS_KEY = "faden.ai.settings";
export const AI_PROVIDERS_KEY = "faden.ai.providers";
export const AI_KEY_PREFIX = "faden.ai.key.";
export const AI_CONNECTION_KEY = "faden.ai.provider";
export const AI_CUSTOM_KEY_KEY = "faden.ai.customKey";
export const AI_SECRET_PREFIX = "faden.ai.secret.";

/** Where a provider's encrypted key is kept. */
export const secretName = (id: string) => `${AI_SECRET_PREFIX}${id}`;

/** Where a provider's key is kept in plain text, by earlier versions or in
 *  a browser that can't encrypt. */
export const keyName = (id: string) =>
  id === "openrouter"
    ? AI_KEY_KEY
    : id === "custom"
      ? AI_CUSTOM_KEY_KEY
      : `${AI_KEY_PREFIX}${id}`;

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
  /** The providers, in the writer's order. */
  providers: AiProviderEntry[];
  /** Each provider's key as stored, by its id: encrypted, or in plain text
   *  (from earlier versions, or a browser that can't encrypt); null when it
   *  has none. aiKey reads it. */
  keys: Record<string, string | null>;
  /** Providers whose stored key can't be read any more: the key that
   *  encrypted it is gone (site data partly cleared). Enter it again. */
  lost: string[];
  /** This browser can't encrypt keys: they are kept in plain text. */
  plain: boolean;
  /** OpenRouter's model, and Approve or Auto for every provider. */
  settings: AiSettings;
  /** Why what this tab holds isn't saved: a save storage refused, by what
   *  it was ("key" of a provider, "settings" or "providers"). Empty when
   *  what it holds is what is saved. */
  unsaved: {
    what: "key" | "settings" | "providers";
    id?: string;
    why: string;
  }[];
};

// What storage holds is read afresh each time, so a change another tab made
// counts here too, with or without Settings open. A save storage refused is
// kept here instead, by storage name, until the page closes or another tab
// saves its own.
let refused: Record<string, { value: string | null; why: string }> = {};
let last: { raw: string; state: AiState } | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((notify) => notify());

function read(name: string): string | null {
  if (name in refused) return refused[name].value;
  try {
    return localStorage.getItem(name);
  } catch {
    // Unreadable storage: the defaults, and what was typed since.
    return null;
  }
}
function json(raw: string | null) {
  try {
    return JSON.parse(raw ?? "null") as unknown;
  } catch {
    return null;
  }
}

/** The providers, keys and settings now. The same object until one
 *  changes. */
export function aiState(): AiState {
  listen();
  const rawProviders = read(AI_PROVIDERS_KEY);
  const rawBefore = rawProviders === null ? read(AI_CONNECTION_KEY) : null;
  const rawSettings = read(AI_SETTINGS_KEY);
  const providers =
    readAiProviders(json(rawProviders)) ??
    aiProvidersBefore(readAiConnection(json(rawBefore)));
  const keys: Record<string, string | null> = {};
  for (const p of providers)
    keys[p.id] = read(secretName(p.id)) || read(keyName(p.id)) || null;
  // Keys in plain text are encrypted, once, as soon as this code reads
  // them (never at start: this code loads with Settings or a proofread).
  if (
    providers.some((p) => {
      const plain = read(keyName(p.id));
      return plain && !unsealable.has(plain);
    })
  )
    void sealPlain();
  const raw = JSON.stringify([
    rawProviders,
    rawBefore,
    rawSettings,
    keys,
    refused,
    [...lost],
  ]);
  if (last?.raw === raw) return last.state;
  const what = (name: string): AiState["unsaved"][number] => {
    const why = refused[name].why;
    if (name === AI_SETTINGS_KEY) return { what: "settings", why };
    if (name === AI_PROVIDERS_KEY) return { what: "providers", why };
    const id =
      providers.find((p) => keyName(p.id) === name || secretName(p.id) === name)
        ?.id ?? name.slice(name.lastIndexOf(".") + 1);
    return { what: "key", id, why };
  };
  const state: AiState = {
    providers,
    keys,
    lost: providers
      .filter((p) => keys[p.id] && lost.has(keys[p.id]!))
      .map((p) => p.id),
    plain: !canEncrypt(),
    settings: readAiSettings(json(rawSettings)),
    // One for each thing, though a key may be refused under two names.
    unsaved: Object.keys(refused)
      .map(what)
      .filter(
        (u, i, all) =>
          all.findIndex((v) => v.what === u.what && v.id === u.id) === i,
      ),
  };
  last = { raw, state };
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
    else if (event.key.startsWith("faden.ai.")) {
      const { [event.key]: _, ...rest } = refused;
      refused = rest;
    } else return;
    changed();
  });
}

function save(name: string, text: string | null) {
  try {
    if (text === null) localStorage.removeItem(name);
    else localStorage.setItem(name, text);
    const { [name]: _, ...rest } = refused;
    refused = rest;
  } catch (e) {
    const error = new AiSaveError(e);
    refused = { ...refused, [name]: { value: text, why: error.message } };
    throw error;
  } finally {
    changed();
  }
}

/** Saves a provider's key, encrypted, or removes it with null or "".
 *  Rejects with AiSaveError when storage refuses; the key still counts
 *  until the page closes. Where keys can't be encrypted, it is kept in
 *  plain text, as the screen says. */
export async function saveAiKey(key: string | null, id = "openrouter") {
  const value = key?.trim() || null;
  if (!value) {
    // Both copies: a refusal of either is kept (as no key) and reported.
    let refusal: unknown = null;
    for (const name of [keyName(id), secretName(id)])
      try {
        save(name, null);
      } catch (e) {
        refusal = e;
      }
    if (refusal) throw refusal;
    return;
  }
  let sealed: string | null = null;
  if (canEncrypt())
    try {
      sealed = await seal(value);
    } catch {
      // Can't be encrypted after all (no IndexedDB here): plain text.
    }
  if (sealed === null) {
    save(keyName(id), value);
    return;
  }
  save(secretName(id), sealed);
  // The plain copy, from before, goes once the encrypted one is saved.
  remove(keyName(id));
}

/** Removes an entry, without a fuss if storage refuses: it is only a copy. */
function remove(name: string) {
  try {
    localStorage.removeItem(name);
  } catch {
    // Kept: it is read after the encrypted one, which wins.
  }
}

// Stored values found unreadable while the page is open.
const lost = new Set<string>();

/** A provider's key, decrypted; null when it has none, or it can't be read
 *  (then the screen says to enter it again). */
export async function aiKey(id: string): Promise<string | null> {
  const stored = aiState().keys[id];
  if (!stored) return null;
  const key = await unseal(stored);
  if (key === null && !lost.has(stored)) {
    lost.add(stored);
    changed();
  }
  return key;
}

/** Checks that every stored key can still be read, so the screen can say
 *  which can't. Opens the encryption's store: only for Settings → AI. */
export async function aiCheckKeys() {
  await Promise.all(aiState().providers.map((p) => aiKey(p.id)));
}

// Encrypts the keys kept in plain text: whenever this code finds one (also
// one an older tab wrote later), one round at a time. A key that couldn't be
// encrypted isn't tried again while the page is open.
let sealing: Promise<void> | null = null;
const unsealable = new Set<string>();
function sealPlain() {
  if (sealing || !canEncrypt()) return sealing;
  sealing = (async () => {
    // After this function returns, so `sealing` is set and the read below
    // doesn't start it again.
    await Promise.resolve();
    for (const p of aiState().providers) {
      const plain = read(keyName(p.id));
      if (!plain || unsealable.has(plain)) continue;
      try {
        const sealed = await seal(plain);
        // Unless it changed meanwhile.
        if (read(keyName(p.id)) !== plain) continue;
        save(secretName(p.id), sealed);
        remove(keyName(p.id));
      } catch {
        // Stays as it is, and is used as it is.
        unsealable.add(plain);
      }
    }
  })().finally(() => {
    sealing = null;
  });
  return sealing;
}

/** Saves a change to OpenRouter's model or to Approve and Auto, on top of
 *  what is saved now. Throws AiSaveError when storage refuses; the change
 *  still counts until the page closes. */
export function saveAiSettings(change: Partial<AiSettings>) {
  const settings = readAiSettings({ ...aiState().settings, ...change });
  save(AI_SETTINGS_KEY, JSON.stringify(settings));
}

/** Saves the list of providers. Throws AiSaveError as saveAiSettings does. */
export function saveAiProviders(providers: AiProviderEntry[]) {
  save(AI_PROVIDERS_KEY, JSON.stringify(readAiProviders(providers) ?? []));
}

/** Adds a provider at the end and returns its id. OpenRouter only once. */
export function addAiProvider(kind: AiProviderEntry["kind"]): string {
  const { providers } = aiState();
  if (kind === "openrouter") {
    if (!providers.some((p) => p.id === "openrouter"))
      saveAiProviders([...providers, { id: "openrouter", kind }]);
    return "openrouter";
  }
  let id: string;
  do id = Math.random().toString(36).slice(2, 10);
  while (providers.some((p) => p.id === id));
  saveAiProviders([
    ...providers,
    { id, kind, name: "", address: "", model: "" },
  ]);
  return id;
}

/** Saves a change to an OpenAI-compatible provider's name, address or
 *  model. */
export function updateAiProvider(
  id: string,
  change: Partial<{ name: string; address: string; model: string }>,
) {
  saveAiProviders(
    aiState().providers.map((p) =>
      p.id === id && p.kind === "openai" ? { ...p, ...change } : p,
    ),
  );
}

/** Moves a provider to `to` in the list (0 is first). */
export function moveAiProvider(id: string, to: number) {
  const list = [...aiState().providers];
  const from = list.findIndex((p) => p.id === id);
  if (from < 0) return;
  const [moved] = list.splice(from, 1);
  list.splice(Math.max(0, Math.min(to, list.length)), 0, moved);
  saveAiProviders(list);
}

/** Removes a provider, and its key from this device. */
export function removeAiProvider(id: string) {
  saveAiProviders(aiState().providers.filter((p) => p.id !== id));
  void saveAiKey(null, id).catch(() => {});
}

/** A provider as a writer reads it: its name, the model asked, whether it
 *  is set up enough to send a request, and whether it is a server on this
 *  computer. */
export function aiDescribe(entry: AiProviderEntry, state = aiState()) {
  if (entry.kind === "openrouter")
    return {
      id: entry.id,
      name: "OpenRouter",
      model: state.settings.model,
      local: false,
      ready: !!state.keys[entry.id] && !state.lost.includes(entry.id),
    };
  const where = aiAddress(entry.address);
  return {
    id: entry.id,
    name: entry.name.trim() || (where.ok ? where.host : "OpenAI-compatible"),
    model: entry.model,
    local: where.ok && where.local,
    ready: where.ok && !!entry.model,
  };
}

/** The provider that proofreads: the first one set up, in the writer's
 *  order. Not set up: the first in the list, or none. */
export function aiInUse(state = aiState()) {
  const all = state.providers.map((p) => aiDescribe(p, state));
  return (
    all.find((p) => p.ready) ??
    all[0] ?? {
      id: "",
      name: "the AI provider in Settings → AI",
      model: "",
      local: false,
      ready: false,
    }
  );
}

/** The next provider set up after `id` in the list (or before it), to
 *  offer when `id` failed; null when there is none. */
export function aiNextAfter(id: string, state = aiState()) {
  const all = state.providers.map((p) => aiDescribe(p, state));
  const at = all.findIndex((p) => p.id === id);
  return (
    [...all.slice(at + 1), ...all.slice(0, Math.max(at, 0))].find(
      (p) => p.ready && p.id !== id,
    ) ?? null
  );
}

const http: AiHttp = (url, init) => fetch(url, { ...init, cache: "no-store" });

// What worked for each model of an OpenAI-compatible provider, by address,
// while the page is open.
const asked = new Map<string, Map<string, AiAsked>>();

/** The provider `id` (the one in use when not given), with its address,
 *  key and model as they are now, together: a proofread asks the same
 *  provider with the same key from its first request to its last, and a
 *  change meanwhile counts from the next proofread on, so a key never goes
 *  to an address it wasn't set up with. Nothing is sent until something
 *  asks it. */
export function aiProvider(id = aiInUse().id): AiProvider {
  const state = aiState();
  const entry = state.providers.find((p) => p.id === id);
  // Decrypted once, now: the same key for every request of this provider.
  const key = entry ? aiKey(id) : Promise.resolve(null);
  if (!entry || entry.kind === "openrouter") {
    const model = state.settings.model;
    return openRouter({
      http,
      key: () => key,
      model: () => model,
    });
  }
  const where = aiAddress(entry.address);
  const memory = asked.get(where.ok ? where.base : "") ?? new Map();
  if (where.ok) asked.set(where.base, memory);
  return openAiCompatible({
    http,
    address: entry.address,
    name: entry.name,
    key: () => key,
    model: () => entry.model,
    origin: typeof location === "object" ? location.origin : undefined,
    memory,
  });
}

// Each list of models once while the page is open, by provider, address
// and key: OpenRouter's is large. A failed one is asked again next time.
const lists = new Map<string, Promise<AiModel[]>>();

/** The models provider `id` offers, for the list in Settings → AI. Sends no
 *  writing. Fails with an AiError. */
export function aiModels(id: string, fresh = false) {
  const state = aiState();
  const entry = state.providers.find((p) => p.id === id);
  const which =
    !entry || entry.kind === "openrouter"
      ? "openrouter"
      : `${entry.address}\n${state.keys[id] ?? ""}`;
  if (fresh) lists.delete(which);
  let list = lists.get(which);
  if (!list) {
    list = aiProvider(id).models!();
    lists.set(which, list);
    list.catch(() => lists.get(which) === list && lists.delete(which));
  }
  return list;
}
