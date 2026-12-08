// The AI provider interface, OpenRouter behind it, and Settings → AI's storage
// on this device. No network and no real key: a fake request function and a
// fake localStorage stand in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./load-ts.js";

const AI = await loadTs("core/ai.ts");
const { openRouter, OPENROUTER_API } = await loadTs("core/openRouter.ts");

const KEY = "sk-or-v1-test-0123456789";

/** A provider whose requests answer `respond(url, init)`; `sent` collects
 *  them. */
function provider(respond, { key = KEY, model = "small/model" } = {}) {
  const sent = [];
  const http = async (url, init) => {
    sent.push({ url, ...init });
    const answer = await respond(url, init);
    return {
      status: answer.status ?? 200,
      headers: new Headers(answer.headers ?? {}),
      text: async () =>
        typeof answer.body === "string"
          ? answer.body
          : JSON.stringify(answer.body ?? {}),
    };
  };
  return {
    ai: openRouter({ http, key: () => key, model: () => model }),
    sent,
  };
}
const reply = (content, model = "small/model") => ({
  body: { model, choices: [{ message: { role: "assistant", content } }] },
});

async function failsWith(promise, kind) {
  const error = await promise.then(
    () => assert.fail("it should fail"),
    (e) => e,
  );
  assert.ok(error instanceof AI.AiError, `an AiError, not ${error}`);
  assert.equal(error.kind, kind);
  assert.ok(!error.message.includes(KEY), "the message never holds the key");
  return error;
}

test("settings read as stored, with anything missing or unknown at its default", () => {
  const fallback = { model: AI.DEFAULT_AI_MODEL, edits: "approve" };
  assert.deepEqual(AI.defaultAiSettings(), fallback);
  assert.equal(AI.DEFAULT_AI_MODEL, "google/gemma-4-26b-a4b-it");
  for (const junk of [null, undefined, "x", 3, [], {}])
    assert.deepEqual(AI.readAiSettings(junk), fallback);
  assert.deepEqual(AI.readAiSettings({ model: "  a/b ", edits: "auto" }), {
    model: "a/b",
    edits: "auto",
  });
  assert.deepEqual(
    AI.readAiSettings({ model: "   ", edits: "sometimes" }),
    fallback,
  );
});

test("a request sends the messages to OpenRouter with the key and model", async () => {
  const { ai, sent } = provider(() => reply("Fixed."));
  assert.equal(ai.name, "OpenRouter");
  const answer = await ai.complete({
    messages: [
      { role: "system", content: "Proofread." },
      { role: "user", content: "Teh cat." },
    ],
    maxTokens: 50,
  });
  assert.deepEqual(answer, {
    text: "Fixed.",
    model: "small/model",
    finishReason: null,
    cutOff: false,
  });
  assert.equal(sent.length, 1);
  const [request] = sent;
  assert.equal(request.url, `${OPENROUTER_API}/chat/completions`);
  assert.equal(OPENROUTER_API, "https://openrouter.ai/api/v1");
  assert.equal(request.method, "POST");
  assert.equal(request.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(request.headers["Content-Type"], "application/json");
  const body = JSON.parse(request.body);
  assert.equal(body.model, "small/model");
  assert.equal(body.max_tokens, 50);
  assert.deepEqual(body.messages[1], { role: "user", content: "Teh cat." });
  assert.equal(body.response_format, undefined);
  assert.deepEqual(body.provider, { data_collection: "deny" });
});

test("a request with a schema asks for structured output and reads it", async () => {
  const schema = {
    name: "edits",
    schema: { type: "object", properties: { edits: { type: "array" } } },
  };
  const { ai, sent } = provider(() => reply('{"edits":[{"find":"Teh"}]}'));
  const answer = await ai.complete({
    messages: [{ role: "user", content: "Teh" }],
    schema,
  });
  assert.deepEqual(answer.data, { edits: [{ find: "Teh" }] });
  const body = JSON.parse(sent[0].body);
  assert.deepEqual(body.response_format, {
    type: "json_schema",
    json_schema: { name: "edits", strict: true, schema: schema.schema },
  });
  assert.deepEqual(body.provider, {
    data_collection: "deny",
    require_parameters: true,
  });

  const unreadable = provider(() => reply("not JSON"));
  const error = await failsWith(
    unreadable.ai.complete({ messages: [], schema }),
    "other",
  );
  assert.match(error.message, /couldn’t be read/);
  // Another model is the way out: the note offers Settings → AI.
  assert.equal(error.unreadable, true);
  await failsWith(
    provider(() => ({ body: { choices: [] } })).ai.complete({ messages: [] }),
    "other",
  );
});

test("without a key nothing is sent", async () => {
  for (const key of [null, "", "   "]) {
    const { ai, sent } = provider(() => reply("x"), { key });
    await failsWith(ai.complete({ messages: [] }), "no-key");
    await failsWith(ai.checkKey(), "no-key");
    assert.equal(sent.length, 0);
  }
});

test("each failure has its own kind, in a writer's words", async () => {
  const cases = [
    [
      {
        status: 401,
        body: { error: { code: 401, message: "User not found." } },
      },
      "key-refused",
    ],
    [
      {
        status: 402,
        body: { error: { code: 402, message: "Insufficient credits" } },
      },
      "no-credit",
    ],
    [
      {
        status: 429,
        body: { error: { code: 429, message: "Rate limit exceeded" } },
      },
      "rate-limit",
    ],
    [
      {
        status: 400,
        body: { error: { code: 400, message: "x/y is not a valid model ID" } },
      },
      "model-not-found",
    ],
    [
      {
        status: 404,
        body: { error: { code: 404, message: "Model not found" } },
      },
      "model-not-found",
    ],
    [
      { status: 400, body: { error: { code: 400, message: "Bad input" } } },
      "other",
    ],
    [{ status: 502, body: "<html>Bad gateway</html>" }, "other"],
    // A failure inside a successful answer.
    [
      { status: 200, body: { error: { code: 429, message: "Slow down" } } },
      "rate-limit",
    ],
  ];
  for (const [answer, kind] of cases) {
    const { ai } = provider(() => answer);
    const error = await failsWith(ai.complete({ messages: [] }), kind);
    if (kind !== "other")
      assert.equal(error.message, AI.aiErrorText(kind, "OpenRouter"));
  }
  // No provider takes the request: OpenRouter's own words say why.
  const { ai } = provider(() => ({
    status: 404,
    body: {
      error: {
        code: 404,
        message: "No endpoints found matching your data policy",
      },
    },
  }));
  const error = await failsWith(ai.complete({ messages: [] }), "other");
  assert.match(error.message, /No endpoints found matching your data policy/);
});

test("the key is never in an error message, even when the provider quotes it", async () => {
  const { ai } = provider(() => ({
    status: 400,
    body: { error: { code: 400, message: `Bad key format: ${KEY}` } },
  }));
  const error = await failsWith(ai.complete({ messages: [] }), "other");
  assert.match(error.message, /Bad key format: …/);
});

test("a failure says whether trying again may help, and when", async () => {
  const rate = provider(() => ({
    status: 429,
    headers: { "Retry-After": "12" },
    body: { error: { code: 429, message: "Rate limit exceeded" } },
  }));
  let error = await failsWith(rate.ai.complete({ messages: [] }), "rate-limit");
  assert.equal(error.retryable, true);
  assert.equal(error.retryAfter, 12);
  for (const status of [408, 500, 502, 503]) {
    const { ai } = provider(() => ({ status, body: "down" }));
    error = await failsWith(ai.complete({ messages: [] }), "other");
    assert.equal(error.retryable, true, String(status));
    assert.equal(error.retryAfter, null);
  }
  for (const [status, kind] of [
    [400, "other"],
    [403, "other"],
    [401, "key-refused"],
    [402, "no-credit"],
  ]) {
    const { ai } = provider(() => ({
      status,
      body: { error: { code: status } },
    }));
    error = await failsWith(ai.complete({ messages: [] }), kind);
    assert.equal(error.retryable, false, String(status));
  }
  const offline = provider(() => {
    throw new TypeError("Failed to fetch");
  });
  error = await failsWith(offline.ai.complete({ messages: [] }), "offline");
  assert.equal(error.retryable, true);
  const date = new Date(Date.now() + 30_000).toUTCString();
  const later = provider(() => ({
    status: 503,
    headers: { "Retry-After": date },
    body: "",
  }));
  error = await failsWith(later.ai.complete({ messages: [] }), "other");
  assert.ok(
    error.retryAfter > 20 && error.retryAfter <= 31,
    String(error.retryAfter),
  );
});

test("a reply cut off at the token limit says so", async () => {
  const cut = (content) => ({
    body: {
      model: "small/model",
      choices: [{ message: { content }, finish_reason: "length" }],
    },
  });
  const plain = provider(() => cut("The cat sat on"));
  const answer = await plain.ai.complete({ messages: [], maxTokens: 5 });
  assert.equal(answer.finishReason, "length");
  assert.equal(answer.cutOff, true);
  assert.equal(answer.text, "The cat sat on");
  const schema = { name: "edits", schema: { type: "object" } };
  const json = provider(() => cut('{"edits":[{"find":"Te'));
  const error = await failsWith(
    json.ai.complete({ messages: [], schema }),
    "cut-off",
  );
  assert.equal(error.retryable, false);
  const done = provider(() => ({
    body: { choices: [{ message: { content: "{}" }, finish_reason: "stop" }] },
  }));
  const whole = await done.ai.complete({ messages: [], schema });
  assert.deepEqual([whole.finishReason, whole.cutOff], ["stop", false]);
});

test("a key with a character no key has is refused before anything is sent", async () => {
  for (const key of [
    "sk-or-v1–abc",
    "sk-or-v1 abc",
    "sk-or-v1-abc…",
    "“sk-or-v1-abc”",
  ]) {
    const { ai, sent } = provider(() => reply("x"), { key });
    const error = await failsWith(ai.checkKey(), "key-refused");
    assert.match(error.message, /character/);
    assert.equal(sent.length, 0);
  }
});

test("no network is offline, and a stopped request is aborted", async () => {
  const offline = provider(() => {
    throw new TypeError("Failed to fetch");
  });
  await failsWith(offline.ai.complete({ messages: [] }), "offline");
  await failsWith(offline.ai.checkKey(), "offline");

  const stopped = new AbortController();
  stopped.abort();
  const early = provider(() => reply("x"));
  await failsWith(
    early.ai.complete({ messages: [], signal: stopped.signal }),
    "aborted",
  );
  assert.equal(
    early.sent.length,
    0,
    "a request stopped before it starts isn't sent",
  );

  const controller = new AbortController();
  const late = provider(
    (_url, init) =>
      new Promise((_resolve, reject) =>
        init.signal.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        ),
      ),
  );
  const pending = late.ai.complete({ messages: [], signal: controller.signal });
  // Once the request is out (the key is read first, which may take a
  // moment).
  while (!late.sent.length) await new Promise((r) => setTimeout(r, 0));
  controller.abort();
  await failsWith(pending, "aborted");
  assert.equal(late.sent[0].signal, controller.signal);
});

test("checking the key asks OpenRouter about the key, and says what it can spend", async () => {
  const { ai, sent } = provider(() => ({
    body: { data: { label: "sk-or-v1-0…", limit: 5, limit_remaining: 4.5 } },
  }));
  assert.deepEqual(await ai.checkKey(), { creditLeft: 4.5 });
  assert.equal(sent[0].url, "https://openrouter.ai/api/v1/key");
  assert.equal(sent[0].method, "GET");
  assert.equal(sent[0].body, undefined);
  assert.equal(sent[0].headers.Authorization, `Bearer ${KEY}`);
  const unlimited = provider(() => ({
    body: { data: { limit: null, limit_remaining: null } },
  }));
  assert.deepEqual(await unlimited.ai.checkKey(), { creditLeft: null });
  const refused = provider(() => ({
    status: 401,
    body: { error: { code: 401 } },
  }));
  await failsWith(refused.ai.checkKey(), "key-refused");
});

// Settings → AI's storage on this device, in a fake localStorage.
class FakeStorage {
  items = new Map();
  refuse = false;
  getItem(key) {
    return this.items.has(key) ? this.items.get(key) : null;
  }
  setItem(key, value) {
    if (this.refuse) throw new DOMException("full", "QuotaExceededError");
    this.items.set(key, String(value));
  }
  removeItem(key) {
    if (this.refuse) throw new DOMException("refused", "SecurityError");
    this.items.delete(key);
  }
}

test("the key and settings are kept on this device, and a refused save says so", async () => {
  const storage = new FakeStorage();
  globalThis.localStorage = storage;
  storage.setItem(
    "faden.ai.settings",
    JSON.stringify({ model: "a/b", edits: "nonsense" }),
  );
  const P = await loadTs("platform/ai.ts");
  assert.deepEqual(P.aiState(), {
    providers: [{ id: "openrouter", kind: "openrouter" }],
    keys: { openrouter: null },
    // Without WebCrypto's store (Node has no IndexedDB): plain text, and
    // the screen says so. tests/ai-secrets.test.js encrypts.
    lost: [],
    plain: true,
    plainKeys: [],
    failed: {},
    settings: { model: "a/b", edits: "approve" },
    unsaved: [],
  });
  assert.equal(P.aiState(), P.aiState(), "the same object until it changes");

  // What another tab saves counts here at once, with nothing subscribed.
  storage.setItem("faden.ai.settings", JSON.stringify({ edits: "auto" }));
  assert.equal(P.aiState().settings.edits, "auto");
  storage.setItem("faden.ai.key", "sk-or-v1-from-another-tab");
  assert.equal(P.aiState().keys.openrouter, "sk-or-v1-from-another-tab");
  storage.removeItem("faden.ai.key");
  // A change here goes on top of what is saved now, not of an old read.
  P.saveAiSettings({ model: "a/b" });
  assert.deepEqual(JSON.parse(storage.getItem(P.AI_SETTINGS_KEY)), {
    model: "a/b",
    edits: "auto",
  });
  storage.setItem("faden.ai.settings", JSON.stringify({ model: "a/b" }));

  P.saveAiKey(`  ${KEY} `);
  assert.equal(storage.getItem(P.AI_KEY_KEY), KEY);
  assert.equal(P.aiState().keys.openrouter, KEY);
  P.saveAiSettings({ edits: "auto" });
  assert.deepEqual(JSON.parse(storage.getItem(P.AI_SETTINGS_KEY)), {
    model: "a/b",
    edits: "auto",
  });
  P.saveAiSettings({ model: "" });
  assert.equal(P.aiState().settings.model, AI.DEFAULT_AI_MODEL);

  // The provider uses what is saved now.
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, ...init });
    return { status: 200, text: async () => JSON.stringify({ data: {} }) };
  };
  try {
    await P.aiProvider().checkKey();
  } finally {
    delete globalThis.fetch;
  }
  assert.equal(sent[0].headers.Authorization, `Bearer ${KEY}`);
  assert.equal(sent[0].cache, "no-store");

  storage.refuse = true;
  await assert.rejects(
    P.saveAiKey("sk-or-v1-other-key"),
    (e) =>
      e instanceof P.AiSaveError &&
      /storage is full/.test(e.message) &&
      !e.message.includes("sk-or"),
  );
  // Until the page closes, the writer's last word counts, and says it isn't
  // saved.
  assert.equal(P.aiState().keys.openrouter, "sk-or-v1-other-key");
  assert.equal(P.aiState().unsaved.length, 1);
  assert.equal(P.aiState().unsaved[0].what, "key");
  assert.equal(P.aiState().unsaved[0].id, "openrouter");
  assert.match(P.aiState().unsaved[0].why, /storage is full/);
  assert.equal(storage.items.get(P.AI_KEY_KEY), KEY);
  assert.throws(() => P.saveAiSettings({ edits: "approve" }), P.AiSaveError);
  await assert.rejects(P.saveAiKey(null), P.AiSaveError);
  storage.refuse = false;
  // A refused key save stays refused when the settings are saved later.
  assert.equal(P.aiState().keys.openrouter, null);
  assert.equal(storage.items.get(P.AI_KEY_KEY), KEY);
  P.saveAiSettings({ edits: "auto" });
  assert.equal(
    P.aiState().keys.openrouter,
    null,
    "still the writer's last word",
  );
  assert.deepEqual(
    P.aiState().unsaved.map((u) => u.what),
    ["key"],
    "and still not saved",
  );

  P.saveAiKey(null);
  assert.equal(storage.getItem(P.AI_KEY_KEY), null);
  assert.equal(P.aiState().keys.openrouter, null);
  assert.deepEqual(P.aiState().unsaved, []);
  delete globalThis.localStorage;
});

test("the app may connect to any https address and to a server on this computer, and nowhere over plain http elsewhere", () => {
  // The writer's AI service: OpenRouter, or the address they typed.
  for (const file of ["../desktop/page.js", "../public/_headers"]) {
    const text = readFileSync(new URL(file, import.meta.url), "utf8");
    const connect = text.match(/connect-src ([^;"]+)/)[1];
    assert.equal(
      connect,
      "'self' https: http://localhost:* http://127.0.0.1:*",
      file,
    );
  }
});
