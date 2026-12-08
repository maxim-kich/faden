// The one way Faden asks an AI model for something: every provider is an
// AiProvider, so proofreading (and whatever comes after it) never knows which
// provider answers. No React, no screen, no platform: a provider gets the
// function that makes the request from platform code (src/platform/ai.ts).

/** One message of a conversation with the model. */
export type AiMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

/** A JSON Schema the reply must follow, for structured output. */
export type AiSchema = {
  /** A short name for the shape, in letters, digits, `_` and `-`. */
  name: string;
  schema: Record<string, unknown>;
};

export type AiRequest = {
  messages: AiMessage[];
  /** When given, the reply is JSON in this shape, read into `data`. */
  schema?: AiSchema;
  /** Stops the request; it then fails with the kind "aborted". */
  signal?: AbortSignal;
  /** At most this many tokens in the reply. */
  maxTokens?: number;
  /** false: ask the model not to think before it answers, where it can
   *  help it. Thinking counts against `maxTokens`, takes time and costs
   *  money, and a task like proofreading doesn't need it. */
  reasoning?: false;
};

export type AiReply = {
  /** The reply as the model wrote it. */
  text: string;
  /** The reply read as JSON, when the request had a schema. */
  data?: unknown;
  /** The model that answered, as the provider names it. */
  model: string;
  /** Why the model stopped, as the provider says it ("stop", "length"…),
   *  or null when it doesn't say. */
  finishReason: string | null;
  /** The reply stopped at `maxTokens` or the model's own limit, so it is
   *  incomplete. A request with a schema fails with "cut-off" instead. */
  cutOff: boolean;
};

/** What a key check found. */
export type AiKeyCheck = {
  /** The credit this key may still spend, in US dollars, when it has a
   *  limit; null when it has none or the provider doesn't say. */
  creditLeft: number | null;
};

/** A model the provider offers, for the list in Settings → AI. */
export type AiModel = {
  /** As the provider names it in a request. */
  id: string;
  /** As a writer reads it, when the provider says. */
  name?: string;
};

export interface AiProvider {
  /** The provider's name as a writer reads it: who receives the text. */
  readonly name: string;
  /** Its id in Settings → AI, when it has one: a kept proofread goes on
   *  with the same provider after a reload. */
  readonly id?: string;
  /** Where its requests go, as one string (address and model): a kept
   *  proofread goes on only while this is what it was. */
  readonly target?: string;
  /** Milliseconds one request may take, when the provider needs other
   *  than the engine's own limit (several providers one after another). */
  readonly timeout?: number;
  /** Asks the model. Fails with an AiError. */
  complete(request: AiRequest): Promise<AiReply>;
  /** Asks the provider whether the key is valid. Fails with an AiError. */
  checkKey(signal?: AbortSignal): Promise<AiKeyCheck>;
  /** The models it offers that can answer in a given shape, as far as it
   *  says. Sends no writing. Fails with an AiError. */
  models?(signal?: AbortSignal): Promise<AiModel[]>;
}

export type AiErrorKind =
  | "no-key"
  | "key-refused"
  | "no-credit"
  | "rate-limit"
  | "offline"
  | "model-not-found"
  | "aborted"
  /** The reply stopped at the token limit before its JSON was complete:
   *  ask again with less text or more tokens. */
  | "cut-off"
  | "other";

/** Why a request to the provider failed. Its message is in a writer's words
 *  and never holds the key. */
export class AiError extends Error {
  readonly kind: AiErrorKind;
  /** Whether the same request may work if it is sent again later: too many
   *  requests, no network, a provider that is down or timed out. */
  readonly retryable: boolean;
  /** Seconds to wait before trying again, when the provider says. */
  readonly retryAfter: number | null;
  /** The provider refused the request as it was put, and the next try asks
   *  it another way: not the provider failing. */
  readonly stepDown: boolean;
  /** The reply came but couldn't be read: another model is the way out. */
  readonly unreadable: boolean;
  constructor(
    kind: AiErrorKind,
    message = aiErrorText(kind),
    {
      retryable = kind === "rate-limit" || kind === "offline",
      retryAfter = null,
      stepDown = false,
      unreadable = false,
    }: {
      retryable?: boolean;
      retryAfter?: number | null;
      stepDown?: boolean;
      unreadable?: boolean;
    } = {},
  ) {
    super(message);
    this.name = "AiError";
    this.kind = kind;
    this.retryable = retryable;
    this.retryAfter = retryAfter;
    this.stepDown = stepDown;
    this.unreadable = unreadable;
  }
}

/** A failure's message for the writer, by its kind, naming the provider
 *  that failed; without one, in words that fit any. */
export function aiErrorText(kind: AiErrorKind, provider?: string) {
  const who = provider ?? "the AI provider";
  const Who = provider ?? "The AI provider";
  switch (kind) {
    case "no-key":
      return provider
        ? `There is no ${provider} key in Settings → AI.`
        : "AI proofreading isn’t set up in Settings → AI.";
    case "key-refused":
      return `${Who} didn’t accept the key in Settings → AI.`;
    case "no-credit":
      return provider
        ? `The ${provider} account is out of credit. Add credit at ${provider}.`
        : "The AI provider’s account is out of credit.";
    case "rate-limit":
      return `${Who} is getting too many requests. Try again in a minute.`;
    case "offline":
      return `Couldn’t reach ${who}. Check your internet connection.`;
    case "model-not-found":
      return `${Who} doesn’t know the model set in Settings → AI.`;
    case "aborted":
      return "Stopped.";
    case "cut-off":
      return `The reply from ${who} was cut off before it was complete.`;
    case "other":
      return `${Who} couldn’t answer.`;
  }
}

/** Removes the key from text that came back from the provider, in case it
 *  ever quotes it. */
export function withoutKey(text: string, key: string | null | undefined) {
  return key ? text.split(key).join("…") : text;
}

// Settings → AI. They belong to this device, not to the writing: they are
// never part of a workspace, a backup or an export.

/** Approve: each edit waits for the writer. Auto: the AI makes the edits. */
export type AiEdits = "approve" | "auto";

export type AiSettings = {
  /** The model asked, as the provider names it. */
  model: string;
  edits: AiEdits;
};

/** Small, fast and cheap, follows a schema, and reads many languages:
 *  in a test on real writing in several languages it found more mistakes
 *  than Claude Haiku 5.5, as accurately, for less. */
export const DEFAULT_AI_MODEL = "google/gemma-4-26b-a4b-it";

export const defaultAiSettings = (): AiSettings => ({
  model: DEFAULT_AI_MODEL,
  edits: "approve",
});

/** Settings as stored, with anything missing or unknown at its default. */
export function readAiSettings(value: unknown): AiSettings {
  const fallback = defaultAiSettings();
  if (!value || typeof value !== "object") return fallback;
  const { model, edits } = value as Record<string, unknown>;
  return {
    model:
      typeof model === "string" && model.trim() ? model.trim() : fallback.model,
    edits: edits === "auto" || edits === "approve" ? edits : fallback.edits,
  };
}

/** Which service answers: OpenRouter, or another service that speaks the
 *  OpenAI API ("OpenAI-compatible"), elsewhere or on this computer. */
export type AiService = "openrouter" | "custom";

/** The service in use, and the other service's address and model as the
 *  writer typed them. OpenRouter's key and model are kept where they were
 *  before there was a choice (AiSettings and its own key). */
export type AiConnection = {
  use: AiService;
  address: string;
  model: string;
};

export const defaultAiConnection = (): AiConnection => ({
  use: "openrouter",
  address: "",
  model: "",
});

/** The connection as stored, with anything missing or unknown at its
 *  default. */
export function readAiConnection(value: unknown): AiConnection {
  const fallback = defaultAiConnection();
  if (!value || typeof value !== "object") return fallback;
  const { use, address, model } = value as Record<string, unknown>;
  return {
    use: use === "custom" || use === "openrouter" ? use : fallback.use,
    address: typeof address === "string" ? address.trim() : fallback.address,
    model: typeof model === "string" ? model.trim() : fallback.model,
  };
}

/** One provider in Settings → AI's list, each with its own key. OpenRouter
 *  may be there several times (several keys); the first one, id
 *  "openrouter", keeps its key and model where they were before there was a
 *  list (its own key, and AiSettings), the others their own `model`. Each
 *  may have the writer's own name for it. An OpenAI-compatible one has its
 *  own name, address and model. */
export type AiProviderEntry =
  | {
      id: string;
      kind: "openrouter";
      name?: string;
      model?: string;
      /** Connected once with its key now (Settings → AI shows its model). */
      checked?: true;
    }
  | {
      id: string;
      kind: "openai";
      name: string;
      address: string;
      model: string;
      checked?: true;
    };

const OPENROUTER_ENTRY: AiProviderEntry = {
  id: "openrouter",
  kind: "openrouter",
};

/** The list as stored, in order, each provider once; null when nothing
 *  readable is stored. Ids are letters, digits, `_` and `-`. */
export function readAiProviders(value: unknown): AiProviderEntry[] | null {
  if (!Array.isArray(value)) return null;
  const list: AiProviderEntry[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const { id, kind, name, address, model, checked } = item as Record<
      string,
      unknown
    >;
    const once = checked === true ? { checked: true as const } : {};
    if (typeof id !== "string" || !/^[\w-]{1,40}$/.test(id) || seen.has(id))
      continue;
    if (kind === "openrouter")
      list.push({
        id,
        kind,
        ...(typeof name === "string" && name.trim()
          ? { name: name.slice(0, 80) }
          : {}),
        ...(id !== "openrouter" && typeof model === "string" && model.trim()
          ? { model: model.trim() }
          : {}),
        ...once,
      });
    else if (kind === "openai" && id !== "openrouter")
      list.push({
        id,
        kind,
        name: typeof name === "string" ? name.slice(0, 80) : "",
        address: typeof address === "string" ? address.trim() : "",
        model: typeof model === "string" ? model.trim() : "",
        ...once,
      });
    else continue;
    seen.add(id);
  }
  return list;
}

/** The list before one was stored: from the choice of one of two that came
 *  first (AiConnection), or OpenRouter alone. The other service keeps the
 *  id "custom", whose key is where it was. */
export function aiProvidersBefore(connection: AiConnection): AiProviderEntry[] {
  if (!connection.address) return [OPENROUTER_ENTRY];
  const custom: AiProviderEntry = {
    id: "custom",
    kind: "openai",
    name: "",
    address: connection.address,
    model: connection.model,
  };
  return connection.use === "custom"
    ? [custom, OPENROUTER_ENTRY]
    : [OPENROUTER_ENTRY, custom];
}
