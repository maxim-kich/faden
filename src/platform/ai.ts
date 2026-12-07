// The AI provider set up in Settings → AI, with the browser's own fetch,
// and the lists of models. What is stored for it is in aiSettings.ts, which
// the proofread button beside a selection uses on its own, without these.
import type { AiModel, AiProvider, AiService } from "../core/ai";
import { aiAddress } from "../core/aiAddress";
import { openAiCompatible, type AiAsked } from "../core/openAiCompatible";
import { openRouter, type AiHttp } from "../core/openRouter";
import { aiState } from "./aiSettings";

export * from "./aiSettings";

const http: AiHttp = (url, init) => fetch(url, { ...init, cache: "no-store" });

// What worked for each model of the other service, while the page is open.
const asked = new Map<string, Map<string, AiAsked>>();

/** The provider for a service (the one in use when not given), with the
 *  address, key and model as they are now, together: a proofread asks the
 *  same service with the same key from its first request to its last, and
 *  a key or address changed meanwhile counts from the next proofread on, so
 *  a key never goes to an address it wasn't set up with. Nothing is sent
 *  until something asks it. */
export function aiProvider(service = aiState().connection.use): AiProvider {
  const { key, customKey, settings, connection } = aiState();
  if (service === "openrouter")
    return openRouter({ http, key: () => key, model: () => settings.model });
  const where = aiAddress(connection.address);
  const memory = asked.get(where.ok ? where.base : "") ?? new Map();
  if (where.ok) asked.set(where.base, memory);
  return openAiCompatible({
    http,
    address: connection.address,
    key: () => customKey,
    model: () => connection.model,
    origin: typeof location === "object" ? location.origin : undefined,
    memory,
  });
}

// Each list of models once while the page is open, by service and address:
// OpenRouter's is large. A failed one is asked again next time.
const lists = new Map<string, Promise<AiModel[]>>();

/** The models a service offers, for the list in Settings → AI. Sends no
 *  writing. Fails with an AiError. */
export function aiModels(service: AiService, fresh = false) {
  const { connection, customKey } = aiState();
  const id =
    service === "openrouter"
      ? "openrouter"
      : `${connection.address}\n${customKey ?? ""}`;
  if (fresh) lists.delete(id);
  let list = lists.get(id);
  if (!list) {
    list = aiProvider(service).models!();
    lists.set(id, list);
    list.catch(() => lists.get(id) === list && lists.delete(id));
  }
  return list;
}
