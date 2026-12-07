// Settings → AI's choice of service: another service that speaks the OpenAI
// API (src/core/openAiCompatible.ts), its address (src/core/aiAddress.ts),
// the lists of models, and what is stored for it. No network and no real
// key: a fake request function and a fake localStorage stand in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const AI = await loadTs("core/ai.ts");
const { aiAddress } = await loadTs("core/aiAddress.ts");
const { openAiCompatible, jsonIn, MAX_TRIES } = await loadTs(
  "core/openAiCompatible.ts",
);
const { openRouter } = await loadTs("core/openRouter.ts");
const P = await loadTs("core/proofread.ts");

const KEY = "sk-test-not-real-0123456789";
const SCHEMA = {
  name: "edits",
  schema: {
    type: "object",
    properties: { edits: { type: "array" } },
    required: ["edits"],
  },
};
const ASK = {
  messages: [
    { role: "system", content: "Proofread." },
    { role: "user", content: "Teh cat." },
  ],
  schema: SCHEMA,
  maxTokens: 100,
};

/** A fake fetch: each request answers `respond(url, init, n)`; `sent`
 *  collects them. An answer `{ fail: true }` fails as fetch does without a
 *  status (no network, CORS, a refused redirect). */
function fakeHttp(respond) {
  const sent = [];
  const http = async (url, init) => {
    sent.push({ url, ...init, body: init.body && JSON.parse(init.body) });
    const answer = await respond(url, init, sent.length);
    if (answer.fail) throw new TypeError("Failed to fetch");
    return {
      status: answer.status ?? 200,
      headers: new Headers(answer.headers ?? {}),
      text: async () =>
        typeof answer.body === "string"
          ? answer.body
          : JSON.stringify(answer.body ?? {}),
    };
  };
  return { http, sent };
}
function other(respond, options = {}) {
  const { http, sent } = fakeHttp(respond);
  const ai = openAiCompatible({
    http,
    address: options.address ?? "https://api.example.com/v1/",
    key: () => (options.key === undefined ? KEY : options.key),
    model: () => options.model ?? "small-model",
    origin: "https://writer.example",
    memory: options.memory,
  });
  return { ai, sent };
}
const reply = (content, extra = {}) => ({
  body: {
    model: "small-model",
    choices: [{ message: { content }, finish_reason: "stop", ...extra }],
  },
});
const refuse = (message, status = 400) => ({
  status,
  body: { error: { message, type: "invalid_request_error" } },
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

// --- The address ---

test("an address is https, or http to this computer, and nothing more", () => {
  const ok = (typed, base, host, local = false) =>
    assert.deepEqual(aiAddress(typed), { ok: true, base, host, local }, typed);
  ok(
    "https://api.example.com/v1",
    "https://api.example.com/v1",
    "api.example.com",
  );
  ok(
    " https://api.example.com/v1/ ",
    "https://api.example.com/v1",
    "api.example.com",
  );
  // The endpoint itself, pasted, counts as its base.
  ok(
    "https://api.example.com/v1/chat/completions",
    "https://api.example.com/v1",
    "api.example.com",
  );
  ok(
    "https://api.example.com/v1/models",
    "https://api.example.com/v1",
    "api.example.com",
  );
  ok("api.example.com/v1", "https://api.example.com/v1", "api.example.com");
  ok(
    "http://localhost:11434/v1",
    "http://localhost:11434/v1",
    "localhost:11434",
    true,
  );
  ok("localhost:1234/v1", "http://localhost:1234/v1", "localhost:1234", true);
  ok(
    "http://127.0.0.1:8080/v1",
    "http://127.0.0.1:8080/v1",
    "127.0.0.1:8080",
    true,
  );
  ok(
    "https://localhost:8443",
    "https://localhost:8443",
    "localhost:8443",
    true,
  );
  const refused = (typed, reason) => {
    const read = aiAddress(typed);
    assert.equal(read.ok, false, typed);
    assert.match(read.reason, reason, typed);
  };
  refused("", /Enter/);
  refused("   ", /Enter/);
  refused("http://api.example.com/v1", /https:\/\//);
  refused("http://192.168.1.5:8080/v1", /https:\/\//);
  refused("http://localhost.example.com/v1", /https:\/\//);
  refused("ftp://api.example.com", /https:\/\//);
  refused("javascript:alert(1)", /https:\/\/|web address/);
  refused("https://user:secret@api.example.com/v1", /name and password/);
  refused("https://api.example.com/v1?key=abc", /after \?/);
  refused("https://api.example.com/v1#x", /after \?/);
  refused("https://exa mple.com", /web address/);
});

test("the connection reads as stored, with anything missing or unknown at its default", () => {
  const fallback = { use: "openrouter", address: "", model: "" };
  for (const junk of [null, undefined, "x", 3, [], {}])
    assert.deepEqual(AI.readAiConnection(junk), fallback);
  assert.deepEqual(
    AI.readAiConnection({
      use: "custom",
      address: " https://a.b/v1 ",
      model: " m ",
    }),
    { use: "custom", address: "https://a.b/v1", model: "m" },
  );
  assert.deepEqual(
    AI.readAiConnection({ use: "elsewhere", address: 4, model: null }),
    fallback,
  );
});

// --- Another service ---

test("another service is asked for a reply in the schema, with only the fields every such service knows", async () => {
  const { ai, sent } = other(() => reply('{"edits":[]}'));
  assert.equal(ai.name, "api.example.com");
  const answer = await ai.complete(ASK);
  assert.deepEqual(answer.data, { edits: [] });
  assert.equal(sent.length, 1);
  const [request] = sent;
  assert.equal(request.url, "https://api.example.com/v1/chat/completions");
  assert.equal(request.method, "POST");
  assert.equal(request.redirect, "error", "a redirect is never followed");
  assert.equal(request.headers.Authorization, `Bearer ${KEY}`);
  assert.deepEqual(Object.keys(request.body).sort(), [
    "max_tokens",
    "messages",
    "model",
    "response_format",
  ]);
  assert.deepEqual(request.body.response_format, {
    type: "json_schema",
    json_schema: { name: "edits", strict: true, schema: SCHEMA.schema },
  });
  assert.deepEqual(request.body.messages, ASK.messages);
});

test("without a key, no key is sent: a server on this computer needs none", async () => {
  for (const key of [null, "", "  "]) {
    const { ai, sent } = other(() => reply('{"edits":[]}'), {
      key,
      address: "http://localhost:11434/v1",
    });
    await ai.complete(ASK);
    assert.equal(sent[0].url, "http://localhost:11434/v1/chat/completions");
    assert.equal(sent[0].headers.Authorization, undefined);
  }
  // A service that wants one says so in a writer's words.
  const { ai } = other(() => refuse("Missing API key", 401), { key: null });
  const error = await failsWith(ai.complete(ASK), "no-key");
  assert.match(error.message, /api\.example\.com needs a key/);
});

test("a service that refuses the schema is asked for a JSON object, then in words, and that is remembered", async () => {
  const memory = new Map();
  // Refuses json_schema, takes json_object.
  const { ai, sent } = other(
    (url, init) =>
      JSON.parse(init.body).response_format?.type === "json_schema"
        ? refuse("response_format json_schema is not supported")
        : reply('{"edits":[]}'),
    { memory },
  );
  assert.deepEqual((await ai.complete(ASK)).data, { edits: [] });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].body.response_format, { type: "json_object" });
  // The schema is in the instructions, in the one system message.
  assert.equal(sent[1].body.messages.length, 2);
  assert.match(sent[1].body.messages[0].content, /^Proofread\.\n\n/);
  assert.match(
    sent[1].body.messages[0].content,
    /one JSON object only[\s\S]*"edits"/,
  );
  assert.deepEqual(sent[1].body.messages[1], ASK.messages[1]);
  // The next request goes straight to what worked.
  await ai.complete(ASK);
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[2].body.response_format, { type: "json_object" });
  assert.deepEqual(memory.get("small-model"), {
    form: 1,
    tokens: "max_tokens",
  });

  // Refuses any response_format: words only, the reply read with care.
  const words = other((url, init) =>
    JSON.parse(init.body).response_format
      ? refuse("Unrecognized request argument supplied: response_format", 422)
      : reply('Here you are:\n```json\n{"edits":[]}\n```'),
  );
  assert.deepEqual((await words.ai.complete(ASK)).data, { edits: [] });
  assert.equal(words.sent.length, 3);
  assert.equal(words.sent[2].body.response_format, undefined);
  assert.match(words.sent[2].body.messages[0].content, /JSON Schema/);
  // Without a system message, the rule comes as one.
  const bare = other((url, init) =>
    JSON.parse(init.body).response_format
      ? refuse("no")
      : reply('{"edits":[]}'),
  );
  await bare.ai.complete({ ...ASK, messages: [ASK.messages[1]] });
  assert.equal(bare.sent[2].body.messages[0].role, "system");
  assert.deepEqual(bare.sent[2].body.messages[1], ASK.messages[1]);
});

test("a service that wants max_completion_tokens gets it, in the same form", async () => {
  const { ai, sent } = other((url, init) =>
    "max_tokens" in JSON.parse(init.body)
      ? refuse(
          "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
        )
      : reply('{"edits":[]}'),
  );
  await ai.complete(ASK);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].body.max_completion_tokens, 100);
  assert.equal(sent[1].body.max_tokens, undefined);
  assert.equal(sent[1].body.response_format.type, "json_schema");
});

test("a service that refuses everything is asked at most MAX_TRIES times, then the failure says why", async () => {
  assert.equal(MAX_TRIES, 4);
  const { ai, sent } = other(() =>
    refuse(`Bad request, max_tokens or whatever, and your key ${KEY}`),
  );
  const error = await failsWith(ai.complete(ASK), "other");
  assert.equal(sent.length, MAX_TRIES);
  assert.match(
    error.message,
    /api\.example\.com couldn’t answer\. It said: Bad request/,
  );
  assert.equal(error.retryable, false);
  // Without a schema there is nothing to step down to: once.
  const plain = other(() => refuse("Bad request"));
  await failsWith(plain.ai.complete({ messages: ASK.messages }), "other");
  assert.equal(plain.sent.length, 1);
  // Failures that another form can't mend are not asked again.
  for (const [answer, kind] of [
    [refuse("The model `x` does not exist", 404), "model-not-found"],
    [refuse("Invalid API key", 401), "key-refused"],
    [refuse("Too many", 429), "rate-limit"],
    [{ status: 502, body: "<html>Bad gateway</html>" }, "other"],
  ]) {
    const once = other(() => answer);
    const failure = await failsWith(once.ai.complete(ASK), kind);
    assert.equal(once.sent.length, 1, kind);
    if (answer.status === 502) assert.equal(failure.retryable, true);
  }
});

test("a reply cut off before its JSON ended fails as cut off; one that can't be read says so", async () => {
  const cut = other(() =>
    reply('{"edits":[{"block":0,', { finish_reason: "length" }),
  );
  await failsWith(cut.ai.complete(ASK), "cut-off");
  assert.equal(cut.sent.length, 1, "not asked again");
  const prose = other(() => reply("Everything looks fine to me!"));
  const error = await failsWith(prose.ai.complete(ASK), "other");
  assert.match(error.message, /couldn’t be read/);
  assert.equal(prose.sent.length, 1);
  const empty = other(() => ({ body: { choices: [] } }));
  await failsWith(empty.ai.complete(ASK), "other");
  // A cut-off reply without a schema is the text so far.
  const text = other(() => reply("Half a", { finish_reason: "length" }));
  const answer = await text.ai.complete({ messages: ASK.messages });
  assert.equal(answer.cutOff, true);
  assert.equal(answer.text, "Half a");
});

test("the JSON in a reply is found inside a fence or among words", () => {
  assert.deepEqual(jsonIn('{"a":1}'), { a: 1 });
  assert.deepEqual(jsonIn('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(jsonIn('Sure! {"a":{"b":2}} Hope it helps.'), {
    a: { b: 2 },
  });
  assert.equal(jsonIn("no json"), undefined);
  assert.equal(jsonIn("[1,2]"), undefined);
  assert.equal(jsonIn("{broken"), undefined);
});

test("a service that can't be reached, or refuses the page, says so in plain words", async () => {
  const away = other(() => ({ fail: true }));
  const error = await failsWith(away.ai.complete(ASK), "offline");
  assert.match(error.message, /Couldn’t reach api\.example\.com/);
  assert.match(error.message, /may not accept requests from a browser/);
  assert.equal(away.sent.length, 1, "not asked in another form");
  const local = other(() => ({ fail: true }), {
    address: "http://localhost:1234/v1",
  });
  const refused = await failsWith(local.ai.complete(ASK), "offline");
  assert.match(refused.message, /server at localhost:1234/);
  assert.match(refused.message, /running/);
  assert.match(refused.message, /this app \(https:\/\/writer\.example\)/);
  assert.match(refused.message, /another browser or the desktop app/);
  // Stopped by the writer: stopped, not unreachable.
  const controller = new AbortController();
  const late = other(() => {
    controller.abort();
    return { fail: true };
  });
  await failsWith(
    late.ai.complete({ ...ASK, signal: controller.signal }),
    "aborted",
  );
});

test("a redirect is refused, so the key never follows it elsewhere", async () => {
  // A fetch that, like the browser's, fails on a redirect when told to.
  const { ai, sent } = other((url, init) =>
    init.redirect === "error"
      ? { fail: true }
      : { status: 200, body: { choices: [{ message: { content: "{}" } }] } },
  );
  await failsWith(ai.complete(ASK), "offline");
  await failsWith(ai.models(), "offline");
  assert.ok(sent.every((r) => r.redirect === "error"));
  assert.ok(sent.every((r) => r.url.startsWith("https://api.example.com/v1/")));
});

test("an address that doesn't read, a key with a stray character, or no model sends nothing", async () => {
  for (const address of [
    "",
    "http://api.example.com/v1",
    "https://u:p@x.com",
  ]) {
    const { ai, sent } = other(() => reply("{}"), { address });
    const error = await failsWith(ai.complete(ASK), "other");
    assert.ok(error.message.length > 0);
    await failsWith(ai.models(), "other");
    assert.equal(sent.length, 0, address);
  }
  const typographic = other(() => reply("{}"), { key: "sk-test–dash" });
  await failsWith(typographic.ai.complete(ASK), "key-refused");
  assert.equal(typographic.sent.length, 0);
  const none = other(() => reply("{}"), { model: " " });
  const error = await failsWith(none.ai.complete(ASK), "model-not-found");
  assert.match(error.message, /no model for api\.example\.com/);
  assert.equal(none.sent.length, 0);
});

test("another service's list of models, in its shapes; Connect asks for it", async () => {
  const { ai, sent } = other(() => ({
    body: {
      object: "list",
      data: [
        { id: "b-model", object: "model" },
        { id: "a-model", name: "A model" },
        { id: "b-model" },
        { id: "" },
        { name: "no id" },
        "junk",
      ],
    },
  }));
  assert.deepEqual(await ai.models(), [
    { id: "a-model", name: "A model" },
    { id: "b-model" },
  ]);
  assert.equal(sent[0].url, "https://api.example.com/v1/models");
  assert.equal(sent[0].method, "GET");
  assert.equal(sent[0].body, undefined);
  assert.equal(sent[0].headers.Authorization, `Bearer ${KEY}`);
  assert.deepEqual(await ai.checkKey(), { creditLeft: null });
  // Another shape, and none.
  const named = other(() => ({ body: { models: [{ id: "x", name: "x" }] } }));
  assert.deepEqual(await named.ai.models(), [{ id: "x" }]);
  for (const body of [{}, { data: "x" }, "not json", null]) {
    const none = other(() => ({ body }));
    assert.deepEqual(await none.ai.models(), []);
  }
  // A failure is an AiError with the key left out.
  const refused = other(() => refuse(`bad key ${KEY}`, 401));
  await failsWith(refused.ai.models(), "key-refused");
  await failsWith(refused.ai.checkKey(), "key-refused");
});

test("OpenRouter's list is asked without the key, and holds only models that answer in a given shape, now", async () => {
  const { http, sent } = fakeHttp(() => ({
    body: {
      data: [
        {
          id: "anthropic/claude-haiku-5.5",
          name: "Anthropic: Claude Haiku 5.5",
        },
        { id: "anthropic/claude-haiku-5.5:batch", name: "Batch" },
        {
          id: "x/picture",
          name: "Pictures",
          architecture: { output_modalities: ["image"] },
        },
        {
          id: "x/both",
          name: "Both",
          architecture: { output_modalities: ["image", "text"] },
        },
      ],
    },
  }));
  const ai = openRouter({ http, key: () => KEY, model: () => "m" });
  assert.deepEqual(await ai.models(), [
    { id: "anthropic/claude-haiku-5.5", name: "Anthropic: Claude Haiku 5.5" },
    { id: "x/both", name: "Both" },
  ]);
  assert.equal(
    sent[0].url,
    "https://openrouter.ai/api/v1/models?supported_parameters=structured_outputs",
  );
  assert.deepEqual(sent[0].headers, {}, "no key");
  const down = openRouter({
    http: fakeHttp(() => ({ fail: true })).http,
    key: () => null,
    model: () => "m",
  });
  await failsWith(down.models(), "offline");
});

test("a looser reply still goes through the proofread's own checks", async () => {
  const markdown = "Teh cat sat.";
  const blocks = P.proofreadBlocks(markdown);
  const { ai, sent } = other((url, init) =>
    JSON.parse(init.body).response_format
      ? refuse("response_format is not supported")
      : reply(
          `Sure:\n${JSON.stringify({
            edits: [
              {
                block: 1,
                original: "Teh",
                replacement: "The",
                context: "Teh cat",
                kind: "typo",
                reason: "Typo.",
              },
              // Not in the text: left out.
              {
                block: 1,
                original: "dog",
                replacement: "cat",
                context: "dog",
                kind: "typo",
                reason: "Made up.",
              },
            ],
          })}`,
        ),
  );
  const edits = await P.proofreadPiece(ai, markdown, blocks);
  assert.equal(sent.length, 3);
  assert.deepEqual(
    edits.map((e) => [e.from, e.to, e.replacement]),
    [[0, 3, "The"]],
  );
});

// --- What is stored ---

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
    this.items.delete(key);
  }
}

test("an OpenRouter set up before the choice of service keeps its key, model and edits, and stays in use", async () => {
  const storage = new FakeStorage();
  globalThis.localStorage = storage;
  // As the code before the choice saved them.
  storage.setItem("faden.ai.key", KEY);
  storage.setItem(
    "faden.ai.settings",
    JSON.stringify({ model: "openai/gpt-5.4-mini", edits: "auto" }),
  );
  const S = await loadTs("platform/ai.ts");
  assert.equal(S.AI_CONNECTION_KEY, "faden.ai.provider");
  assert.equal(S.AI_CUSTOM_KEY_KEY, "faden.ai.customKey");
  const state = S.aiState();
  assert.equal(state.key, KEY);
  assert.deepEqual(state.settings, {
    model: "openai/gpt-5.4-mini",
    edits: "auto",
  });
  assert.equal(state.connection.use, "openrouter");
  assert.deepEqual(S.aiInUse(), {
    use: "openrouter",
    name: "OpenRouter",
    model: "openai/gpt-5.4-mini",
    local: false,
    ready: true,
  });
  assert.equal(S.aiInUse().name, "OpenRouter");
  assert.equal(S.aiProvider().name, "OpenRouter");
  // Nothing was written by reading.
  assert.deepEqual([...storage.items.keys()].sort(), [
    "faden.ai.key",
    "faden.ai.settings",
  ]);

  // Another service, with its own key: OpenRouter's stay as they were.
  S.saveAiConnection({ use: "custom", address: "http://localhost:1234/v1" });
  S.saveAiKey("local-key", "custom");
  assert.equal(storage.getItem("faden.ai.key"), KEY);
  assert.equal(storage.getItem("faden.ai.customKey"), "local-key");
  assert.deepEqual(JSON.parse(storage.getItem("faden.ai.settings")), {
    model: "openai/gpt-5.4-mini",
    edits: "auto",
  });
  assert.deepEqual(JSON.parse(storage.getItem("faden.ai.provider")), {
    use: "custom",
    address: "http://localhost:1234/v1",
    model: "",
  });
  assert.equal(S.aiInUse().ready, false, "no model yet");
  S.saveAiConnection({ model: "llama" });
  assert.deepEqual(S.aiInUse(), {
    use: "custom",
    name: "localhost:1234",
    model: "llama",
    local: true,
    ready: true,
  });
  assert.equal(S.aiInUse().name, "localhost:1234");
  assert.equal(S.aiInUse().local, true);
  // Approve or Auto is one choice for both.
  S.saveAiSettings({ edits: "approve" });
  assert.equal(S.aiState().settings.edits, "approve");

  // Code from before the choice, in another tab, saves its settings with
  // only the fields it knows: the new ones are kept apart and stay.
  storage.setItem(
    "faden.ai.settings",
    JSON.stringify({ model: "anthropic/claude-haiku-5.5", edits: "auto" }),
  );
  assert.equal(S.aiState().connection.model, "llama");
  assert.equal(S.aiState().settings.model, "anthropic/claude-haiku-5.5");

  // The provider in use is the other service, with its own key.
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, ...init });
    return {
      status: 200,
      text: async () =>
        JSON.stringify({ choices: [{ message: { content: "{}" } }] }),
    };
  };
  globalThis.location = { origin: "https://writer.example" };
  try {
    await S.aiProvider().complete({ messages: [] });
    assert.equal(sent[0].url, "http://localhost:1234/v1/chat/completions");
    assert.equal(sent[0].headers.Authorization, "Bearer local-key");
    assert.equal(sent[0].redirect, "error");
    // OpenRouter's own, when asked for it.
    await S.aiProvider("openrouter").checkKey();
    assert.equal(sent[1].url, "https://openrouter.ai/api/v1/key");
    assert.equal(sent[1].headers.Authorization, `Bearer ${KEY}`);
    // A list is asked once while the page is open, and again when fresh.
    globalThis.fetch = async (url, init) => {
      sent.push({ url, ...init });
      return {
        status: 200,
        text: async () => JSON.stringify({ data: [{ id: "llama" }] }),
      };
    };
    assert.deepEqual(await S.aiModels("custom"), [{ id: "llama" }]);
    assert.deepEqual(await S.aiModels("custom"), [{ id: "llama" }]);
    assert.equal(sent.length, 3);
    await S.aiModels("custom", true);
    assert.equal(sent.length, 4);
  } finally {
    delete globalThis.fetch;
    delete globalThis.location;
  }

  // Back to OpenRouter: its key and model were never touched.
  S.saveAiConnection({ use: "openrouter" });
  assert.equal(S.aiState().key, KEY);
  assert.equal(S.aiState().customKey, "local-key");
  assert.equal(S.aiState().connection.address, "http://localhost:1234/v1");
  assert.equal(S.aiInUse().name, "OpenRouter");
  assert.equal(S.aiInUse().local, false);

  // A refused save of the service still counts in this tab, there too.
  storage.refuse = true;
  assert.throws(
    () => S.saveAiConnection({ use: "custom" }),
    (e) => e instanceof S.AiSaveError,
  );
  assert.equal(S.aiState().connection.use, "custom");
  assert.match(S.aiState().unsaved.connection, /storage is full/);
  assert.equal(S.aiInUse().name, "localhost:1234");
  assert.equal(
    JSON.parse(storage.getItem("faden.ai.provider")).use,
    "openrouter",
  );
  storage.refuse = false;
  S.saveAiConnection({ use: "custom" });
  assert.equal(S.aiState().unsaved.connection, null);
  S.saveAiKey(null, "custom");
  assert.equal(storage.getItem("faden.ai.customKey"), null);
  delete globalThis.localStorage;
});
