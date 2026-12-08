// Another service as an AiProvider: any that speaks the OpenAI chat API
// ("OpenAI-compatible"), elsewhere or on the writer's own computer. Such
// services differ in what they accept, so a model is first asked in the most
// exact way for a reply's shape, and in a simpler way only after the service
// refused that:
//   1. a JSON schema it must follow (`response_format: json_schema`),
//   2. any JSON object (`response_format: json_object`), the schema in words,
//   3. no `response_format` at all, the schema in words,
// and the token limit is named `max_completion_tokens` when the service
// refuses `max_tokens`, then left out when it refuses that too. Each call
// to `complete` makes one request: a refusal fails as worth trying again at
// once, and the next request (the engine's retry, within its own cap) goes
// the simpler way. What worked is remembered per model in `memory`.
// A reply that doesn't have the schema's required fields counts as
// unreadable, never as an empty answer. It sends only what every such
// service knows: no OpenRouter fields.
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

/** How a model is asked: the reply's shape (0 a schema, 1 a JSON object,
 *  2 words only) and the name of the token limit, or none. */
export type AiAsked = {
  form: 0 | 1 | 2;
  tokens: "max_tokens" | "max_completion_tokens" | null;
};

export function openAiCompatible({
  http,
  address,
  name: label,
  key,
  model,
  origin,
  memory = new Map(),
}: {
  http: AiHttp;
  /** As the writer typed it; read once, so requests never move elsewhere. */
  address: string;
  /** The writer's own name for it, shown as plain text; its host when
   *  there is none. */
  name?: string;
  /** Empty or null sends no key (a local server). Platform code gives
   *  the key set up with `address`. */
  key: () => string | null | Promise<string | null>;
  model: () => string;
  /** This app's own address, as a server must allow it (CORS). */
  origin?: string;
  /** What worked, by model, shared by the providers of this page. */
  memory?: Map<string, AiAsked>;
}): AiProvider {
  const where = aiAddress(address);
  const name =
    label?.trim() || (where.ok ? where.host : "the provider in Settings → AI");

  const unreachable = () => {
    if (!where.ok) return aiErrorText("offline", name);
    return where.local
      ? `Couldn’t reach the server at ${where.host}. Check that it is running and that it allows requests from web pages (often a setting called CORS)${
          origin ? `, such as this app at ${origin}` : ""
        }. Some browsers don’t let a web page reach a server on this computer; then use another browser or the desktop app.`
      : `Couldn’t reach ${name}. Check the address and your internet connection. If both are right, the provider may not accept requests from a browser.`;
  };

  const send = async (
    path: string,
    init: { method: "GET" | "POST"; body?: string; signal?: AbortSignal },
  ): Promise<{ status: number; body: unknown; message: string }> => {
    if (!where.ok) throw new AiError("other", where.reason);
    const secret = (await key())?.trim() || null;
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
    error.status = status;
    // A request the service refused as it was put: worth asking otherwise.
    if (kind === "other" && (code === 400 || code === 422))
      error.asAsked = said || `status ${code}`;
    throw error;
  };

  const unreadable = () =>
    new AiError(
      "other",
      `${aiErrorText("other", name)} The reply couldn’t be read. The model may not be able to answer in the form proofreading needs; try another.`,
      { unreadable: true },
    );

  const models = async (signal?: AbortSignal): Promise<AiModel[]> => {
    try {
      const { body } = await send("/models", { method: "GET", signal });
      return modelsOf(body);
    } catch (e) {
      if (e instanceof Refused && [404, 405, 501].includes(e.status)) return [];
      throw e;
    }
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
      const how: AiAsked = memory.get(asked) ?? {
        form: 0,
        tokens: "max_tokens",
      };
      let body: unknown;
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
            ...(maxTokens && how.tokens ? { [how.tokens]: maxTokens } : {}),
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
      } catch (e) {
        if (!(e instanceof Refused) || !e.asAsked) throw e;
        const refused = e.asAsked;
        // The token limit's name, if the refusal names it; else the
        // reply's shape. Only from the way this request was asked, so two
        // requests refused at once step down once.
        const next: AiAsked | null =
          maxTokens &&
          how.tokens &&
          /max_completion_tokens|max_tokens/i.test(refused)
            ? {
                ...how,
                tokens:
                  how.tokens === "max_tokens" ? "max_completion_tokens" : null,
              }
            : schema && how.form < 2
              ? { ...how, form: (how.form + 1) as 1 | 2 }
              : null;
        if (!next) throw e;
        const now = memory.get(asked);
        if (!now || (now.form === how.form && now.tokens === how.tokens))
          memory.set(asked, next);
        throw new AiError("other", e.message, {
          retryable: true,
          retryAfter: 0,
          stepDown: true,
        });
      }
      if (!memory.has(asked)) memory.set(asked, how);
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
      // Cut off before any text came: the piece is too long for the room
      // left (it is halved), not this provider failing.
      if (typeof content !== "string" && cutOff)
        throw new AiError("cut-off", aiErrorText("cut-off", name));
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
        // Cut off, only a reply that reads whole counts: a part of it may
        // look like a smaller object.
        const data = cutOff ? whole(content) : jsonIn(content);
        if (data === undefined)
          throw cutOff
            ? new AiError("cut-off", aiErrorText("cut-off", name))
            : unreadable();
        if (!fits(data, schema.schema)) throw unreadable();
        answer.data = data;
      }
      return answer;
    },
    // No such service says how much a key may spend: asking for the list of
    // models answers whether the address answers and takes the key. A
    // service that has no list (404, 405, 501) still answered: then there
    // is no list, and a model is typed.
    async checkKey(signal?: AbortSignal): Promise<AiKeyCheck> {
      await models(signal);
      return { creditLeft: null };
    },
    models,
  };
}

/** A failure, and the service's words when it refused the request as it
 *  was put (400 or 422), which another way of asking may get past. */
class Refused extends AiError {
  asAsked: string | null = null;
  status = 0;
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

/** The reply as JSON, when all of it is one object (in a code fence or
 *  not); else undefined. */
function whole(text: string): unknown {
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(text.trim());
  try {
    const value: unknown = JSON.parse(fenced ? fenced[1] : text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `data` has every field the schema requires at its top, each of
 *  the type it names: so a reply in another shape (the request echoed, a
 *  list of something else) isn't read as one that found nothing. */
export function fits(data: unknown, schema: Record<string, unknown>) {
  const required = Array.isArray(schema.required) ? schema.required : [];
  const properties = (schema.properties ?? {}) as Record<
    string,
    { type?: unknown }
  >;
  const record = data as Record<string, unknown>;
  return required.every((field) => {
    if (typeof field !== "string" || !(field in record)) return false;
    const value = record[field];
    switch (properties[field]?.type) {
      case "array":
        return Array.isArray(value);
      case "object":
        return !!value && typeof value === "object" && !Array.isArray(value);
      case "string":
        return typeof value === "string";
      case "number":
      case "integer":
        return typeof value === "number";
      case "boolean":
        return typeof value === "boolean";
      default:
        return true;
    }
  });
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
