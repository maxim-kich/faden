// When the first provider fails, the next one in the writer's order takes
// over (aiChain in src/platform/ai.ts); several OpenRouter keys side by
// side. A fake fetch answers per address and key; a fake localStorage holds
// the settings. Node has no IndexedDB, so keys are kept in plain text here
// (tests/ai-secrets.test.js encrypts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const S = await loadTs("platform/ai.ts");
const P = await loadTs("core/proofread.ts");

class FakeStorage {
  items = new Map();
  get length() {
    return this.items.size;
  }
  key(i) {
    return [...this.items.keys()][i] ?? null;
  }
  getItem(key) {
    return this.items.has(key) ? this.items.get(key) : null;
  }
  setItem(key, value) {
    this.items.set(key, String(value));
  }
  removeItem(key) {
    this.items.delete(key);
  }
}

const FIXES = '{"fixes":[]}';
const ok = (content = FIXES) => ({
  status: 200,
  text: async () =>
    JSON.stringify({
      choices: [{ message: { content }, finish_reason: "stop" }],
    }),
});
const failing = (status, message) => ({
  status,
  headers: new Headers(),
  text: async () => JSON.stringify({ error: { code: status, message } }),
});

/** Two OpenAI-compatible providers, A then B, each with a model; `answer`
 *  gives each request's answer by host. */
function setUp(answer) {
  globalThis.localStorage = new FakeStorage();
  S.saveAiProviders([
    {
      id: "a",
      kind: "openai",
      name: "A",
      address: "https://a.example/v1",
      model: "m",
    },
    {
      id: "b",
      kind: "openai",
      name: "B",
      address: "https://b.example/v1",
      model: "m",
    },
  ]);
  const sent = [];
  globalThis.fetch = async (url, init) => {
    const host = new URL(url).host;
    sent.push({ host, auth: init.headers.Authorization });
    return answer(host, sent.length);
  };
  return sent;
}
function tearDown() {
  delete globalThis.fetch;
  delete globalThis.localStorage;
}
const ASK = { messages: [{ role: "user", content: "Teh" }] };

test("the first refuses its key: the same request goes to the next, and the rest of the proofread stays there", async () => {
  const sent = setUp((host) =>
    host === "a.example" ? failing(401, "Invalid API key") : ok(),
  );
  try {
    const chain = S.aiChain();
    assert.equal(chain.name, "A");
    assert.equal(chain.moved(), false);
    await chain.complete(ASK);
    assert.deepEqual(
      sent.map((r) => r.host),
      ["a.example", "b.example"],
    );
    assert.equal(chain.moved(), true);
    assert.deepEqual(chain.finisher(), { id: "b", name: "B" });
    assert.equal(chain.name, "B");
    // Never back: the next request goes straight to B.
    await chain.complete(ASK);
    assert.deepEqual(
      sent.map((r) => r.host),
      ["a.example", "b.example", "b.example"],
    );
    // A's row in Settings → AI says why it failed.
    // (401 without a key: it needs one.)
    assert.equal(S.aiState().failed.a.kind, "no-key");
    assert.equal(S.aiState().failed.b, undefined);
  } finally {
    tearDown();
  }
});

test("both fail: the last failure is the proofread's; each provider is asked once per request", async () => {
  const sent = setUp((host) =>
    host === "a.example"
      ? failing(402, "Insufficient credits")
      : failing(401, "Invalid API key"),
  );
  try {
    const chain = S.aiChain();
    await assert.rejects(chain.complete(ASK), (e) => e.kind === "no-key");
    assert.deepEqual(
      sent.map((r) => r.host),
      ["a.example", "b.example"],
    );
    assert.equal(S.aiState().failed.a.kind, "no-credit");
    assert.equal(S.aiState().failed.b.kind, "no-key");
  } finally {
    tearDown();
  }
});

test("Stop during the first doesn't start the next", async () => {
  const controller = new AbortController();
  const sent = setUp(async () => {
    controller.abort();
    throw new DOMException("Aborted", "AbortError");
  });
  try {
    const chain = S.aiChain();
    await assert.rejects(
      chain.complete({ ...ASK, signal: controller.signal }),
      (e) => e.kind === "aborted",
    );
    assert.deepEqual(
      sent.map((r) => r.host),
      ["a.example"],
    );
    assert.equal(chain.moved(), false);
  } finally {
    tearDown();
  }
});

test("a failure worth trying again moves on only after the tries a piece gets; a request asked another way never does", async () => {
  let refused = 0;
  const sent = setUp((host) => {
    if (host === "b.example") return ok();
    // A: busy.
    refused++;
    return failing(429, "Rate limited");
  });
  try {
    const chain = S.aiChain();
    // As the engine retries: two failures stay with A...
    await assert.rejects(chain.complete(ASK), (e) => e.kind === "rate-limit");
    await assert.rejects(chain.complete(ASK), (e) => e.kind === "rate-limit");
    assert.equal(chain.moved(), false);
    // ...the third passes the request on.
    await chain.complete(ASK);
    assert.equal(chain.moved(), true);
    assert.equal(refused, 3);
    assert.deepEqual(
      sent.map((r) => r.host),
      ["a.example", "a.example", "a.example", "b.example"],
    );
  } finally {
    tearDown();
  }
  // A service that asks for the reply another way is not failing.
  const steps = setUp((host, n) =>
    host === "a.example" && n === 1
      ? failing(400, "response_format is not supported")
      : ok(),
  );
  try {
    const chain = S.aiChain();
    const schema = { name: "x", schema: { type: "object" } };
    await assert.rejects(
      chain.complete({ ...ASK, schema }),
      (e) => e.stepDown === true,
    );
    await chain.complete({ ...ASK, schema });
    assert.equal(chain.moved(), false);
    assert.deepEqual(
      steps.map((r) => r.host),
      ["a.example", "a.example"],
    );
  } finally {
    tearDown();
  }
});

test("through the engine: the first's failure doesn't fail the proofread, and the requests stay within the cap and the number of providers", async () => {
  const sent = setUp((host) =>
    host === "a.example" ? failing(401, "Invalid API key") : ok(),
  );
  try {
    const chain = S.aiChain();
    const result = await P.proofread(chain, "Teh cat sat.", {
      wait: async () => {},
    });
    assert.equal(result.failures.length, 0);
    assert.ok(result.answered > 0);
    // A once (then never again), B for the rest.
    assert.equal(sent.filter((r) => r.host === "a.example").length, 1);
    const pieces = P.proofreadPieces(P.proofreadBlocks("Teh cat sat.")).length;
    assert.ok(sent.length <= P.maxRequests(pieces) + 1);
  } finally {
    tearDown();
  }
});

test("OpenRouter can be added more than once, each with its own key, name and model", async () => {
  globalThis.localStorage = new FakeStorage();
  try {
    S.saveAiProviders([]);
    assert.equal(S.addAiProvider("openrouter"), "openrouter");
    const second = S.addAiProvider("openrouter");
    const third = S.addAiProvider("openrouter");
    const names = S.aiState().providers.map((p) => S.aiDescribe(p).name);
    assert.deepEqual(names, ["OpenRouter", "OpenRouter 2", "OpenRouter 3"]);
    await S.saveAiKey("sk-or-first");
    await S.saveAiKey("sk-or-second", second);
    assert.equal(localStorage.getItem("faden.ai.key"), "sk-or-first");
    assert.equal(
      localStorage.getItem(`faden.ai.key.${second}`),
      "sk-or-second",
    );
    // The first's model stays where it was before there was a list.
    S.updateAiProvider("openrouter", { model: "a/one" });
    S.updateAiProvider(second, { model: "b/two", name: "Spare key" });
    assert.equal(S.aiState().settings.model, "a/one");
    assert.equal(S.aiDescribe(S.aiState().providers[1]).model, "b/two");
    assert.equal(S.aiDescribe(S.aiState().providers[1]).name, "Spare key");
    // The third has no key: not set up.
    assert.equal(S.aiDescribe(S.aiState().providers[2]).ready, false);
    // The first refuses its key: the second, with its own key and model,
    // takes over.
    const sent = [];
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      sent.push({ auth: init.headers.Authorization, model: body.model });
      return init.headers.Authorization === "Bearer sk-or-first"
        ? failing(401, "User not found.")
        : ok();
    };
    const chain = S.aiChain();
    await chain.complete(ASK);
    assert.deepEqual(sent, [
      { auth: "Bearer sk-or-first", model: "a/one" },
      { auth: "Bearer sk-or-second", model: "b/two" },
    ]);
    assert.equal(chain.finisher().name, "Spare key");
    // Removing the second removes its key, and only its key.
    S.removeAiProvider(second);
    assert.equal(localStorage.getItem(`faden.ai.key.${second}`), null);
    assert.equal(localStorage.getItem("faden.ai.key"), "sk-or-first");
  } finally {
    tearDown();
  }
});
