// Settings → AI's choice of service: another service that speaks the OpenAI
// API (src/core/openAiCompatible.ts), its address (src/core/aiAddress.ts),
// the lists of models, and what is stored for it. No network and no real
// key: a fake request function and a fake localStorage stand in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./load-ts.js";

const AI = await loadTs("core/ai.ts");
const { aiAddress } = await loadTs("core/aiAddress.ts");
const { openAiCompatible, jsonIn, fits } = await loadTs(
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

/** Calls `complete` as the engine's retries do, until it answers or fails
 *  for good; every refusal on the way must be worth trying again at once. */
async function asTheEngineRetries(ai, ask = ASK, most = 6) {
  for (let call = 1; ; call++) {
    try {
      return await ai.complete(ask);
    } catch (e) {
      if (!e.retryable || call >= most) throw e;
      assert.equal(e.retryAfter, 0, "tried again at once");
    }
  }
}

test("a service that refuses the schema is asked for a JSON object, then in words, one request per call, and that is remembered", async () => {
  const memory = new Map();
  // Refuses json_schema, takes json_object.
  const { ai, sent } = other(
    (url, init) =>
      JSON.parse(init.body).response_format?.type === "json_schema"
        ? refuse("response_format json_schema is not supported")
        : reply('{"edits":[]}'),
    { memory },
  );
  // One call, one request: the refusal is worth trying again at once.
  const refused = await failsWith(ai.complete(ASK), "other");
  assert.equal(refused.retryable, true);
  assert.equal(refused.retryAfter, 0);
  assert.match(refused.message, /It said: response_format json_schema/);
  assert.equal(sent.length, 1);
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
  assert.deepEqual((await asTheEngineRetries(words.ai)).data, { edits: [] });
  assert.equal(words.sent.length, 3);
  assert.equal(words.sent[2].body.response_format, undefined);
  assert.match(words.sent[2].body.messages[0].content, /JSON Schema/);
  // Without a system message, the rule comes as one.
  const bare = other((url, init) =>
    JSON.parse(init.body).response_format
      ? refuse("no")
      : reply('{"edits":[]}'),
  );
  await asTheEngineRetries(bare.ai, { ...ASK, messages: [ASK.messages[1]] });
  assert.equal(bare.sent[2].body.messages[0].role, "system");
  assert.deepEqual(bare.sent[2].body.messages[1], ASK.messages[1]);

  // Two requests refused at once step down once, not twice.
  const both = new Map();
  let release;
  const gate = new Promise((done) => (release = done));
  const at = other(
    async (url, init) => {
      await gate;
      return JSON.parse(init.body).response_format?.type === "json_schema"
        ? refuse("json_schema is not supported")
        : reply('{"edits":[]}');
    },
    { memory: both },
  );
  const two = [at.ai.complete(ASK), at.ai.complete(ASK)].map((p) =>
    p.catch((e) => e),
  );
  release();
  await Promise.all(two);
  assert.deepEqual(both.get("small-model"), { form: 1, tokens: "max_tokens" });
});

test("a service that wants max_completion_tokens gets it, in the same form; one that refuses that too gets no limit", async () => {
  const { ai, sent } = other((url, init) =>
    "max_tokens" in JSON.parse(init.body)
      ? refuse(
          "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
        )
      : reply('{"edits":[]}'),
  );
  await asTheEngineRetries(ai);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].body.max_completion_tokens, 100);
  assert.equal(sent[1].body.max_tokens, undefined);
  assert.equal(sent[1].body.response_format.type, "json_schema");
  // A limit too large for a small server, by either name: left out.
  const small = other((url, init) => {
    const body = JSON.parse(init.body);
    return "max_tokens" in body || "max_completion_tokens" in body
      ? refuse("max_tokens (100) is larger than the context window")
      : reply('{"edits":[]}');
  });
  await asTheEngineRetries(small.ai);
  assert.equal(small.sent.length, 3);
  assert.equal(small.sent[2].body.max_tokens, undefined);
  assert.equal(small.sent[2].body.max_completion_tokens, undefined);
  assert.equal(small.sent[2].body.response_format.type, "json_schema");
});

test("each call makes one request; a service that refuses everything fails for good once nothing is left to try", async () => {
  const { ai, sent } = other(() =>
    refuse(`Bad request, max_tokens or whatever, and your key ${KEY}`),
  );
  // Two token names, two simpler forms: then a failure not worth trying
  // again, with the service's own words and never the key.
  const error = await failsWith(asTheEngineRetries(ai, ASK, 10), "other");
  assert.equal(sent.length, 5);
  assert.match(
    error.message,
    /api\.example\.com couldn’t answer\. It said: Bad request/,
  );
  assert.equal(error.retryable, false);
  // Without a schema there is nothing to step down to: once.
  const plain = other(() => refuse("Bad request"));
  await failsWith(plain.ai.complete({ messages: ASK.messages }), "other");
  assert.equal(plain.sent.length, 1);
  // Its own words in another shape: {"error": "…"}.
  const shaped = other(() => ({
    status: 400,
    body: { error: "invalid options: num_ctx must be positive" },
  }));
  const said = await failsWith(
    shaped.ai.complete({ messages: ASK.messages }),
    "other",
  );
  assert.match(said.message, /It said: invalid options: num_ctx/);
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
  assert.equal(error.unreadable, true);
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
  assert.match(refused.message, /often a setting called CORS/);
  assert.match(refused.message, /this app at https:\/\/writer\.example\./);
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

test("a service without a list of models still answers Connect: it has none, and a model is typed; a refused key or a failure still fails", async () => {
  for (const status of [404, 405, 501]) {
    const { ai, sent } = other(() => refuse("Not Found", status));
    assert.deepEqual(await ai.models(), [], `status ${status}`);
    assert.deepEqual(await ai.checkKey(), { creditLeft: null });
    // Only the list was asked for: nothing of the writing.
    assert.ok(sent.every((r) => r.method === "GET" && r.body === undefined));
  }
  await failsWith(other(() => refuse("no", 401)).ai.checkKey(), "key-refused");
  await failsWith(other(() => refuse("down", 500)).ai.checkKey(), "other");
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
  assert.equal(sent[0].redirect, "error");
  // Its other requests refuse redirects too.
  await ai.checkKey().catch(() => {});
  await ai.complete({ messages: [] }).catch(() => {});
  assert.equal(sent.length, 3);
  assert.ok(sent.every((r) => r.redirect === "error"));
  const down = openRouter({
    http: fakeHttp(() => ({ fail: true })).http,
    key: () => null,
    model: () => "m",
  });
  await failsWith(down.models(), "offline");
});

test("a looser reply still goes through the proofread's own checks", async () => {
  const markdown = "Teh cat sat.";
  const fixes = {
    fixes: [
      { n: 1, text: "The cat sat." },
      // No such sentence: left out.
      { n: 7, text: "A dog sat." },
    ],
  };
  // Each step down: the service refuses every form more exact than `takes`.
  const forms = ["json_schema", "json_object", "words"];
  for (const takes of forms) {
    const { ai, sent } = other((url, init) => {
      const asked = JSON.parse(init.body).response_format?.type ?? "words";
      if (forms.indexOf(asked) < forms.indexOf(takes))
        return refuse("response_format is not supported");
      return reply(
        asked === "words"
          ? `Sure:\n${JSON.stringify(fixes)}`
          : JSON.stringify(fixes),
      );
    });
    // Through the engine, whose retries take the simpler ways.
    const result = await P.proofread(ai, markdown, { wait: async () => {} });
    assert.deepEqual(
      sent.map((r) => r.body.response_format?.type ?? "words"),
      forms.slice(0, forms.indexOf(takes) + 1),
      takes,
    );
    assert.deepEqual(
      result.edits.map((e) => [e.from, e.to, e.replacement]),
      [[0, 3, "The"]],
      takes,
    );
    assert.equal(result.failures.length, 0, takes);
    // The shape in words names the sentences' fixes.
    if (takes === "words")
      assert.match(sent.at(-1).body.messages[0].content, /"fixes"/);
  }

  // A reply without "fixes" is unreadable, never "nothing found".
  const { ai } = other(() => reply(JSON.stringify({ edits: [] })));
  const result = await P.proofread(ai, markdown, { wait: async () => {} });
  assert.deepEqual(result.edits, []);
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0].error.message, /couldn’t be read/);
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

test("what earlier versions stored is read in: an OpenRouter setup, and the one other service of the first choice, keys where they were", async () => {
  const storage = new FakeStorage();
  globalThis.localStorage = storage;
  // As the first version (one of two) left them: OpenRouter set up, and
  // another service in use.
  storage.setItem("faden.ai.key", KEY);
  storage.setItem(
    "faden.ai.settings",
    JSON.stringify({ model: "openai/gpt-5.4-mini", edits: "auto" }),
  );
  storage.setItem(
    "faden.ai.provider",
    JSON.stringify({
      use: "custom",
      address: "http://localhost:1234/v1",
      model: "llama",
    }),
  );
  storage.setItem("faden.ai.customKey", "local-key");
  const S = await loadTs("platform/ai.ts");
  assert.equal(S.AI_PROVIDERS_KEY, "faden.ai.providers");
  assert.equal(S.keyName("openrouter"), "faden.ai.key");
  assert.equal(S.keyName("custom"), "faden.ai.customKey");
  assert.equal(S.keyName("ab12"), "faden.ai.key.ab12");
  const state = S.aiState();
  assert.deepEqual(state.providers, [
    {
      id: "custom",
      kind: "openai",
      name: "",
      address: "http://localhost:1234/v1",
      model: "llama",
    },
    { id: "openrouter", kind: "openrouter" },
  ]);
  assert.deepEqual(state.keys, { custom: "local-key", openrouter: KEY });
  assert.deepEqual(state.settings, {
    model: "openai/gpt-5.4-mini",
    edits: "auto",
  });
  assert.deepEqual(S.aiInUse(), {
    id: "custom",
    name: "localhost:1234",
    model: "llama",
    local: true,
    ready: true,
  });
  assert.equal(S.aiNextAfter("custom").id, "openrouter");
  // Nothing was written by reading.
  assert.deepEqual([...storage.items.keys()].sort(), [
    "faden.ai.customKey",
    "faden.ai.key",
    "faden.ai.provider",
    "faden.ai.settings",
  ]);

  // The first change stores the list; the keys stay where they were.
  S.moveAiProvider("openrouter", 0);
  assert.deepEqual(
    JSON.parse(storage.getItem("faden.ai.providers")).map((p) => p.id),
    ["openrouter", "custom"],
  );
  assert.equal(S.aiInUse().id, "openrouter");
  assert.equal(storage.getItem("faden.ai.key"), KEY);
  assert.equal(storage.getItem("faden.ai.customKey"), "local-key");
  // From now on the list counts, whatever the first version's choice says.
  storage.setItem(
    "faden.ai.provider",
    JSON.stringify({ use: "custom", address: "https://x.example/v1" }),
  );
  assert.equal(S.aiState().providers[1].address, "http://localhost:1234/v1");

  // Older code in another tab saves its settings with only the fields it
  // knows: the list is kept apart and stays.
  storage.setItem(
    "faden.ai.settings",
    JSON.stringify({ model: "anthropic/claude-haiku-5.5", edits: "approve" }),
  );
  assert.equal(S.aiState().providers.length, 2);
  assert.equal(S.aiState().settings.model, "anthropic/claude-haiku-5.5");

  // More OpenAI-compatible providers, each with its own key and name.
  const a = S.addAiProvider("openai");
  const b = S.addAiProvider("openai");
  assert.notEqual(a, b);
  assert.equal(S.aiState().providers.length, 4);
  S.updateAiProvider(a, {
    name: "Work server",
    address: "https://a.example/v1",
    model: "m-a",
  });
  S.saveAiKey("key-a", a);
  assert.equal(storage.getItem(`faden.ai.key.${a}`), "key-a");
  assert.equal(S.aiDescribe(S.aiState().providers[2]).name, "Work server");
  assert.equal(S.aiDescribe(S.aiState().providers[3]).ready, false);
  // Order: move to the top, and the first set up is in use.
  S.moveAiProvider(a, 0);
  assert.equal(S.aiInUse().id, a);
  assert.equal(S.aiNextAfter(a).id, "openrouter");
  // Removing one removes its key from this device.
  S.removeAiProvider(a);
  assert.equal(storage.getItem(`faden.ai.key.${a}`), null);
  assert.equal(S.aiInUse().id, "openrouter");
  // Without OpenRouter's key, the next set up one is in use.
  S.saveAiKey(null);
  assert.equal(S.aiInUse().id, "custom");
  assert.equal(S.aiNextAfter("custom"), null, "none other set up");

  // A provider proofreads with what it has: the OpenAI-compatible one with
  // its own key; OpenRouter, when asked for, with its own.
  S.saveAiKey(KEY);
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
    await S.aiProvider("custom").complete({ messages: [] });
    assert.equal(sent[0].url, "http://localhost:1234/v1/chat/completions");
    assert.equal(sent[0].headers.Authorization, "Bearer local-key");
    assert.equal(sent[0].redirect, "error");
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

  // A refused save of the list still counts in this tab.
  storage.refuse = true;
  assert.throws(
    () => S.moveAiProvider("custom", 0),
    (e) => e instanceof S.AiSaveError,
  );
  assert.equal(S.aiState().providers[0].id, "custom");
  assert.deepEqual(
    S.aiState().unsaved.map((u) => u.what),
    ["providers"],
  );
  storage.refuse = false;
  S.moveAiProvider("custom", 0);
  assert.deepEqual(S.aiState().unsaved, []);
  delete globalThis.localStorage;
});

test("with nothing stored, OpenRouter is the one provider, not set up; a list stored is read as stored", () => {
  assert.deepEqual(AI.aiProvidersBefore(AI.readAiConnection(null)), [
    { id: "openrouter", kind: "openrouter" },
  ]);
  // The first version's choice, with OpenRouter in use: OpenRouter first.
  assert.deepEqual(
    AI.aiProvidersBefore(
      AI.readAiConnection({ use: "openrouter", address: "https://a/v1" }),
    ).map((p) => p.id),
    ["openrouter", "custom"],
  );
  for (const junk of [null, "x", {}, 3])
    assert.equal(AI.readAiProviders(junk), null);
  assert.deepEqual(
    AI.readAiProviders([
      { id: "openrouter", kind: "openrouter" },
      { id: "openrouter", kind: "openrouter" },
      {
        id: "a1",
        kind: "openai",
        name: "N",
        address: " https://a/v1 ",
        model: " m ",
      },
      { id: "a1", kind: "openai" },
      { id: "bad id!", kind: "openai" },
      { id: "openrouter", kind: "openai" },
      { id: "x", kind: "other" },
      "junk",
    ]),
    [
      { id: "openrouter", kind: "openrouter" },
      {
        id: "a1",
        kind: "openai",
        name: "N",
        address: "https://a/v1",
        model: "m",
      },
    ],
  );
  assert.deepEqual(AI.readAiProviders([]), []);
});

test("a reply in another shape, or cut off, is never read as one that found nothing", async () => {
  // The request echoed back, valid JSON in the wrong shape.
  for (const content of [
    '{"blocks":[{"n":1,"text":"Teh cat."}]}',
    '{"edits":"none"}',
    '{"edits":{"block":1}}',
    "[]",
  ]) {
    const { ai } = other(() => reply(content));
    const error = await failsWith(ai.complete(ASK), "other");
    assert.match(error.message, /couldn’t be read/, content);
  }
  // Cut off: a part that parses on its own isn't taken for the reply.
  const cut = other(() =>
    reply('[{"edits":[]},{"edits":[{"block":1,', { finish_reason: "length" }),
  );
  await failsWith(cut.ai.complete(ASK), "cut-off");
  const prose = other(() =>
    reply('Sure: {"edits":[]} and then', { finish_reason: "length" }),
  );
  await failsWith(prose.ai.complete(ASK), "cut-off");
  // Cut off, but whole: read.
  const whole = other(() => reply('{"edits":[]}', { finish_reason: "length" }));
  assert.deepEqual((await whole.ai.complete(ASK)).data, { edits: [] });
  // Through the engine: the whole page fails, it doesn't finish empty.
  const echo = other((url, init) =>
    reply(JSON.parse(init.body).messages.at(-1).content),
  );
  const result = await P.proofread(echo.ai, "Teh cat.", {
    wait: async () => {},
  });
  assert.equal(result.answered, 0);
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0].error.message, /couldn’t be read/);
  // The check itself.
  assert.equal(fits({ edits: [] }, SCHEMA.schema), true);
  assert.equal(fits({ edits: [], more: 1 }, SCHEMA.schema), true);
  assert.equal(fits({}, SCHEMA.schema), false);
  assert.equal(fits({ edits: 3 }, SCHEMA.schema), false);
  assert.equal(fits({ a: 1 }, { type: "object" }), true);
});

test("a proofread never sends more requests than the engine's cap, however the service refuses", async () => {
  // Each request refused as it was put until no form is left, and then
  // a passing failure (503), which the engine tries again: each step down
  // is one of the engine's tries, so the requests that carry the text stay
  // within its cap. (Stepping down inside one call made several requests
  // for each of the engine's, about four times its cap.)
  const markdown = Array.from(
    { length: 40 },
    (_, i) => `Paragraph ${i} ${"word ".repeat(120)}`,
  ).join("\n\n");
  const pieces = P.proofreadPieces(P.proofreadBlocks(markdown)).length;
  assert.ok(pieces > 1, "several pieces");
  const { ai, sent } = other((url, init) =>
    JSON.parse(init.body).response_format
      ? refuse("response_format is not supported")
      : { status: 503, body: { error: { message: "Overloaded" } } },
  );
  const result = await P.proofread(ai, markdown, { wait: async () => {} });
  assert.equal(result.answered, 0);
  assert.ok(sent.length <= P.maxRequests(pieces), `${sent.length} requests`);
  assert.ok(sent.every((r) => r.url.endsWith("/chat/completions")));
});

// A guard, not a change: it held before steps down became the engine's tries.
test("a proofread stopped after a refusal sends nothing more", async () => {
  const controller = new AbortController();
  const { ai, sent } = other(() => {
    controller.abort();
    return refuse("json_schema is not supported");
  });
  await assert.rejects(
    P.proofread(ai, "Teh cat.", {
      signal: controller.signal,
      wait: async () => {},
    }),
    (e) => e.kind === "aborted",
  );
  assert.equal(sent.length, 1);
});

test("loopback look-alikes are refused; other spellings of this computer are read as it", () => {
  for (const typed of [
    "http://[::1]:8080/v1",
    "http://localhost.:8080/v1",
    "http://localhost.example:8080/v1",
    "http://127.0.0.2:8080/v1",
    "http://0.0.0.0:8080/v1",
  ])
    assert.equal(aiAddress(typed).ok, false, typed);
  // The browser reads these as 127.0.0.1 or localhost, and so does Faden:
  // the request goes where the content security policy allows.
  for (const [typed, base] of [
    ["http://127.1:8080/v1", "http://127.0.0.1:8080/v1"],
    ["http://0x7f000001:8080/v1", "http://127.0.0.1:8080/v1"],
    ["http://LOCALHOST:8080/v1", "http://localhost:8080/v1"],
    ["http://%6cocalhost:8080/v1", "http://localhost:8080/v1"],
  ]) {
    const read = aiAddress(typed);
    assert.equal(read.ok, true, typed);
    assert.equal(read.base, base, typed);
    assert.equal(read.local, true, typed);
  }
});

test("a proofread keeps the address and key it started with, whatever is typed meanwhile", async () => {
  const storage = new FakeStorage();
  globalThis.localStorage = storage;
  const S = await loadTs("platform/ai.ts");
  S.saveAiProviders([
    {
      id: "p1",
      kind: "openai",
      name: "",
      address: "https://a.example/v1",
      model: "m",
    },
    { id: "openrouter", kind: "openrouter" },
  ]);
  S.saveAiKey("key-for-a", "p1");
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, auth: init.headers.Authorization });
    return {
      status: 200,
      text: async () =>
        JSON.stringify({ choices: [{ message: { content: "{}" } }] }),
    };
  };
  try {
    const running = S.aiProvider();
    await running.complete({ messages: [] });
    // Settings changed while it runs: another address, another key.
    S.updateAiProvider("p1", { address: "https://b.example/v1" });
    S.saveAiKey("key-for-b", "p1");
    await running.complete({ messages: [] });
    assert.deepEqual(sent, [
      {
        url: "https://a.example/v1/chat/completions",
        auth: "Bearer key-for-a",
      },
      {
        url: "https://a.example/v1/chat/completions",
        auth: "Bearer key-for-a",
      },
    ]);
    // The next proofread goes to the new one.
    await S.aiProvider().complete({ messages: [] });
    assert.deepEqual(sent[2], {
      url: "https://b.example/v1/chat/completions",
      auth: "Bearer key-for-b",
    });
    // OpenRouter's too: its key as it was when the proofread started.
    S.saveAiKey("sk-or-first");
    const openRouterRun = S.aiProvider("openrouter");
    S.saveAiKey("sk-or-second");
    await openRouterRun.checkKey();
    assert.equal(sent[3].auth, "Bearer sk-or-first");
  } finally {
    delete globalThis.fetch;
    delete globalThis.localStorage;
  }
});
