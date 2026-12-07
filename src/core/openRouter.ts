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
) => Promise<{ status: number; text(): Promise<string> }>;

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
    if (init.signal?.aborted) throw new AiError("aborted");
    let status: number;
    let text: string;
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
      const [kind, detail] = failure;
      throw new AiError(
        kind,
        kind === "other" && detail
          ? `${aiErrorText(kind, NAME)} It said: ${withoutKey(detail, secret)}`
          : aiErrorText(kind, NAME),
      );
    }
    return body;
  };

  return {
    name: NAME,
    async complete({ messages, schema, signal, maxTokens }: AiRequest) {
      const asked = model();
      const body = await send("/chat/completions", {
        method: "POST",
        signal,
        body: JSON.stringify({
          model: asked,
          messages,
          ...(maxTokens ? { max_tokens: maxTokens } : {}),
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
      const reply = body as {
        model?: unknown;
        choices?: { message?: { content?: unknown } }[];
      } | null;
      const content = reply?.choices?.[0]?.message?.content;
      if (typeof content !== "string")
        throw new AiError(
          "other",
          `${aiErrorText("other", NAME)} The reply was empty.`,
        );
      const answer: AiReply = {
        text: content,
        model: typeof reply?.model === "string" ? reply.model : asked,
      };
      if (schema) {
        try {
          answer.data = JSON.parse(content);
        } catch {
          throw new AiError(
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
function errorOf(status: number, body: unknown): [AiErrorKind, string] | null {
  const error = (
    body as { error?: { code?: unknown; message?: unknown } } | null
  )?.error;
  const code = typeof error?.code === "number" ? error.code : status;
  const message = typeof error?.message === "string" ? error.message : "";
  if (!error && status >= 200 && status < 300) return null;
  if (code === 401) return ["key-refused", message];
  if (code === 402) return ["no-credit", message];
  if (code === 429) return ["rate-limit", message];
  // 404 also says that no provider of a known model takes this request
  // ("No endpoints found…"): its own words say why.
  if (
    (code === 404 && !/no endpoints/i.test(message)) ||
    (code === 400 &&
      /not a valid model|model.*(not found|does not exist)/i.test(message))
  )
    return ["model-not-found", message];
  return ["other", message || `status ${status}`];
}
