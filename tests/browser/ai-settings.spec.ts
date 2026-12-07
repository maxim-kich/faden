import { test, expect, type Locator, type Page, type Route } from "./test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { backUp, storedEntries } from "./helpers";

// A made-up key: OpenRouter is never asked for real. Each test answers its
// requests itself.
const KEY = "sk-or-v1-test-key-not-real-0123456789";

async function start(page: Page) {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
}
async function openAi(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("tab", { name: "AI", exact: true }).click();
  await expect(
    dialog.getByRole("heading", { name: "AI proofreading" }),
  ).toBeVisible();
  return dialog;
}

/** The key field of the service shown. */
const keyField = (dialog: Locator) =>
  dialog.getByLabel(/^Key( \(optional\))?$/);
/** Types a key and presses Enter, which saves it: a key is saved when the
 *  writer leaves the field, presses Enter or Connect, never half-typed. */
async function typeKey(dialog: Locator, key: string) {
  await keyField(dialog).fill(key);
  await keyField(dialog).press("Enter");
}
/** The model's button, which opens the list. */
const modelButton = (dialog: Locator) =>
  dialog.getByRole("combobox", { name: "Model" });
async function chooseService(dialog: Locator, name: string) {
  await dialog.getByText(name, { exact: true }).click();
  await expect(
    dialog.getByRole("radio", { name: new RegExp(`^${name}`) }),
  ).toBeChecked();
}
/** OpenRouter's list of models, in its own shape. */
const OPENROUTER_MODELS = {
  data: [
    { id: "zeta/large", name: "Zeta: Large" },
    { id: "anthropic/claude-haiku-5.5", name: "Anthropic: Claude Haiku 5.5" },
    { id: "openai/gpt-5.4-mini", name: "OpenAI: GPT-5.4 Mini" },
    { id: "alpha/tiny", name: "Alpha: Tiny" },
  ],
};

/** Answers every request to OpenRouter with `answer` and counts them. A
 *  page on another address asks first whether it may send the key. */
function answerOpenRouter(page: Page, answer: (route: Route) => unknown) {
  const asked: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).host === "openrouter.ai")
      asked.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Title",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
  return {
    asked: () => asked.filter((r) => !r.startsWith("OPTIONS")),
    ready: page.route("https://openrouter.ai/**", (route) =>
      route.request().method() === "OPTIONS"
        ? route.fulfill({ status: 204, headers: cors })
        : answer(route),
    ),
    json: (route: Route, status: number, body: unknown) =>
      route.fulfill({
        status,
        headers: cors,
        contentType: "application/json",
        body: JSON.stringify(body),
      }),
  };
}

test("the key is kept on this device, hidden until shown, and can be removed", async ({
  page,
}) => {
  await start(page);
  let dialog = await openAi(page);
  // OpenRouter is the service until another is chosen, and the screen says
  // in one line where the text goes.
  await expect(
    dialog.getByRole("radio", { name: /^OpenRouter/ }),
  ).toBeChecked();
  await expect(
    dialog.getByText(
      "Your text goes to OpenRouter only when you start a proofread, and only to models that don’t keep it.",
    ),
  ).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: "Learn more" }),
  ).toHaveAttribute("href", /docs\/user\/ai\.md$/);
  const key = keyField(dialog);
  await expect(key).toHaveAttribute("type", "password");
  await expect(dialog.getByRole("button", { name: "Connect" })).toBeDisabled();
  await expect(dialog.getByRole("status")).toHaveText("Not connected");
  await expect(
    dialog.getByRole("button", { name: "Remove key" }),
  ).toBeDisabled();
  await key.fill(KEY);
  await expect(dialog.getByRole("status")).toHaveText("Not checked yet");
  await dialog.getByRole("button", { name: "Show key" }).click();
  await expect(key).toHaveAttribute("type", "text");
  await dialog.getByRole("button", { name: "Hide key" }).click();
  await expect(key).toHaveAttribute("type", "password");

  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  dialog = await openAi(page);
  await expect(keyField(dialog)).toHaveValue(KEY);
  await expect(keyField(dialog)).toHaveAttribute("type", "password");
  // The key is never in the page's markup, where CSS could match it.
  expect(await page.content()).not.toContain(KEY);
  await expect(keyField(dialog)).not.toHaveAttribute("value");
  await dialog.getByRole("button", { name: "Remove key" }).click();
  await expect(keyField(dialog)).toHaveValue("");
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  dialog = await openAi(page);
  await expect(keyField(dialog)).toHaveValue("");
});

test("a key is saved once it is typed, never half-typed", async ({ page }) => {
  await start(page);
  const dialog = await openAi(page);
  const stored = () =>
    page.evaluate(() => localStorage.getItem("faden.ai.key"));
  await keyField(dialog).pressSequentially("sk-or-half");
  expect(await stored()).toBeNull();
  // Connect can be pressed at once, and saves it first.
  await expect(dialog.getByRole("button", { name: "Connect" })).toBeEnabled();
  // Leaving the field saves it.
  await keyField(dialog).press("Tab");
  await expect.poll(stored).toBe("sk-or-half");
  // Closing Settings while typing saves what was typed.
  await keyField(dialog).fill(KEY);
  expect(await stored()).toBe("sk-or-half");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect.poll(stored).toBe(KEY);
});

test("Connect says whether OpenRouter takes the key, and when it can't be reached", async ({
  page,
}) => {
  let next: "ok" | "refused" | "offline" = "ok";
  const openRouter = answerOpenRouter(page, (route) => {
    // Connected, the list of models is asked for at once, without the key.
    if (new URL(route.request().url()).pathname === "/api/v1/models") {
      expect(route.request().headers()["authorization"]).toBeUndefined();
      return openRouter.json(route, 200, OPENROUTER_MODELS);
    }
    expect(route.request().headers()["authorization"]).toBe(`Bearer ${KEY}`);
    if (next === "offline") return route.abort("internetdisconnected");
    if (next === "refused")
      return openRouter.json(route, 401, {
        error: { code: 401, message: "User not found." },
      });
    return openRouter.json(route, 200, {
      data: { label: "sk-or-v1-tes…", limit: 5, limit_remaining: 4.5 },
    });
  });
  await openRouter.ready;
  await start(page);
  const dialog = await openAi(page);
  await typeKey(dialog, KEY);
  await dialog.getByText("Auto", { exact: true }).click();
  // Typing a key and choosing never asks OpenRouter anything.
  expect(openRouter.asked()).toEqual([]);

  const connect = dialog.getByRole("button", { name: "Connect" });
  const status = dialog.getByRole("status");
  await connect.click();
  await expect(status).toHaveText("Connected · $4.50 left");
  expect(openRouter.asked()).toContain("GET /api/v1/key");

  next = "refused";
  await connect.click();
  await expect(status).toHaveText(
    "OpenRouter didn’t accept the key in Settings → AI.",
  );

  next = "offline";
  await connect.click();
  await expect(status).toHaveText(
    "Couldn’t reach OpenRouter. Check your internet connection.",
  );
  // A changed key clears what was found about the old one.
  await typeKey(dialog, `${KEY}x`);
  await expect(status).toHaveText("Not checked yet");
  expect(
    openRouter.asked().filter((r) => r === "GET /api/v1/key"),
  ).toHaveLength(3);
});

test("the model is chosen from OpenRouter's list, a few recommended first, or typed when it isn't there", async ({
  page,
}) => {
  let listing: "ok" | "down" = "ok";
  const openRouter = answerOpenRouter(page, (route) => {
    const url = new URL(route.request().url());
    expect(url.pathname).toBe("/api/v1/models");
    // The list is public: the key isn't sent for it.
    expect(route.request().headers()["authorization"]).toBeUndefined();
    expect(url.searchParams.get("supported_parameters")).toBe(
      "structured_outputs",
    );
    return listing === "down"
      ? route.abort("internetdisconnected")
      : openRouter.json(route, 200, OPENROUTER_MODELS);
  });
  await openRouter.ready;
  await start(page);
  let dialog = await openAi(page);
  await typeKey(dialog, KEY);
  const model = modelButton(dialog);
  // The model's id, as the service names it in a request.
  await expect(model).toHaveText("anthropic/claude-haiku-5.5");
  await model.click();
  const list = page.getByRole("listbox");
  const recommended = page.getByRole("group", { name: "Recommended" });
  await expect(recommended.getByRole("option")).toHaveText([
    /Claude Haiku 5\.5/,
    /GPT-5\.4 Mini/,
  ]);
  await expect(
    page.getByRole("group", { name: "All models" }).getByRole("option"),
  ).toHaveText([/Alpha: Tiny/, /Zeta: Large/]);
  // Searching by name or id.
  const search = page.getByRole("combobox", { name: "Search or type a model" });
  await search.fill("tiny");
  await expect(list.getByRole("option")).toHaveText([
    /Alpha: Tiny/,
    "Use “tiny”",
  ]);
  await list.getByRole("option", { name: /Alpha: Tiny/ }).click();
  await expect(list).toHaveCount(0);
  await expect(model).toHaveText("alpha/tiny");
  expect(openRouter.asked()).toEqual(["GET /api/v1/models"]);
  // A model that isn't listed, typed.
  await model.click();
  await page
    .getByRole("combobox", { name: "Search or type a model" })
    .fill("new/model-2");
  await page.getByRole("option", { name: "Use “new/model-2”" }).click();
  await expect(model).toHaveText("new/model-2");
  // Asked once while the page is open.
  expect(openRouter.asked()).toEqual(["GET /api/v1/models"]);

  // No list (no connection): the model is typed.
  listing = "down";
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  dialog = await openAi(page);
  await expect(modelButton(dialog)).toHaveText("new/model-2");
  await modelButton(dialog).click();
  await expect(page.getByText(/The list couldn’t be loaded/)).toBeVisible();
  await page
    .getByRole("combobox", { name: "Search or type a model" })
    .fill("z-ai/glm-5.3-flash");
  await page.keyboard.press("Enter");
  await expect(modelButton(dialog)).toHaveText("z-ai/glm-5.3-flash");
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  dialog = await openAi(page);
  await expect(modelButton(dialog)).toHaveText("z-ai/glm-5.3-flash");
});

test("the model and the choice of edits are kept on this device, from the keyboard", async ({
  page,
}) => {
  const openRouter = answerOpenRouter(page, (route) =>
    openRouter.json(route, 200, OPENROUTER_MODELS),
  );
  await openRouter.ready;
  await start(page);
  let dialog = await openAi(page);
  const approve = dialog.getByRole("radio", { name: /Approve/ });
  const auto = dialog.getByRole("radio", { name: /Auto/ });
  await expect(approve).toBeChecked();
  // The choice of service, from the keyboard: arrows move it.
  await dialog.getByRole("radio", { name: /^OpenRouter/ }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    dialog.getByRole("radio", { name: /^Other service/ }),
  ).toBeChecked();
  await expect(dialog.getByLabel("Address")).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(
    dialog.getByRole("radio", { name: /^OpenRouter/ }),
  ).toBeChecked();
  // The model, from the keyboard: open, search, pick.
  await modelButton(dialog).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("combobox", { name: "Search or type a model" }),
  ).toBeFocused();
  await page.keyboard.type("gpt");
  await page.keyboard.press("Enter");
  await expect(modelButton(dialog)).toBeFocused();
  await expect(modelButton(dialog)).toHaveText("openai/gpt-5.4-mini");
  // Escape closes the list, not Settings.
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await auto.focus();
  await page.keyboard.press("Space");
  await expect(auto).toBeChecked();
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  dialog = await openAi(page);
  await expect(modelButton(dialog)).toHaveText("openai/gpt-5.4-mini");
  await expect(dialog.getByRole("radio", { name: /Auto/ })).toBeChecked();
});

test("a save this device refuses says so", async ({ page }) => {
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === "faden.ai.key")
        throw new DOMException(
          "The quota has been exceeded.",
          "QuotaExceededError",
        );
      return setItem.call(this, key, value);
    };
  });
  await start(page);
  const dialog = await openAi(page);
  await typeKey(dialog, KEY);
  const alert = dialog.getByRole("alert");
  await expect(alert).toHaveText(
    "The OpenRouter key isn’t saved. This browser didn’t let Faden save it, because its storage is full. It is kept until Faden closes.",
  );
  await expect(alert).not.toContainText(KEY);
  // What was typed still counts until the page closes.
  await expect(keyField(dialog)).toHaveValue(KEY);
  // A later save of the other settings, which storage takes, doesn't hide
  // that the key isn't saved.
  await dialog.getByRole("radio", { name: /Auto/ }).check();
  await expect(alert).toHaveCount(1);
  await expect(alert).toContainText("The OpenRouter key isn’t saved.");
  // It keeps saying so after leaving the section and coming back.
  await dialog.getByRole("tab", { name: "About", exact: true }).click();
  await dialog.getByRole("tab", { name: "AI", exact: true }).click();
  await expect(alert).toContainText("The OpenRouter key isn’t saved.");
  await expect(keyField(dialog)).toHaveValue(KEY);

  // Another tab saves a key of its own: that one is in use here now, and
  // nothing here is unsaved any more.
  const other = await page.context().newPage();
  await other.goto("/");
  await expect(other.locator(".tiptap")).toBeVisible();
  const there = await openAi(other);
  await typeKey(there, `${KEY}-b`);
  await expect(there.getByRole("alert")).toHaveCount(0);
  await other.close();
  await expect(keyField(dialog)).toHaveValue(`${KEY}-b`);
  await expect(alert).toHaveCount(0);
});

test("with Settings open in two tabs, each shows the keys and the service in use", async ({
  page,
}) => {
  await start(page);
  const here = await openAi(page);
  const field = keyField(here);
  // The cursor stays in the field after typing, and after Enter saves it.
  await field.fill(KEY);
  await field.press("Enter");
  await expect(field).toBeFocused();

  const other = await page.context().newPage();
  await other.goto("/");
  await expect(other.locator(".tiptap")).toBeVisible();
  const there = await openAi(other);
  await expect(keyField(there)).toHaveValue(KEY);
  await there.getByRole("button", { name: "Remove key" }).click();
  await expect(field).toHaveValue("");
  await expect(here.getByRole("button", { name: "Connect" })).toBeDisabled();
  await typeKey(there, `${KEY}-b`);
  await expect(field).toHaveValue(`${KEY}-b`);
  // Typing here goes on from the key in use.
  await field.press("End");
  await field.press("c");
  await field.press("Enter");
  await expect(keyField(there)).toHaveValue(`${KEY}-bc`);
  // Another service chosen there, with its own key and address, shows here.
  await chooseService(there, "Other service");
  await there.getByLabel("Address").fill("https://api.example.com/v1");
  await typeKey(there, "other-key-1");
  await expect(
    here.getByRole("radio", { name: /^Other service/ }),
  ).toBeChecked();
  await expect(here.getByLabel("Address")).toHaveValue(
    "https://api.example.com/v1",
  );
  await expect(keyField(here)).toHaveValue("other-key-1");
  await chooseService(there, "OpenRouter");
  await expect(keyField(here)).toHaveValue(`${KEY}-bc`);
  await other.close();
});

test("a change in another tab counts here, also after Settings was closed", async ({
  page,
}) => {
  await start(page);
  let dialog = await openAi(page);
  await typeKey(dialog, KEY);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const other = await page.context().newPage();
  await other.goto("/");
  await expect(other.locator(".tiptap")).toBeVisible();
  const there = await openAi(other);
  await expect(keyField(there)).toHaveValue(KEY);
  await there.getByRole("button", { name: "Remove key" }).click();
  await there.getByRole("radio", { name: /Auto/ }).check();
  await expect(keyField(there)).toHaveValue("");
  await other.close();

  dialog = await openAi(page);
  await expect(keyField(dialog)).toHaveValue("");
  await expect(dialog.getByRole("radio", { name: /Auto/ })).toBeChecked();
  await expect(dialog.getByRole("button", { name: "Connect" })).toBeDisabled();
});

/** Another service at `base`, answering as an OpenAI-compatible one: its
 *  list of models, and proofreads that refuse a JSON schema (as some do)
 *  and take a JSON object. `cors: false` answers without allowing a page's
 *  requests, as many services do. */
function otherService(
  page: Page,
  base: string,
  { cors = true, key = null as string | null } = {},
) {
  const asked: { path: string; body: any; auth?: string }[] = [];
  const allow = cors
    ? {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      }
    : {};
  const json = (route: Route, status: number, body: unknown) =>
    route.fulfill({
      status,
      headers: allow,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  return {
    asked,
    ready: page.route(`${base}/**`, (route) => {
      const request = route.request();
      if (request.method() === "OPTIONS")
        return route.fulfill({ status: 204, headers: allow });
      const path = new URL(request.url()).pathname;
      const auth = request.headers()["authorization"];
      asked.push({ path, body: request.postDataJSON(), auth });
      if (key && auth !== `Bearer ${key}`)
        return json(route, 401, { error: { message: "Invalid API key" } });
      if (path.endsWith("/models"))
        return json(route, 200, {
          object: "list",
          data: [{ id: "local-small" }, { id: "local-large" }],
        });
      const body = request.postDataJSON();
      if (body.response_format?.type === "json_schema")
        return json(route, 400, {
          error: { message: "response_format json_schema is not supported" },
        });
      const blocks: string[] = JSON.parse(
        body.messages.at(-1).content,
      ).blocks.map((b: { text: string }) => b.text);
      const edits = blocks.flatMap((text, i) =>
        text.includes("teh")
          ? [
              {
                block: i + 1,
                original: "teh",
                replacement: "the",
                context: "teh",
                kind: "spelling",
                reason: "Misspelled.",
              },
            ]
          : [],
      );
      return json(route, 200, {
        model: body.model,
        choices: [
          {
            message: {
              content: `\`\`\`json\n${JSON.stringify({ edits })}\n\`\`\``,
            },
            finish_reason: "stop",
          },
        ],
      });
    }),
  };
}

test("another service: its address, its own key and model, Connect, and back to OpenRouter with nothing lost", async ({
  page,
}) => {
  const service = otherService(page, "https://api.example.com/v1", {
    key: "other-key-1",
  });
  await service.ready;
  await start(page);
  const dialog = await openAi(page);
  await typeKey(dialog, KEY);
  await chooseService(dialog, "Other service");
  // Its own key field, empty, and an address that must be https.
  await expect(dialog.getByLabel("Key (optional)")).toHaveValue("");
  const address = dialog.getByLabel("Address");
  await address.fill("http://api.example.com/v1");
  await expect(
    dialog.getByText(/The address has to start with https:\/\//),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Connect" })).toBeDisabled();
  await address.fill("https://api.example.com/v1/");
  await expect(
    dialog.getByText(
      "Your text goes to api.example.com only when you start a proofread. Faden can’t say what that service keeps.",
    ),
  ).toBeVisible();
  // Without its key, the service refuses: said in plain words.
  await dialog.getByRole("button", { name: "Connect" }).click();
  await expect(dialog.getByRole("status")).toHaveText(
    "api.example.com needs a key. Add it in Settings → AI.",
  );
  await typeKey(dialog, "other-key-1");
  await expect(dialog.getByRole("status")).toHaveText("Not checked yet");
  await dialog.getByRole("button", { name: "Connect" }).click();
  await expect(dialog.getByRole("status")).toHaveText("Connected");
  expect(service.asked.at(-1)).toMatchObject({
    path: "/v1/models",
    auth: "Bearer other-key-1",
  });
  await expect(modelButton(dialog)).toHaveText("Choose a model");
  await modelButton(dialog).click();
  await page.getByRole("option", { name: "local-small" }).click();
  await expect(modelButton(dialog)).toHaveText("local-small");
  // No key of either service is in the page's markup or its text.
  const content = await page.content();
  expect(content).not.toContain(KEY);
  expect(content).not.toContain("other-key-1");
  expect(await page.locator("body").innerText()).not.toContain("other-key-1");

  // Back to OpenRouter: its key and model are as they were; and back again.
  await chooseService(dialog, "OpenRouter");
  await expect(keyField(dialog)).toHaveValue(KEY);
  await expect(modelButton(dialog)).toHaveText(
    /claude-haiku-5\.5|Claude Haiku 5\.5/,
  );
  await chooseService(dialog, "Other service");
  await expect(keyField(dialog)).toHaveValue("other-key-1");
  await expect(dialog.getByLabel("Address")).toHaveValue(
    "https://api.example.com/v1/",
  );
  await expect(modelButton(dialog)).toHaveText("local-small");
  // OpenRouter was never asked anything.
  expect(service.asked.every((r) => r.path.startsWith("/v1/"))).toBe(true);
});

test("a proofread with another service steps down to the reply form it takes, and the buttons name it", async ({
  page,
}) => {
  const service = otherService(page, "https://api.example.com/v1");
  await service.ready;
  await start(page);
  const dialog = await openAi(page);
  await chooseService(dialog, "Other service");
  await dialog.getByLabel("Address").fill("https://api.example.com/v1");
  await modelButton(dialog).click();
  await page.getByRole("option", { name: "local-small" }).click();
  await dialog.getByRole("radio", { name: /Auto/ }).check();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const editor = page.locator(".tiptap");
  await editor.fill("I read teh letter.");
  const button = page.getByRole("button", {
    name: "Proofread the whole page with AI",
  });
  await button.hover();
  await expect(page.getByRole("tooltip")).toHaveText(
    "Proofread the whole page with AI: sends it to api.example.com",
  );
  await button.click();
  await expect(editor).toHaveText("I read the letter.");
  const proofreads = service.asked.filter((r) =>
    r.path.endsWith("/chat/completions"),
  );
  // Refused as a schema, taken as a JSON object; no key, as none was set.
  expect(proofreads.map((r) => r.body.response_format?.type)).toEqual([
    "json_schema",
    "json_object",
  ]);
  expect(proofreads.every((r) => r.auth === undefined)).toBe(true);
  expect(proofreads[1].body.provider).toBeUndefined();
  expect(proofreads[1].body.model).toBe("local-small");
});

/** A real server on this computer, as a program that runs a model offers
 *  one: its list of models, with or without allowing a page's requests
 *  (CORS). */
async function serverHere({ cors }: { cors: boolean }) {
  const asked: string[] = [];
  const allow = cors
    ? {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      }
    : {};
  const server = createServer((request, response) => {
    asked.push(`${request.method} ${request.url}`);
    if (request.method === "OPTIONS") {
      response.writeHead(204, allow).end();
      return;
    }
    response
      .writeHead(200, { ...allow, "Content-Type": "application/json" })
      .end(JSON.stringify({ object: "list", data: [{ id: "here-small" }] }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    address: `http://127.0.0.1:${port}/v1`,
    host: `127.0.0.1:${port}`,
    asked,
    close: () => new Promise((done) => server.close(done)),
  };
}

test("a model on this computer is reached without a key; a server or service that doesn't accept the page's requests says so in plain words", async ({
  page,
}) => {
  const open = await serverHere({ cors: true });
  const closed = await serverHere({ cors: false });
  try {
    await start(page);
    const dialog = await openAi(page);
    await chooseService(dialog, "Other service");
    const status = dialog.getByRole("status");
    // A server here that allows the page's requests: no key, plain http.
    await dialog.getByLabel("Address").fill(open.address);
    await expect(
      dialog.getByText(
        `Your text goes to ${open.host} only when you start a proofread. Faden can’t say what that service keeps.`,
      ),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Connect" }).click();
    await expect(status).toHaveText("Connected");
    expect(open.asked).toContain("GET /v1/models");
    await modelButton(dialog).click();
    await page.getByRole("option", { name: "here-small" }).click();
    await expect(modelButton(dialog)).toHaveText("here-small");

    // One that doesn't allow them: the browser refuses its answer.
    await dialog.getByLabel("Address").fill(closed.address);
    await dialog.getByRole("button", { name: "Connect" }).click();
    const origin = await page.evaluate(() => location.origin);
    await expect(status).toHaveText(
      `Couldn’t reach the server at ${closed.host}. Check that it is running and that it accepts requests from this app (${origin}). Some browsers don’t let a web page reach a server on this computer; then use another browser or the desktop app.`,
    );

    // A service elsewhere whose answer the browser refuses fails the same
    // way, without a status: as fetch does, here without the network.
    await page.route("https://api.example.com/**", (route) =>
      route.abort("failed"),
    );
    await dialog.getByLabel("Address").fill("https://api.example.com/v1");
    await dialog.getByRole("button", { name: "Connect" }).click();
    await expect(status).toHaveText(
      "Couldn’t reach api.example.com. Check the address and your internet connection. If both are right, the service may not accept requests from a browser.",
    );
  } finally {
    await open.close();
    await closed.close();
  }
});

test("the key is never in the writing, a backup or an export", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("A short piece.");
  const dialog = await openAi(page);
  await typeKey(dialog, KEY);
  await dialog.getByRole("radio", { name: /Auto/ }).check();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const backup = await backUp(page);
  expect(backup).toContain("A short piece.");
  expect(backup).not.toContain(KEY);
  expect(backup).not.toContain("claude-haiku");

  await page.getByRole("button", { name: "File menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Export…" }).click();
  const exporting = page.getByRole("dialog", { name: "Export" });
  await exporting.getByText("HTML", { exact: true }).click();
  const pending = page.waitForEvent("download");
  await exporting.getByRole("button", { name: "Export", exact: true }).click();
  const chunks: Buffer[] = [];
  for await (const chunk of await (await pending).createReadStream())
    chunks.push(Buffer.from(chunk));
  const html = Buffer.concat(chunks).toString();
  expect(html).toContain("A short piece.");
  expect(html).not.toContain(KEY);

  // Nor anywhere in the database that holds the writing.
  await expect
    .poll(async () => JSON.stringify(await storedEntries(page)))
    .toContain("A short piece.");
  expect(JSON.stringify(await storedEntries(page))).not.toContain(KEY);
});
