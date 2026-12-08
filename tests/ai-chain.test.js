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

const EDITS = '{"edits":[]}';
const ok = (content = EDITS) => ({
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
    return answer(host, sent.length, init);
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

test("a failure worth trying again moves on after three in a row on that provider; a request asked another way never does", async () => {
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

test("three failures in a row from different pieces at once move on too: intended", async () => {
  let release;
  const gate = new Promise((done) => (release = done));
  const sent = setUp(async (host) => {
    if (host === "b.example") return ok();
    await gate;
    return failing(429, "Rate limited");
  });
  try {
    const chain = S.aiChain();
    // Three pieces asked at once, A busy for each.
    const three = [1, 2, 3].map(() =>
      chain.complete(ASK).then(
        () => "ok",
        (e) => e.kind,
      ),
    );
    release();
    const ends = await Promise.all(three);
    assert.deepEqual(ends.sort(), ["ok", "rate-limit", "rate-limit"]);
    assert.equal(chain.moved(), true);
    assert.equal(sent.filter((r) => r.host === "b.example").length, 1);
  } finally {
    tearDown();
  }
});

test("a provider removed, or its key, or its address changed while the first runs, is never asked: none left, the proofread fails", async () => {
  for (const change of [
    () => S.removeAiProvider("b"),
    () => S.saveAiKey(null, "b"),
    () => S.updateAiProvider("b", { address: "https://b.example/other/v1" }),
  ]) {
    let release;
    const gate = new Promise((done) => (release = done));
    const sent = setUp(async (host) => {
      if (host === "b.example") return ok();
      await gate;
      return failing(401, "Invalid API key");
    });
    try {
      await S.saveAiKey("key-b", "b");
      const chain = S.aiChain();
      const running = chain.complete(ASK);
      await new Promise((done) => setTimeout(done, 10));
      await change();
      release();
      await assert.rejects(running, (e) => e.kind === "no-key");
      assert.deepEqual(
        sent.map((r) => r.host),
        ["a.example"],
      );
    } finally {
      tearDown();
    }
  }
  // Moved meanwhile, it is still asked: the order at the start counts for
  // a running proofread; a change applies from the next one.
  const sent = setUp((host) =>
    host === "a.example" ? failing(401, "Invalid API key") : ok(),
  );
  try {
    await S.saveAiKey("key-b", "b");
    const chain = S.aiChain();
    S.moveAiProvider("b", 0);
    await chain.complete(ASK);
    assert.deepEqual(
      sent.map((r) => [r.host, r.auth]),
      [
        ["a.example", undefined],
        ["b.example", "Bearer key-b"],
      ],
    );
  } finally {
    tearDown();
  }
});

test("an OpenAI-compatible provider's key goes when its address changes to another service; a change of path keeps it", async () => {
  setUp(() => ok());
  try {
    await S.saveAiKey("key-b", "b");
    S.updateAiProvider("b", { address: "https://b.example/v2" });
    await new Promise((done) => setTimeout(done, 10));
    assert.equal(S.aiState().keys.b, "key-b");
    S.updateAiProvider("b", { address: "https://elsewhere.example/v2" });
    await new Promise((done) => setTimeout(done, 10));
    assert.equal(S.aiState().keys.b, null);
    // And the port, or the scheme, is another service too.
    await S.saveAiKey("key-b", "b");
    S.updateAiProvider("b", { address: "https://elsewhere.example:8443/v2" });
    await new Promise((done) => setTimeout(done, 10));
    assert.equal(S.aiState().keys.b, null);
  } finally {
    tearDown();
  }
});

test("each provider gets the full time for a request: the engine's limit covers them one after another", async () => {
  setUp(() => ok());
  try {
    const chain = S.aiChain();
    // Two set up: 60 s each, and a little more.
    assert.equal(chain.timeout, 2 * 60_000 + 5_000);
    // The engine takes the provider's own limit.
    const slow = {
      name: "Slow",
      timeout: 30,
      checkKey: async () => ({ creditLeft: null }),
      complete: ({ signal }) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          ),
        ),
    };
    const started = Date.now();
    await assert.rejects(
      P.proofreadPiece(slow, "Teh cat.", P.proofreadBlocks("Teh cat.")),
      (e) => /took too long/.test(e.message),
    );
    assert.ok(Date.now() - started < 5_000);
  } finally {
    tearDown();
  }
});

test("a reply cut off before any text came is cut off, in both kinds of provider, and doesn't move on", async () => {
  const { openRouter } = await loadTs("core/openRouter.ts");
  const { openAiCompatible } = await loadTs("core/openAiCompatible.ts");
  const empty = (extra) => async () => ({
    status: 200,
    text: async () =>
      JSON.stringify({
        choices: [{ message: { content: null }, ...extra }],
      }),
  });
  const schema = { name: "x", schema: { type: "object" } };
  const or = openRouter({
    http: empty({ finish_reason: "length" }),
    key: () => "k",
    model: () => "m",
  });
  await assert.rejects(
    or.complete({ ...ASK, schema }),
    (e) => e.kind === "cut-off",
  );
  const other = openAiCompatible({
    http: empty({ finish_reason: "length" }),
    address: "https://a.example/v1",
    key: () => null,
    model: () => "m",
  });
  await assert.rejects(
    other.complete({ ...ASK, schema }),
    (e) => e.kind === "cut-off",
  );
  // Not cut off: empty is the provider's failure, as before.
  const blank = openAiCompatible({
    http: empty({ finish_reason: "stop" }),
    address: "https://a.example/v1",
    key: () => null,
    model: () => "m",
  });
  await assert.rejects(
    blank.complete({ ...ASK, schema }),
    (e) => e.kind === "other",
  );
  // Through the chain: cut off stays with the provider (it is halved).
  const sent = setUp((host) =>
    host === "a.example"
      ? {
          status: 200,
          text: async () =>
            JSON.stringify({
              choices: [
                { message: { content: null }, finish_reason: "length" },
              ],
            }),
        }
      : ok(),
  );
  try {
    const chain = S.aiChain();
    await assert.rejects(
      chain.complete({ ...ASK, schema }),
      (e) => e.kind === "cut-off",
    );
    assert.equal(chain.moved(), false);
    assert.deepEqual(
      sent.map((r) => r.host),
      ["a.example"],
    );
  } finally {
    tearDown();
  }
});

test("before every request the provider is checked against the stored list: one removed or without its key after the move is never asked", async () => {
  for (const change of [
    () => S.removeAiProvider("b"),
    () => S.saveAiKey(null, "b"),
  ]) {
    const sent = setUp((host) =>
      host === "a.example" ? failing(401, "Invalid API key") : ok(),
    );
    try {
      await S.saveAiKey("key-b", "b");
      const chain = S.aiChain();
      await chain.complete(ASK);
      assert.equal(chain.finisher().id, "b");
      // B removed (or its key) while the proofread goes on.
      await change();
      await assert.rejects(chain.complete(ASK), (e) => e.kind === "no-key");
      assert.deepEqual(
        sent.map((r) => r.host),
        ["a.example", "b.example"],
      );
    } finally {
      tearDown();
    }
  }
  // The first removed before its first request: B is asked instead.
  const sent = setUp(() => ok());
  try {
    const chain = S.aiChain();
    S.removeAiProvider("a");
    await chain.complete(ASK);
    assert.deepEqual(
      sent.map((r) => r.host),
      ["b.example"],
    );
    // A key changed meanwhile is taken as it is now.
    await S.saveAiKey("key-b-new", "b");
    await chain.complete(ASK);
    assert.equal(sent.at(-1).auth, "Bearer key-b-new");
  } finally {
    tearDown();
  }
});

test("an address changed to another service is never stored with the old key, not even for a moment", async () => {
  setUp(() => ok());
  try {
    await S.saveAiKey("key-b", "b");
    const seen = [];
    const set = localStorage.setItem.bind(localStorage);
    localStorage.setItem = (name, value) => {
      if (name === "faden.ai.providers")
        seen.push({
          address: JSON.parse(value).find((p) => p.id === "b").address,
          key: localStorage.getItem("faden.ai.key.b"),
        });
      set(name, value);
    };
    S.updateAiProvider("b", { address: "https://elsewhere.example/v1" });
    assert.deepEqual(seen, [
      { address: "https://elsewhere.example/v1", key: null },
    ]);
  } finally {
    tearDown();
  }
});

test("a key changed while a request is out: the provider is made anew, and the request out is not sent again when it fails", async () => {
  let release;
  const gate = new Promise((done) => (release = done));
  const sent = setUp(async (host) => {
    await gate;
    return host === "a.example" ? failing(503, "Down") : ok();
  });
  try {
    await S.saveAiKey("k1", "a");
    const chain = S.aiChain();
    const first = chain.complete(ASK).catch((e) => e.kind);
    await new Promise((done) => setTimeout(done, 10));
    await S.saveAiKey("k2", "a");
    const second = chain.complete(ASK).catch((e) => e.kind);
    await new Promise((done) => setTimeout(done, 10));
    release();
    assert.deepEqual(await Promise.all([first, second]), ["other", "other"]);
    // Each call asked A once, with the key as it was then; nothing again.
    assert.deepEqual(
      sent.map((r) => [r.host, r.auth]),
      [
        ["a.example", "Bearer k1"],
        ["a.example", "Bearer k2"],
      ],
    );
  } finally {
    tearDown();
  }
});

test("a provider counts as connected once it has, until its key is removed or its address moves to another service", async () => {
  setUp(() => ok());
  try {
    const checked = (id) =>
      !!S.aiState().providers.find((p) => p.id === id).checked;
    assert.equal(checked("b"), false);
    S.aiMarkChecked("b", true);
    assert.equal(checked("b"), true);
    // Kept as stored.
    assert.equal(
      JSON.parse(localStorage.getItem("faden.ai.providers")).find(
        (p) => p.id === "b",
      ).checked,
      true,
    );
    // A change of path keeps it; another service doesn't.
    S.updateAiProvider("b", { address: "https://b.example/v2" });
    assert.equal(checked("b"), true);
    S.updateAiProvider("b", { address: "https://elsewhere.example/v2" });
    assert.equal(checked("b"), false);
    // A key removed: no longer connected.
    S.aiMarkChecked("a", true);
    await S.saveAiKey("key-a", "a");
    await S.saveAiKey(null, "a");
    assert.equal(checked("a"), false);
  } finally {
    tearDown();
  }
});

test("a model's name is the one its own provider's list gives: two servers may name the same id differently", async () => {
  setUp((host) => ({
    status: 200,
    text: async () =>
      JSON.stringify({
        data: [{ id: "m", name: host === "a.example" ? "Alpha M" : "Beta M" }],
      }),
  }));
  try {
    assert.equal(S.aiModelName("a", "m"), "m");
    await S.aiModels("a");
    await S.aiModels("b");
    assert.equal(S.aiModelName("a", "m"), "Alpha M");
    assert.equal(S.aiModelName("b", "m"), "Beta M");
  } finally {
    tearDown();
  }
});

test("no answer in its time moves on at once when another is set up; with none left the tries stay; a request out long is said", async () => {
  // A never answers; B answers.
  const sent = setUp((host, n, init) =>
    host === "a.example"
      ? new Promise((_, reject) =>
          init.signal.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          ),
        )
      : ok(),
  );
  try {
    const chain = S.aiChain({ perProvider: 50, slowAfter: 20 });
    const changes = [];
    chain.onChange(() => changes.push([chain.moved(), chain.slow()]));
    await chain.complete(ASK);
    assert.equal(chain.moved(), true);
    assert.deepEqual(
      sent.map((r) => r.host),
      ["a.example", "b.example"],
    );
    // It said a request was out long, then the move.
    assert.ok(changes.some(([, slow]) => slow));
    assert.ok(changes.some(([moved]) => moved));
    assert.equal(chain.slow(), false);
  } finally {
    tearDown();
  }
  // Only one set up: a hang is tried again by the engine, as before.
  const one = setUp(
    (host, n, init) =>
      new Promise((_, reject) =>
        init.signal.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        ),
      ),
  );
  try {
    S.removeAiProvider("b");
    const chain = S.aiChain({ perProvider: 30, slowAfter: 1000 });
    await assert.rejects(
      chain.complete(ASK),
      (e) => e.retryable && /too long/.test(e.message),
    );
    await assert.rejects(chain.complete(ASK), (e) => e.retryable);
    assert.equal(one.length, 2);
    assert.equal(chain.moved(), false);
  } finally {
    tearDown();
  }
});
