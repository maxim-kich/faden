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
  },
) => Promise<{
  status: number;
  text(): Promise<string>;
  /** For Retry-After. */
  headers?: { get(name: string): string | null };
}>;

const NAME = "OpenRouter";

export function openRouter({
  http,
  key,
  model,
}: {
  http: AiHttp;
  /** Read at each request, so a changed key counts at once. */
  key: () => string | null;
  model: () => string;
}): AiProvider {
  const send = async (
    path: string,
    init: { method: "GET" | "POST"; body?: string; signal?: AbortSignal },
  ) => {
    const secret = key()?.trim();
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
      });
      status = response.status;
      retryAfter = secondsOf(response.headers?.get("Retry-After") ?? null);
      text = await response.text();
    } catch {
      // fetch fails without a status when the network is gone, the address
      // can't be reached or the request was stopped.
      throw new AiError(init.signal?.aborted ? "aborted" : "offline");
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
              );
        }
      }
      return answer;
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
function errorOf(
  status: number,
  body: unknown,
): [AiErrorKind, string, number] | null {
  const error = (
    body as { error?: { code?: unknown; message?: unknown } } | null
  )?.error;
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
function secondsOf(value: string | null) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds);
  const at = Date.parse(value);
  return Number.isNaN(at)
    ? null
    : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}
