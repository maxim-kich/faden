// Another service as an AiProvider: any that speaks the OpenAI chat API
// ("OpenAI-compatible"), elsewhere or on the writer's own computer. Such
// services differ in what they accept, so a request starts with the most
// exact way to ask for a reply's shape and steps down only when the service
// refuses it:
//   1. a JSON schema it must follow (`response_format: json_schema`),
//   2. any JSON object (`response_format: json_object`), the schema in words,
//   3. no `response_format` at all, the schema in words,
// and `max_tokens` becomes `max_completion_tokens` when the service asks for
// that. What worked is remembered per model in `memory`, so later requests
// go straight to it. Each request makes at most MAX_TRIES, and every reply,
// however it was asked for, goes through the engine's same checks.
// It sends only what every such service knows: no OpenRouter fields.
import {
  AiError,
  aiErrorText,
  withoutKey,
  type AiKeyCheck,
  type AiMessage,
  type AiModel,
  type AiProvider,
  type AiReply,
  type AiRequest,
} from "./ai";
import { aiAddress } from "./aiAddress";
import { errorOf, modelsOf, secondsOf, type AiHttp } from "./openRouter";

/** How a model was last asked successfully: the reply's shape (0 a schema,
 *  1 a JSON object, 2 words only) and the name of the token limit. */
export type AiAsked = {
  form: 0 | 1 | 2;
  tokens: "max_tokens" | "max_completion_tokens";
};

/** The most requests one `complete` makes: the first, then one step down
 *  for each of the two reply shapes left and the other token limit's name. */
export const MAX_TRIES = 4;

export function openAiCompatible({
  http,
  address,
  key,
  model,
  origin,
  memory = new Map(),
}: {
  http: AiHttp;
  /** As the writer typed it; read once, so requests never move elsewhere. */
  address: string;
  /** Read at each request; empty or null sends no key (a local server). */
  key: () => string | null;
  model: () => string;
  /** This app's own address, as a server must allow it (CORS). */
  origin?: string;
  /** What worked, by model, shared by the providers of this page. */
  memory?: Map<string, AiAsked>;
}): AiProvider {
  const where = aiAddress(address);
  const name = where.ok ? where.host : "the service in Settings → AI";

  const unreachable = () => {
    if (!where.ok) return aiErrorText("offline", name);
    return where.local
      ? `Couldn’t reach the server at ${where.host}. Check that it is running and that it accepts requests from ${
          origin ? `this app (${origin})` : "this app"
        }. Some browsers don’t let a web page reach a server on this computer; then use another browser or the desktop app.`
      : `Couldn’t reach ${where.host}. Check the address and your internet connection. If both are right, the service may not accept requests from a browser.`;
  };

  const send = async (
    path: string,
    init: { method: "GET" | "POST"; body?: string; signal?: AbortSignal },
  ): Promise<{ status: number; body: unknown; message: string }> => {
    if (!where.ok) throw new AiError("other", where.reason);
    const secret = key()?.trim() || null;
    if (secret && !/^[\x21-\x7e]+$/.test(secret))
      throw new AiError(
        "key-refused",
        "The key in Settings → AI has a character no key has, such as a space, a dash or quote from a word processor. Copy it again.",
      );
    if (init.signal?.aborted) throw new AiError("aborted");
    let status: number;
    let text: string;
    let retryAfter: number | null = null;
    try {
      const response = await http(`${where.base}${path}`, {
        method: init.method,
        headers: {
          ...(secret ? { Authorization: `Bearer ${secret}` } : {}),
          ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
        ...(init.body ? { body: init.body } : {}),
        ...(init.signal ? { signal: init.signal } : {}),
        redirect: "error",
      });
      status = response.status;
      retryAfter = secondsOf(response.headers?.get("Retry-After") ?? null);
      text = await response.text();
    } catch {
      // No status: no network, an address that can't be reached, a
      // service that refuses a page's requests (CORS) or redirects, or a
      // request that was stopped. The browser doesn't say which.
      if (init.signal?.aborted) throw new AiError("aborted");
      throw new AiError("offline", unreachable());
    }
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON: judged by its status alone.
    }
    const failure = errorOf(status, body);
    if (!failure) return { status, body, message: "" };
    const [kind, detail, code] = failure;
    const said = withoutKey(detail, secret).slice(0, 300);
    const error = new Refused(
      kind === "key-refused" && !secret ? "no-key" : kind,
      kind === "key-refused" && !secret
        ? `${name} needs a key. Add it in Settings → AI.`
        : kind === "other" && said
          ? `${aiErrorText(kind, name)} It said: ${said}`
          : aiErrorText(kind, name),
      {
        retryable: kind === "rate-limit" || code === 408 || code >= 500,
        retryAfter,
      },
    );
    // A request the service refused as it was put: worth asking otherwise.
    if (kind === "other" && (code === 400 || code === 422))
      error.asAsked = said || `status ${code}`;
    throw error;
  };

  return {
    name,
    async complete({ messages, schema, signal, maxTokens }: AiRequest) {
      const asked = model().trim();
      if (!asked)
        throw new AiError(
          "model-not-found",
          `There is no model for ${name} in Settings → AI.`,
        );
      const remembered = memory.get(asked);
      let how: AiAsked = remembered
        ? { ...remembered }
        : { form: schema ? 0 : 2, tokens: "max_tokens" };
      if (!schema) how.form = 2;
      let body: unknown;
      for (let tries = 1; ; tries++) {
        try {
          ({ body } = await send("/chat/completions", {
            method: "POST",
            signal,
            body: JSON.stringify({
              model: asked,
              messages:
                schema && how.form > 0
                  ? inWords(messages, schema.schema)
                  : messages,
              ...(maxTokens ? { [how.tokens]: maxTokens } : {}),
              ...(schema && how.form === 0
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
                : schema && how.form === 1
                  ? { response_format: { type: "json_object" } }
                  : {}),
            }),
          }));
          break;
        } catch (e) {
          const refused = e instanceof Refused ? e.asAsked : null;
          if (!refused || tries >= MAX_TRIES) throw e;
          // Asked for the other name of the token limit, or refused it.
          if (
            maxTokens &&
            how.tokens === "max_tokens" &&
            /max_completion_tokens|max_tokens/i.test(refused)
          )
            how = { ...how, tokens: "max_completion_tokens" };
          else if (schema && how.form < 2)
            how = { ...how, form: (how.form + 1) as 1 | 2 };
          else throw e;
        }
      }
      memory.set(asked, how);
      const reply = body as {
        model?: unknown;
        choices?: {
          message?: { content?: unknown };
          finish_reason?: unknown;
        }[];
      } | null;
      const choice = reply?.choices?.[0];
      const content = choice?.message?.content;
      const finishReason =
        typeof choice?.finish_reason === "string" ? choice.finish_reason : null;
      const cutOff = finishReason === "length";
      if (typeof content !== "string")
        throw new AiError(
          "other",
          `${aiErrorText("other", name)} The reply was empty.`,
        );
      const answer: AiReply = {
        text: content,
        model: typeof reply?.model === "string" ? reply.model : asked,
        finishReason,
        cutOff,
      };
      if (schema) {
        const data = jsonIn(content);
        if (data === undefined)
          throw cutOff
            ? new AiError("cut-off", aiErrorText("cut-off", name))
            : new AiError(
                "other",
                `${aiErrorText("other", name)} The reply couldn’t be read. The model may not be able to answer in the form proofreading needs; try another.`,
              );
        answer.data = data;
      }
      return answer;
    },
    // No such service says how much a key may spend: the list of models
    // answers whether it takes the key.
    async checkKey(signal?: AbortSignal): Promise<AiKeyCheck> {
      await send("/models", { method: "GET", signal });
      return { creditLeft: null };
    },
    async models(signal?: AbortSignal): Promise<AiModel[]> {
      const { body } = await send("/models", { method: "GET", signal });
      return modelsOf(body);
    },
  };
}

/** A failure, and the service's words when it refused the request as it
 *  was put (400 or 422), which another way of asking may get past. */
class Refused extends AiError {
  asAsked: string | null = null;
}

/** The messages with the reply's shape added in words to the instructions,
 *  for a service that can't be given a schema. */
function inWords(messages: AiMessage[], schema: Record<string, unknown>) {
  const rule = `Reply with one JSON object only, with no other text before or after it and no code fence. It must follow this JSON Schema:\n${JSON.stringify(schema)}`;
  const [first, ...rest] = messages;
  return first?.role === "system"
    ? [{ ...first, content: `${first.content}\n\n${rule}` }, ...rest]
    : [{ role: "system" as const, content: rule }, ...messages];
}

/** The JSON object in a reply: all of it, or inside a code fence, or from
 *  its first `{` to its last `}`. Undefined when there is none. */
export function jsonIn(text: string): unknown {
  const tries = [text.trim()];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced) tries.push(fenced[1].trim());
  const from = text.indexOf("{");
  const to = text.lastIndexOf("}");
  if (from >= 0 && to > from) tries.push(text.slice(from, to + 1));
  for (const candidate of tries) {
    try {
      const value: unknown = JSON.parse(candidate);
      if (value && typeof value === "object" && !Array.isArray(value))
        return value;
    } catch {
      // The next way.
    }
  }
  return undefined;
}
