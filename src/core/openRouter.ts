// OpenRouter as an AiProvider: what to send and how to read the answer.
// The request itself is made by the function platform code passes in
// (src/platform/ai.ts gives it `fetch`), so this file runs in unit tests with
// a fake one. https://openrouter.ai/docs/api-reference/overview
import {
  AiError,
  aiErrorText,
  withoutKey,
  type AiErrorKind,
  type AiKeyCheck,
  type AiModel,
  type AiProvider,
  type AiReply,
  type AiRequest,
} from "./ai";

export const OPENROUTER_API = "https://openrouter.ai/api/v1";

/** The part of `fetch` this needs. */
export type AiHttp = (
  url: string,
  init: {
    method: "GET" | "POST";
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    /** "error": a redirect fails the request instead of being followed,
     *  so the key never goes to another address. */
    redirect?: "error";
  },
) => Promise<{
  status: number;
  text(): Promise<string>;
  /** For Retry-After. */
  headers?: { get(name: string): string | null };
}>;

export function openRouter({
  http,
  key,
  model,
  name,
}: {
  http: AiHttp;
  /** Read at each request. Platform code gives the key as it was when the
   *  provider was made (src/platform/ai.ts). */
  key: () => string | null | Promise<string | null>;
  model: () => string;
  /** The writer's own name for this OpenRouter key, when they gave one: in
   *  messages, as plain text. */
  name?: string;
}): AiProvider {
  const NAME = name?.trim() || "OpenRouter";
  const send = async (
    path: string,
    init: { method: "GET" | "POST"; body?: string; signal?: AbortSignal },
  ) => {
    const secret = (await key())?.trim();
    if (!secret) throw new AiError("no-key", aiErrorText("no-key", NAME));
    // A header can't carry it, so fetch would fail before sending: a
    // typographic dash or quote pasted with the key, or a space inside it.
    if (!/^[\x21-\x7e]+$/.test(secret))
      throw new AiError(
        "key-refused",
        "The key in Settings → AI has a character no key has, such as a space, a dash or quote from a word processor. Copy it again from OpenRouter.",
      );
    if (init.signal?.aborted) throw new AiError("aborted");
    let status: number;
    let text: string;
    let retryAfter: number | null = null;
    try {
      const response = await http(`${OPENROUTER_API}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${secret}`,
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          // How OpenRouter names the app in the writer's own activity list.
          "X-Title": "Faden",
        },
        ...(init.body ? { body: init.body } : {}),
        ...(init.signal ? { signal: init.signal } : {}),
        // The key and the text go to OpenRouter's address only.
        redirect: "error",
      });
      status = response.status;
      retryAfter = secondsOf(response.headers?.get("Retry-After") ?? null);
      text = await response.text();
    } catch {
      // fetch fails without a status when the network is gone, the address
      // can't be reached or the request was stopped.
      throw init.signal?.aborted
        ? new AiError("aborted")
        : new AiError("offline", aiErrorText("offline", NAME));
    }
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON: judged by its status alone.
    }
    const failure = errorOf(status, body);
    if (failure) {
      const [kind, detail, code] = failure;
      throw new AiError(
        kind,
        kind === "other" && detail
          ? `${aiErrorText(kind, NAME)} It said: ${withoutKey(detail, secret)}`
          : aiErrorText(kind, NAME),
        {
          // Too many requests, a time-out, or a provider that is down.
          retryable: kind === "rate-limit" || code === 408 || code >= 500,
          retryAfter,
        },
      );
    }
    return body;
  };

  // Models that refused to be asked not to think, while this provider
  // lives: they aren't asked again, so each request is made once.
  const mustThink = new Set<string>();

  return {
    name: NAME,
    async complete({
      messages,
      schema,
      signal,
      maxTokens,
      reasoning,
    }: AiRequest) {
      const asked = model();
      const request = (think: boolean) =>
        send("/chat/completions", {
          method: "POST",
          signal,
          body: JSON.stringify({
            model: asked,
            messages,
            ...(maxTokens ? { max_tokens: maxTokens } : {}),
            ...(think ? {} : { reasoning: { enabled: false } }),
            ...(schema
              ? {
                  response_format: {
                    type: "json_schema",
                    json_schema: {
                      name: schema.name,
                      strict: true,
                      schema: schema.schema,
                    },
                  },
                }
              : {}),
            provider: {
              // Only providers that don't keep or train on what they are sent.
              data_collection: "deny",
              // Only providers that can follow the schema.
              ...(schema ? { require_parameters: true } : {}),
            },
          }),
        });
      let body: unknown;
      const askNotToThink = reasoning === false && !mustThink.has(asked);
      try {
        body = await request(!askNotToThink);
      } catch (e) {
        // Some models always think and refuse to be asked not to; models
        // that can't think have no provider for the setting at all. Either
        // way: ask again without it, and don't ask this model again.
        if (
          askNotToThink &&
          e instanceof AiError &&
          e.kind === "other" &&
          ((/reasoning/i.test(e.message) &&
            /mandatory|cannot be disabled|required/i.test(e.message)) ||
            /no endpoints found that can handle the requested parameters/i.test(
              e.message,
            ))
        ) {
          mustThink.add(asked);
          body = await request(true);
        } else throw e;
      }
      const reply = body as {
        model?: unknown;
        choices?: {
          message?: { content?: unknown };
          finish_reason?: unknown;
          native_finish_reason?: unknown;
        }[];
      } | null;
      const choice = reply?.choices?.[0];
      const content = choice?.message?.content;
      const finishReason =
        typeof choice?.finish_reason === "string" ? choice.finish_reason : null;
      const cutOff =
        finishReason === "length" ||
        /max_tokens|length/i.test(String(choice?.native_finish_reason ?? ""));
      // Cut off before any text came: the piece is too long for the room
      // left (it is halved), not this provider failing.
      if (typeof content !== "string" && cutOff)
        throw new AiError("cut-off", aiErrorText("cut-off", NAME));
      if (typeof content !== "string")
        throw new AiError(
          "other",
          `${aiErrorText("other", NAME)} The reply was empty.`,
        );
      const answer: AiReply = {
        text: content,
        model: typeof reply?.model === "string" ? reply.model : asked,
        finishReason,
        cutOff,
      };
      if (schema) {
        try {
          answer.data = JSON.parse(content);
        } catch {
          throw cutOff
            ? new AiError("cut-off", aiErrorText("cut-off", NAME))
            : new AiError(
                "other",
                `${aiErrorText("other", NAME)} The reply couldn’t be read.`,
                { unreadable: true },
              );
        }
      }
      return answer;
    },
    // The public list, without the key: only models with a provider that
    // can follow a reply's shape, as proofreading asks for one.
    async models(signal?: AbortSignal): Promise<AiModel[]> {
      let status: number;
      let text: string;
      try {
        const response = await http(
          `${OPENROUTER_API}/models?supported_parameters=structured_outputs`,
          {
            method: "GET",
            headers: {},
            ...(signal ? { signal } : {}),
            redirect: "error",
          },
        );
        status = response.status;
        text = await response.text();
      } catch {
        throw signal?.aborted
          ? new AiError("aborted")
          : new AiError("offline", aiErrorText("offline", NAME));
      }
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        // Judged by its status alone.
      }
      const failure = errorOf(status, body);
      if (failure) throw new AiError(failure[0], aiErrorText(failure[0], NAME));
      return modelsOf(body, (item) => {
        const out = (item.architecture as { output_modalities?: unknown })
          ?.output_modalities;
        const id = String(item.id);
        // A batch variant answers hours later, not while the writer waits.
        return (
          !id.endsWith(":batch") &&
          (!Array.isArray(out) || out.includes("text"))
        );
      });
    },
    async checkKey(signal?: AbortSignal): Promise<AiKeyCheck> {
      const body = (await send("/key", { method: "GET", signal })) as {
        data?: { limit_remaining?: unknown };
      } | null;
      const left = body?.data?.limit_remaining;
      return {
        creditLeft:
          typeof left === "number" && Number.isFinite(left) ? left : null,
      };
    },
  };
}

/** A failed answer's kind and the provider's own words, or null when it
 *  succeeded. OpenRouter can also fail inside a 200 answer, with `error`. */
export function errorOf(
  status: number,
  body: unknown,
): [AiErrorKind, string, number] | null {
  const raw = (body as { error?: unknown } | null)?.error;
  // Some servers put the message itself there: {"error": "…"}.
  const error = (typeof raw === "string" ? { message: raw } : raw) as
    { code?: unknown; message?: unknown } | null | undefined;
  const code = typeof error?.code === "number" ? error.code : status;
  const message = typeof error?.message === "string" ? error.message : "";
  if (!error && status >= 200 && status < 300) return null;
  if (code === 401) return ["key-refused", message, code];
  if (code === 402) return ["no-credit", message, code];
  if (code === 429) return ["rate-limit", message, code];
  // 404 also says that no provider of a known model takes this request
  // ("No endpoints found…"): its own words say why.
  if (
    (code === 404 && !/no endpoints/i.test(message)) ||
    (code === 400 &&
      /not a valid model|model.*(not found|does not exist)/i.test(message))
  )
    return ["model-not-found", message, code];
  return ["other", message || `status ${status}`, code];
}

/** Retry-After as seconds: a number of seconds, or a date. */
export function secondsOf(value: string | null) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds);
  const at = Date.parse(value);
  return Number.isNaN(at)
    ? null
    : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

/** The models in a list in the OpenAI shape (`{data: [{id, name?}]}`), in
 *  order of their names, each once. `keep` leaves some out. */
export function modelsOf(
  body: unknown,
  keep: (item: Record<string, unknown>) => boolean = () => true,
): AiModel[] {
  const list =
    (body as { data?: unknown; models?: unknown } | null)?.data ??
    (body as { models?: unknown } | null)?.models;
  if (!Array.isArray(list)) return [];
  const seen = new Map<string, AiModel>();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const { id, name } = item as Record<string, unknown>;
    if (typeof id !== "string" || !id.trim() || seen.has(id.trim())) continue;
    if (!keep(item as Record<string, unknown>)) continue;
    seen.set(id.trim(), {
      id: id.trim(),
      ...(typeof name === "string" && name.trim() && name.trim() !== id.trim()
        ? { name: name.trim() }
        : {}),
    });
  }
  return [...seen.values()].sort((a, b) =>
    (a.name ?? a.id).localeCompare(b.name ?? b.id),
  );
}
