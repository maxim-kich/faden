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
import { AiError, DEFAULT_AI_MODEL, type AiErrorKind } from "../core/ai";
import { canEncrypt, isOldSeal, isSealed, seal, unseal } from "./aiSecrets";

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
  constructor(cause: unknown, why?: string) {
    super(
      why ??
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
  /** Why a provider last failed in a proofread, by id (and the next took
   *  over, or none was left), while the page is open. */
  failed: Record<string, { kind: AiErrorKind; message: string }>;
  /** Providers whose key is in fact kept in plain text (the screen says
   *  so): from a browser that can't encrypt, or from before and not yet
   *  encrypted. */
  plainKeys: string[];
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
  // Keys in plain text (and ones encrypted the old way) are encrypted as
  // soon as this code reads them (never at start: this code loads with
  // Settings or a proofread); plain ones no provider in the list has are
  // removed.
  if (
    plainNames().some((name) => !unsealable.has(read(name) ?? "")) ||
    Object.values(keys).some((k) => k && isOldSeal(k))
  )
    void sealPlain();
  const raw = JSON.stringify([
    rawProviders,
    rawBefore,
    rawSettings,
    keys,
    refused,
    [...lost],
    failedLast,
    // Models' names learnt since (aiModelName): rows show them.
    version,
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
    failed: failedLast,
    plainKeys: providers
      .filter((p) => keys[p.id] && !isSealed(keys[p.id]!))
      .map((p) => p.id),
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
      // A key another tab saved, under either name (encrypted or not),
      // is that provider's key now: a refused save of it here no longer
      // counts.
      const id = event.key.startsWith(AI_SECRET_PREFIX)
        ? event.key.slice(AI_SECRET_PREFIX.length)
        : event.key === AI_KEY_KEY
          ? "openrouter"
          : event.key === AI_CUSTOM_KEY_KEY
            ? "custom"
            : event.key.startsWith(AI_KEY_PREFIX)
              ? event.key.slice(AI_KEY_PREFIX.length)
              : null;
      const names = id ? [keyName(id), secretName(id)] : [event.key];
      refused = Object.fromEntries(
        Object.entries(refused).filter(([name]) => !names.includes(name)),
      );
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
    try {
      aiMarkChecked(id, false);
    } catch {
      // A refused save of the list is said as one.
    }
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
  // A browser that can't encrypt (WebCrypto or IndexedDB missing, turned
  // off or refusing) keeps the key in plain text, and the screen says so
  // for each key kept that way.
  let sealed: string | null = null;
  if (canEncrypt())
    try {
      sealed = await seal(value, id);
    } catch {
      // As below: plain text, said on the screen.
    }
  if (sealed === null) {
    save(keyName(id), value);
    remove(secretName(id));
    return;
  }
  save(secretName(id), sealed);
  // The plain copy, from before, goes once the encrypted one is saved.
  remove(keyName(id));
}

/** Stores an entry the writer didn't just save (a key encrypted on the
 *  way): true when stored, false when storage refused, without saying so. */
function quietly(name: string, text: string) {
  try {
    localStorage.setItem(name, text);
    changed();
    return true;
  } catch {
    return false;
  }
}

/** Removes an entry, without a fuss if storage refuses: it is only a copy. */
function remove(name: string) {
  try {
    localStorage.removeItem(name);
  } catch {
    // Kept: it is read after the encrypted one, which wins.
  }
}

// Counts lists of models' names learnt: rows show them anew.
let version = 0;

// Stored values found unreadable while the page is open.
const lost = new Set<string>();

/** A provider's key, decrypted; null when it has none. Fails with an
 *  AiError ("no-key") when one is saved but can't be read any more (then
 *  the screen says to enter it again): nothing is sent without it. */
export async function aiKey(id: string): Promise<string | null> {
  const stored = aiState().keys[id];
  if (!stored) return null;
  const key = await unseal(stored, id);
  if (key !== null) return key;
  if (!lost.has(stored)) {
    lost.add(stored);
    changed();
  }
  const entry = aiState().providers.find((p) => p.id === id);
  throw new AiError(
    "no-key",
    `The saved key for ${
      entry ? aiDescribe(entry).name : "this provider"
    } can’t be read any more. Enter it again in Settings → AI.`,
  );
}

/** Checks that every stored key can still be read, so the screen can say
 *  which can't. Opens the encryption's store: only for Settings → AI. */
export async function aiCheckKeys() {
  await Promise.all(
    aiState().providers.map((p) => aiKey(p.id).catch(() => null)),
  );
}

/** Every name a key may be kept under in plain text: by earlier versions,
 *  by a tab still running them, or in a browser that can't encrypt. */
function plainNames() {
  const names: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (
        name &&
        (name === AI_KEY_KEY ||
          name === AI_CUSTOM_KEY_KEY ||
          name.startsWith(AI_KEY_PREFIX))
      )
        names.push(name);
    }
  } catch {
    // Unreadable storage: nothing to do.
  }
  return names;
}

// Encrypts the keys kept in plain text (and ones encrypted the old way):
// whenever this code finds one (also one an older tab wrote later), one
// round at a time. A plain key no provider in the list has is removed. One
// that couldn't be encrypted isn't tried again while the page is open, and
// is used as it is.
let sealing: Promise<void> | null = null;
const unsealable = new Set<string>();
function sealPlain() {
  if (sealing || !canEncrypt()) return sealing;
  sealing = (async () => {
    // After this function returns, so `sealing` is set and the read below
    // doesn't start it again.
    await Promise.resolve();
    const { providers } = aiState();
    for (const name of plainNames()) {
      const plain = read(name);
      if (!plain || unsealable.has(plain)) continue;
      const owner = providers.find((p) => keyName(p.id) === name);
      if (!owner) {
        remove(name);
        continue;
      }
      try {
        const sealed = await seal(plain, owner.id);
        // Unless it changed meanwhile.
        if (read(name) !== plain) continue;
        // Only once the encrypted copy is stored; if storage refuses it,
        // the plain one stays and is used, and nothing is reported as
        // unsaved: the writer didn't save anything just now.
        if (quietly(secretName(owner.id), sealed)) remove(name);
        else unsealable.add(plain);
      } catch {
        unsealable.add(plain);
      }
    }
    // Encrypted the old way (preview builds): stored again with its id.
    for (const p of providers) {
      const stored = read(secretName(p.id));
      if (!stored || !isOldSeal(stored) || unsealable.has(stored)) continue;
      try {
        const key = await unseal(stored, p.id);
        if (key === null) {
          unsealable.add(stored);
          continue;
        }
        const sealed = await seal(key, p.id);
        if (read(secretName(p.id)) === stored)
          quietly(secretName(p.id), sealed);
      } catch {
        unsealable.add(stored);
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
  // The first OpenRouter takes the id it had before there was a list.
  if (kind === "openrouter" && !providers.some((p) => p.id === "openrouter")) {
    saveAiProviders([...providers, { id: "openrouter", kind }]);
    return "openrouter";
  }
  let id: string;
  do id = Math.random().toString(36).slice(2, 10);
  while (providers.some((p) => p.id === id));
  if (kind === "openrouter") {
    // Another OpenRouter key: a name that tells it apart, "OpenRouter 2".
    const names = new Set(providers.map((p) => aiDescribe(p).name));
    let n = 2;
    while (names.has(`OpenRouter ${n}`)) n++;
    saveAiProviders([...providers, { id, kind, name: `OpenRouter ${n}` }]);
    return id;
  }
  saveAiProviders([
    ...providers,
    { id, kind, name: "", address: "", model: "" },
  ]);
  return id;
}

/** Saves a change to a provider's name, address (OpenAI-compatible) or
 *  model. The first OpenRouter's model is kept in AiSettings, as before. */
export function updateAiProvider(
  id: string,
  change: Partial<{ name: string; address: string; model: string }>,
) {
  if (id === "openrouter" && change.model !== undefined) {
    saveAiSettings({ model: change.model });
    const { model: _, ...rest } = change;
    change = rest;
    if (!Object.keys(change).length) return;
  }
  const before = aiState().providers.find((p) => p.id === id);
  // Another service (scheme, host or port) at the new address: its key
  // goes first, so the new address is never stored with the old key (a
  // proofread starting meanwhile can't pair them); the writer enters the
  // right one. A change of path keeps it. (Removing a key is written at
  // once, before saveAiKey's promise.)
  if (
    before?.kind === "openai" &&
    change.address !== undefined &&
    originOf(before.address) !== originOf(change.address)
  ) {
    if (aiState().keys[id]) void saveAiKey(null, id).catch(() => {});
    else aiMarkChecked(id, false);
  }
  saveAiProviders(
    aiState().providers.map((p) => {
      if (p.id !== id) return p;
      if (p.kind === "openai") return { ...p, ...change };
      const { address: _, ...own } = change;
      return { ...p, ...own };
    }),
  );
}

/** Where an address sends, without its path: scheme, host and port. */
function originOf(address: string) {
  const where = aiAddress(address);
  return where.ok ? new URL(where.base).origin : address.trim();
}

/** Notes that a provider connected with its key now (`true`), or that it
 *  no longer counts as connected: its key removed, or its address moved
 *  to another service. Settings → AI shows its model only once it has. */
export function aiMarkChecked(id: string, on: boolean) {
  const { providers } = aiState();
  const entry = providers.find((p) => p.id === id);
  if (!entry || !!entry.checked === on) return;
  saveAiProviders(
    providers.map((p) => {
      if (p.id !== id) return p;
      if (on) return { ...p, checked: true as const };
      const { checked: _, ...rest } = p;
      return rest as AiProviderEntry;
    }),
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

/** The names every key on this device is stored under: encrypted, or in
 *  plain text (also one no provider in the list has any more). */
function keyNames() {
  const names = plainNames();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (name?.startsWith(AI_SECRET_PREFIX)) names.push(name);
    }
  } catch {
    // Unreadable storage: none.
  }
  return names;
}

/** Whether this device keeps any provider's key (also one this tab holds
 *  because storage refused to save it). */
export function aiHasKeys() {
  return keyNames().length > 0 || Object.values(aiState().keys).some(Boolean);
}

/** Removes every provider's key from this device, for AI proofreading
 *  turned off. The providers, their addresses and models stay. Throws
 *  AiSaveError when storage refuses to remove one. */
export function forgetAiKeys() {
  let refusal: unknown = null;
  for (const p of aiState().providers)
    try {
      aiMarkChecked(p.id, false);
    } catch {
      // Only whether it was checked: the key is what counts.
    }
  const names = new Set(keyNames());
  for (const p of aiState().providers)
    if (aiState().keys[p.id]) {
      names.add(keyName(p.id));
      names.add(secretName(p.id));
    }
  for (const name of names)
    try {
      save(name, null);
    } catch (e) {
      refusal = e;
    }
  if (refusal) throw refusal;
}

/** A provider as a writer reads it: its name, the model asked, whether it
 *  is set up enough to send a request, and whether it is a server on this
 *  computer. */
export function aiDescribe(entry: AiProviderEntry, state = aiState()) {
  if (entry.kind === "openrouter")
    return {
      id: entry.id,
      name: entry.name?.trim() || "OpenRouter",
      model: openRouterModel(entry, state),
      local: false,
      ready: !!state.keys[entry.id] && !state.lost.includes(entry.id),
    };
  const where = aiAddress(entry.address);
  return {
    id: entry.id,
    name: entry.name.trim() || (where.ok ? where.host : "OpenAI-compatible"),
    model: entry.model,
    local: where.ok && where.local,
    // A saved key that can't be read any more: not set up, so nothing is
    // sent without it.
    ready: where.ok && !!entry.model && !state.lost.includes(entry.id),
  };
}

/** An OpenRouter entry's model: the first one's in AiSettings, as before
 *  there was a list; another's its own, or the default. */
function openRouterModel(
  entry: AiProviderEntry & { kind: "openrouter" },
  state: AiState,
) {
  return entry.id === "openrouter"
    ? state.settings.model
    : entry.model || DEFAULT_AI_MODEL;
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
  // A key that can't be read fails each request before anything is sent.
  const key = entry ? aiKey(id) : Promise.resolve(null);
  key.catch(() => {});
  if (!entry || entry.kind === "openrouter") {
    const model = entry ? openRouterModel(entry, state) : state.settings.model;
    return {
      ...openRouter({
        http,
        key: () => key,
        model: () => model,
        name: entry?.name,
      }),
      ...(entry ? { id, target: `openrouter\n${model}` } : {}),
    };
  }
  const where = aiAddress(entry.address);
  const memory = asked.get(where.ok ? where.base : "") ?? new Map();
  if (where.ok) asked.set(where.base, memory);
  return {
    ...openAiCompatible({
      http,
      address: entry.address,
      name: entry.name,
      key: () => key,
      model: () => entry.model,
      origin: typeof location === "object" ? location.origin : undefined,
      memory,
    }),
    id,
    target: `${entry.address}\n${entry.model}`,
  };
}

/** Tries that a failure worth trying again (busy, no network, a server's
 *  trouble, too slow) gets on one provider before the next takes over: as
 *  many as the engine gives a piece (RETRIES in src/core/proofread.ts). */
const TRIES_BEFORE_NEXT = 2;
/** How long one request to one provider may take before it counts as too
 *  slow: as long as the engine gives a request (REQUEST_SECONDS). */
const PER_PROVIDER_MS = 60_000;
/** After this long without an answer, a running proofread says it is
 *  taking longer than usual. */
const SLOW_MS = 15_000;

// Why a provider last failed in a proofread, by id, while the page is open:
// its row in Settings → AI says so. Gone when it answers again.
let failedLast: Record<string, { kind: AiErrorKind; message: string }> = {};
const markFailed = (id: string, error: AiError | null) => {
  const { [id]: was, ...rest } = failedLast;
  if (!error && !was) return;
  failedLast = error
    ? { ...rest, [id]: { kind: error.kind, message: error.message } }
    : rest;
  changed();
};
/** Why each provider last failed in a proofread, by id. */
export const aiFailures = () => failedLast;

/** The providers set up, in the writer's order, as one: a request goes to
 *  the first; when it fails in a way the next one could do better (a key
 *  refused or missing, no credit, a model it doesn't have, no answer, or a
 *  failure worth trying again that the tries didn't get past), the same
 *  request goes to the next one, and every later request of this proofread
 *  stays with that one: never back. Not on: a stop, a reply cut off (the
 *  text's own length), or a request the provider asked for another way.
 *  Each provider is made once, now, with its key, address and model as
 *  they are now. A request makes at most one request to each provider in
 *  the list. */
export function aiChain({
  perProvider = PER_PROVIDER_MS,
  slowAfter = SLOW_MS,
}: {
  /** Tests give shorter times. */
  perProvider?: number;
  slowAfter?: number;
} = {}) {
  const state = aiState();
  // The order as it is at the start, and where each OpenAI-compatible one
  // sends: a change to the list counts from the next proofread on.
  const order = state.providers.map((p) => ({
    id: p.id,
    address: p.kind === "openai" ? p.address : null,
    ready: aiDescribe(p, state).ready,
    hadKey: !!state.keys[p.id],
  }));
  type Link = {
    at: number;
    about: ReturnType<typeof aiDescribe>;
    provider: AiProvider;
    /** Its key as stored when it was made. */
    stored: string | null;
  };
  /** Whether the provider at `at` may still be asked now, by what is
   *  stored now: still in the list, at the same address, set up, and with
   *  a key if it had one at the start. */
  const usable = (at: number) => {
    const now = aiState();
    const was = order[at];
    const entry = now.providers.find((p) => p.id === was.id);
    if (!entry) return null;
    if (entry.kind === "openai" && entry.address !== was.address) return null;
    if (was.hadKey && !now.keys[entry.id]) return null;
    const about = aiDescribe(entry, now);
    return about.ready ? { entry, about, now } : null;
  };
  // A provider is made when it is first asked, from what is stored then:
  // never one removed since, one whose address changed, or one whose key
  // is gone; with the key as it is stored now.
  const make = (from: number): Link | null => {
    for (let at = from; at < order.length; at++) {
      if (!order[at].ready) continue;
      const ok = usable(at);
      if (!ok) continue;
      return {
        at,
        about: ok.about,
        provider: aiProvider(ok.entry.id),
        stored: ok.now.keys[ok.entry.id] ?? null,
      };
    }
    return null;
  };
  let link = make(0);
  const first = link;
  let streak = 0;
  // Who is told of a move, or of a request out longer than usual.
  const watchers = new Set<() => void>();
  const tell = () => watchers.forEach((watch) => watch());
  let slow = 0;
  const chain: AiProvider & {
    /** The provider that answers now; null with none set up. */
    finisher(): { id: string; name: string } | null;
    /** Whether it is no longer the first one. */
    moved(): boolean;
    /** Whether a request has been out longer than usual (SLOW_MS). */
    slow(): boolean;
    /** Calls `watch` on a move, or when `slow` changes. */
    onChange(watch: () => void): () => void;
  } = {
    get name() {
      return link?.about.name ?? "the AI provider";
    },
    get id() {
      return link?.about.id;
    },
    get target() {
      return link?.provider.target;
    },
    // The engine's limit for one request (src/core/proofread.ts): room for
    // each provider set up to take its own full time, one after another.
    timeout:
      Math.max(1, order.filter((o) => o.ready).length) * perProvider + 5_000,
    async complete(request) {
      for (;;) {
        // Before every request, the provider about to be asked is checked
        // against what is stored now: one removed, moved to another
        // address or without its key since is passed over like one that
        // failed; a key changed since is taken as it is now.
        while (link) {
          const ok = usable(link.at);
          if (!ok) {
            markFailed(link.about.id, null);
            link = make(link.at + 1);
            streak = 0;
            continue;
          }
          if ((ok.now.keys[link.about.id] ?? null) !== link.stored)
            link = make(link.at);
          break;
        }
        const mine = link;
        if (!mine) throw new AiError("no-key");
        // Its own deadline for each provider: one too slow is a failure
        // here, tried again and then passed on, and the next has as long.
        const own = new AbortController();
        const stop = () => own.abort();
        request.signal?.addEventListener("abort", stop);
        if (request.signal?.aborted) own.abort();
        let late = false;
        const timer = setTimeout(() => {
          late = true;
          own.abort();
        }, perProvider);
        let longer = false;
        const slowTimer = setTimeout(() => {
          longer = true;
          slow++;
          tell();
        }, slowAfter);
        try {
          const reply = await mine.provider.complete({
            ...request,
            signal: own.signal,
          });
          if (mine.at === link?.at) streak = 0;
          markFailed(mine.about.id, null);
          return reply;
        } catch (caught) {
          const e =
            late && !request.signal?.aborted
              ? new AiError(
                  "other",
                  `${mine.about.name} took too long to answer.`,
                  { retryable: true },
                )
              : caught;
          if (
            !(e instanceof AiError) ||
            request.signal?.aborted ||
            e.kind === "aborted" ||
            e.kind === "cut-off" ||
            e.stepDown
          )
            throw e;
          // Another request moved on to a later provider meanwhile: this
          // one goes to that one. (The same provider made anew, for a key
          // changed meanwhile, is not a move: its failure counts as its
          // own, and nothing is sent again for it.)
          if (link && mine.at !== link.at) continue;
          // Several failures in a row on this provider (from any pieces),
          // one no retry mends, or no answer at all in its time while
          // another is set up: on to the next.
          const next = late || !e.retryable ? make(mine.at + 1) : null;
          const over =
            !e.retryable || (late && !!next) || ++streak > TRIES_BEFORE_NEXT;
          if (!over) throw e;
          markFailed(mine.about.id, e);
          const then = next ?? make(mine.at + 1);
          if (!then) throw e;
          link = then;
          streak = 0;
          tell();
        } finally {
          clearTimeout(timer);
          clearTimeout(slowTimer);
          if (longer) {
            slow--;
            tell();
          }
          request.signal?.removeEventListener("abort", stop);
        }
      }
    },
    checkKey: (signal) =>
      link
        ? link.provider.checkKey(signal)
        : Promise.reject(new AiError("no-key")),
    finisher: () =>
      link ? { id: link.about.id, name: link.about.name } : null,
    moved: () => !!link && !!first && link.at !== first.at,
    slow: () => slow > 0,
    onChange: (watch) => {
      watchers.add(watch);
      return () => void watchers.delete(watch);
    },
  };
  return chain;
}

// Models' names as each list gives them, by list (listOf), while the page
// is open: two servers may name the same id differently.
const names = new Map<string, Map<string, string>>();

/** Which list a provider's models come from: OpenRouter's one, or each
 *  other service's own, by address and key. */
function listOf(id: string, state = aiState()) {
  const entry = state.providers.find((p) => p.id === id);
  return !entry || entry.kind === "openrouter"
    ? "openrouter"
    : `${entry.address}\n${state.keys[id] ?? ""}`;
}

/** A model as a writer reads it: its name from provider `id`'s list,
 *  fetched already ("Claude Haiku 5.5"), else its id. The provider's own
 *  prefix ("Anthropic: ") is left out, as the row says the provider. */
export const aiModelName = (id: string, model: string) =>
  names
    .get(listOf(id))
    ?.get(model)
    ?.replace(/^[^:]{1,40}:\s*/, "") ?? model;

/** Clears a provider's failure in a proofread: it answered Connect. */
export const aiForgetFailure = (id: string) => markFailed(id, null);

// Each list of models once while the page is open, by provider, address
// and key: OpenRouter's is large. A failed one is asked again next time.
const lists = new Map<string, Promise<AiModel[]>>();

/** The models provider `id` offers, for the list in Settings → AI. Sends no
 *  writing. Fails with an AiError. */
export function aiModels(id: string, fresh = false) {
  const which = listOf(id);
  if (fresh) lists.delete(which);
  let list = lists.get(which);
  if (!list) {
    list = aiProvider(id).models!();
    void list.then(
      (models) => {
        const named = new Map<string, string>();
        for (const m of models) if (m.name) named.set(m.id, m.name);
        names.set(which, named);
        version++;
        changed();
      },
      () => {},
    );
    lists.set(which, list);
    list.catch(() => lists.get(which) === list && lists.delete(which));
  }
  return list;
}
