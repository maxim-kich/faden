import { test, expect, type Locator, type Page, type Route } from "./test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  backUp,
  savedWorkspace,
  storedEntries,
  viewsCard,
  waitForSave,
} from "./helpers";

/** Proofreading's button: the views card's, or on a phone the formatting
 *  bar's. */
const pageButton = (page: Page) =>
  page
    .getByRole("button", { name: "Proofread the page" })
    .or(viewsCard(page).getByRole("button", { name: "Proofreading" }));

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
    dialog.getByRole("heading", { name: "AI functionality" }),
  ).toBeVisible();
  // Off until the writer turns it on; then the providers show.
  const on = aiSwitch(dialog);
  if ((await on.getAttribute("aria-checked")) !== "true") await on.click();
  await expect(on).toBeChecked();
  return dialog;
}
/** Settings → AI's switch for AI proofreading. */
const aiSwitch = (dialog: Locator) =>
  dialog.getByRole("switch", { name: "Use AI proofreading" });

/** A provider's accordion, by the name it shows. */
const providerItem = (dialog: Locator, name: string) =>
  dialog.locator("li[data-provider]", {
    has: dialog.page().getByRole("button", {
      name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
    }),
  });
/** Opens a provider's accordion, if it is closed, and returns it. */
async function openProvider(dialog: Locator, name: string) {
  const item = providerItem(dialog, name);
  const header = item.locator("[data-header]");
  if ((await header.getAttribute("aria-expanded")) !== "true")
    await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "true");
  return item;
}
/** The state a closed or open accordion shows in its header. */
const stateOf = (item: Locator) => item.locator("[data-state-of]");
/** The providers' names, in their order. */
const order = async (dialog: Locator) =>
  Promise.all(
    (await dialog.locator("[data-handle]").all()).map(async (handle) =>
      ((await handle.getAttribute("aria-label")) ?? "")
        .replace(/^Move /, "")
        .replace(/, number \d+ of \d+$/, ""),
    ),
  );
/** Adds an OpenAI-compatible provider: it opens at the end of the list.
 *  Found by its own id, once it is there. */
async function addOpenAi(dialog: Locator) {
  const rows = dialog.locator("li[data-provider]");
  const before = await rows.count();
  await dialog.getByRole("button", { name: "Add provider" }).click();
  await dialog
    .page()
    .getByRole("menuitem", { name: "OpenAI-compatible" })
    .click();
  await expect(rows).toHaveCount(before + 1);
  const id = await rows.last().getAttribute("data-provider");
  const item = dialog.locator(`li[data-provider="${id}"]`);
  await expect(item.locator("[data-header]")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  // The menu has gone and the new provider's first field has the focus:
  // typing goes there.
  await expect(dialog.page().getByRole("menu")).toHaveCount(0);
  await expect(item.getByLabel("Name")).toBeFocused();
  return item;
}
/** The key field of a provider. */
const keyField = (item: Locator) => item.getByLabel(/^Key( \(optional\))?$/);
/** Types a key and presses Enter, which saves it: a key is saved when the
 *  writer leaves the field, presses Enter or Connect, never half-typed. */
async function typeKey(item: Locator, key: string) {
  await keyField(item).fill(key);
  await keyField(item).press("Enter");
}
/** The key a provider has saved: the field holds none until the eye
 *  button shows it, and none again once hidden. "" for no key. */
async function expectKey(item: Locator, key: string) {
  const field = keyField(item);
  if (!key) {
    await expect(field).not.toHaveAttribute("placeholder", "A key is saved");
    await expect(field).toHaveValue("");
    return;
  }
  // Shown once the key saved (in this tab or another) is this one: a save
  // still being encrypted shows the one before until then.
  await expect(async () => {
    await expect(field).toHaveAttribute(
      "placeholder",
      /^(A key is saved|Kept until Faden closes)$/,
    );
    if ((await field.getAttribute("type")) === "text")
      await item.getByRole("button", { name: "Hide key" }).click();
    await expect(field).toHaveValue("");
    await item.getByRole("button", { name: "Show key" }).click();
    await expect(field).toHaveValue(key, { timeout: 1000 });
  }).toPass();
  await item.getByRole("button", { name: "Hide key" }).click();
  await expect(field).toHaveValue("");
}
/** The model's button, which opens the list. */
const modelButton = (item: Locator) =>
  item.getByRole("combobox", { name: "Model" });
const searchModels = (page: Page) =>
  page.getByRole("combobox", { name: "Search or type a model" });
/** OpenRouter's list of models, in its own shape. */
const OPENROUTER_MODELS = {
  data: [
    { id: "zeta/large", name: "Zeta: Large" },
    { id: "anthropic/claude-haiku-5.5", name: "Anthropic: Claude Haiku 5.5" },
    { id: "openai/gpt-5.4-mini", name: "OpenAI: GPT-5.4 Mini" },
    { id: "google/gemma-4-26b-a4b-it", name: "Google: Gemma 4 26B A4B" },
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

// OpenRouter is never asked for real: a saved key is checked by itself once
// (its credit shows on the row), and the list of models is asked for. Unless
// a test answers otherwise, both answer here.
test.beforeEach(async ({ page }) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Title",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
  await page.route("https://openrouter.ai/**", (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: cors })
      : route.fulfill({
          status: 200,
          headers: cors,
          contentType: "application/json",
          body: JSON.stringify(
            new URL(route.request().url()).pathname === "/api/v1/key"
              ? { data: { limit: null, limit_remaining: null } }
              : OPENROUTER_MODELS,
          ),
        }),
  );
});

test("OpenRouter is the one provider at first; its key is kept on this device, hidden until shown, and can be removed", async ({
  page,
}) => {
  await start(page);
  let dialog = await openAi(page);
  // Not set up: its accordion is open, and says where the text goes.
  expect(await order(dialog)).toEqual(["OpenRouter"]);
  let item = providerItem(dialog, "OpenRouter");
  await expect(item.locator("[data-header]")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(stateOf(item)).toHaveText("Not set up");
  // No model to choose until the key is in and accepted.
  await expect(modelButton(item)).toHaveCount(0);
  await expect(
    dialog.getByRole("link", { name: "Learn more" }),
  ).toHaveAttribute("href", /docs\/user\/ai\.md$/);
  // No dots between facts anywhere on the screen.
  expect(await dialog.innerText()).not.toContain("·");
  const key = keyField(item);
  await expect(key).toHaveAttribute("type", "password");
  await expect(
    item.getByRole("button", { name: "Connect", exact: true }),
  ).toBeDisabled();
  await expect(item.getByRole("button", { name: "Remove key" })).toHaveCount(0);
  await typeKey(item, KEY);
  // Saved, the key is checked once by itself: set up, first, in use.
  await expect(stateOf(item)).toHaveText("In use");
  // The model by its name, once OpenRouter's list has said it.
  await expect(item.locator("[data-header]")).toContainText("Gemma 4 26B A4B");
  await item.getByRole("button", { name: "Show key" }).click();
  await expect(key).toHaveAttribute("type", "text");
  await item.getByRole("button", { name: "Hide key" }).click();
  await expect(key).toHaveAttribute("type", "password");

  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  dialog = await openAi(page);
  // Set up, it starts closed.
  item = providerItem(dialog, "OpenRouter");
  await expect(item.locator("[data-header]")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  item = await openProvider(dialog, "OpenRouter");
  await expectKey(item, KEY);
  await expect(keyField(item)).toHaveAttribute("type", "password");
  // The key is never in the page's markup, where CSS could match it.
  expect(await page.content()).not.toContain(KEY);
  await expect(keyField(item)).not.toHaveAttribute("value");
  await item.getByRole("button", { name: "Remove key" }).click();
  await expectKey(item, "");
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  dialog = await openAi(page);
  await expectKey(providerItem(dialog, "OpenRouter"), "");
});

test("AI proofreading is off at first: no proofread button, and Settings → AI shows only its switch until it is turned on", async ({
  page,
}) => {
  await start(page);
  const proofread = pageButton(page);
  const selection = page.getByRole("button", {
    name: "Proofread the selection",
  });
  // The formatting bar is there, without the button.
  await expect(
    page.getByRole("button", { name: "Bold", exact: true }),
  ).toBeVisible();
  await expect(proofread).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("tab", { name: "AI", exact: true }).click();
  const on = aiSwitch(dialog);
  await expect(on).not.toBeChecked();
  await expect(dialog.getByRole("heading", { name: "Providers" })).toHaveCount(
    0,
  );
  await expect(dialog.getByRole("radio", { name: /Auto/ })).toHaveCount(0);
  await on.click();
  await expect(on).toBeChecked();
  await expect(
    dialog.getByRole("heading", { name: "Providers" }),
  ).toBeVisible();
  await expect(dialog.getByRole("radio", { name: /Approve/ })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(proofread).toBeVisible();
  await page.locator(".tiptap").click();
  await page.keyboard.type("Some text to proofread.");
  await waitForSave(page);
  // Kept on this device: still on after a reload, and off again once
  // turned off.
  await page.reload();
  await expect(proofread).toBeVisible();
  const selectAll = async () => {
    // Focused, not clicked: a click inside the text already selected
    // collapses it a moment later, after the Ctrl+A.
    await page.locator(".tiptap").focus();
    await page.keyboard.press("ControlOrMeta+a");
    await expect
      .poll(() => page.evaluate(() => String(getSelection()).trim()))
      .toBe("Some text to proofread.");
  };
  await selectAll();
  await expect(selection).toBeVisible();
  await page.keyboard.press("ControlOrMeta+,");
  await dialog.getByRole("tab", { name: "AI", exact: true }).click();
  await on.click();
  await expect(on).not.toBeChecked();
  await expect(dialog.getByRole("heading", { name: "Providers" })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await expect(proofread).toHaveCount(0);
  // Text selected: no button beside it either, though it has loaded.
  await selectAll();
  await expect(selection).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  await expect(proofread).toHaveCount(0);
});

test("turning AI proofreading off with a key saved asks first, then deletes every key from this device", async ({
  page,
}) => {
  await start(page);
  const dialog = await openAi(page);
  const item = await openProvider(dialog, "OpenRouter");
  await typeKey(item, KEY);
  await expect(stateOf(item)).toHaveText("In use");
  const keysStored = () =>
    page.evaluate(() =>
      Object.keys(localStorage).filter(
        (name) =>
          name === "faden.ai.key" ||
          name.startsWith("faden.ai.secret.") ||
          name.startsWith("faden.ai.key."),
      ),
    );
  await expect.poll(keysStored).toEqual(["faden.ai.secret.openrouter"]);
  const on = aiSwitch(dialog);
  const ask = page.getByRole("dialog", { name: "Turn off AI proofreading?" });
  // Cancel: still on, the key kept.
  await on.click();
  await expect(ask).toContainText("This deletes your AI keys");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(ask).toHaveCount(0);
  await expect(on).toBeChecked();
  await expect(stateOf(item)).toHaveText("In use");
  expect(await keysStored()).toEqual(["faden.ai.secret.openrouter"]);
  // Escape closes only the question.
  await on.click();
  await expect(ask).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(on).toBeChecked();
  // Also an Escape pressed while the question was being drawn, which the
  // browser hands over as soon as the page is done with the click.
  await on.evaluate(
    (button: HTMLElement) =>
      new Promise<void>((done) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => {
          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Escape",
              bubbles: true,
              cancelable: true,
            }),
          );
          done();
        };
        port2.postMessage(null);
        button.click();
      }),
  );
  await expect(ask).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(on).toBeChecked();
  // Confirmed: off, and no key left.
  await on.click();
  await ask.getByRole("button", { name: "Turn off and delete keys" }).click();
  await expect(ask).toHaveCount(0);
  await expect(on).not.toBeChecked();
  await expect(dialog.getByRole("heading", { name: "Providers" })).toHaveCount(
    0,
  );
  expect(await keysStored()).toEqual([]);
  // Off again with no key: no question.
  await on.click();
  await expect(on).toBeChecked();
  await expect(stateOf(providerItem(dialog, "OpenRouter"))).toHaveText(
    "Not set up",
  );
  await on.click();
  await expect(on).not.toBeChecked();
  await expect(ask).toHaveCount(0);
});

test("a choice of the switch this device refuses to save says so, and counts until Faden closes", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === "faden.ai.on")
        throw new DOMException(
          "The quota has been exceeded.",
          "QuotaExceededError",
        );
      return setItem.call(this, key, value);
    };
  });
  await start(page);
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("tab", { name: "AI", exact: true }).click();
  const on = aiSwitch(dialog);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await on.click();
  await expect(on).toBeChecked();
  await expect(dialog.getByRole("alert")).toHaveText(
    "This choice isn’t saved: this browser didn’t let Faden save it. It counts until Faden closes.",
  );
  await page.keyboard.press("Escape");
  await expect(pageButton(page)).toBeVisible();
});

test("a device with AI set up before the switch came keeps it on", async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("set-up")) {
      sessionStorage.setItem("set-up", "1");
      localStorage.setItem("faden.ai.key", "sk-or-v1-test-key-not-real-0");
    }
  });
  await start(page);
  await expect(pageButton(page)).toBeVisible();
});

test("a key is saved encrypted once it is typed, never half-typed, and never in plain text in storage", async ({
  page,
}) => {
  await start(page);
  let dialog = await openAi(page);
  let item = await openProvider(dialog, "OpenRouter");
  const secret = () =>
    page.evaluate(() => localStorage.getItem("faden.ai.secret.openrouter"));
  const everything = () =>
    page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
  await keyField(item).pressSequentially("sk-or-half");
  expect(await secret()).toBeNull();
  // Connect can be pressed at once, and saves it first.
  await expect(
    item.getByRole("button", { name: "Connect", exact: true }),
  ).toBeEnabled();
  // Leaving the field saves it, encrypted.
  await keyField(item).press("Tab");
  await expect.poll(secret).not.toBeNull();
  expect(await everything()).not.toContain("sk-or-half");
  // Closing Settings while typing saves what was typed.
  const before = await secret();
  await keyField(item).fill(KEY);
  expect(await secret()).toBe(before);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect.poll(secret).not.toBe(before);
  expect(await everything()).not.toContain(KEY);
  // It reads back after a reload.
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  dialog = await openAi(page);
  item = await openProvider(dialog, "OpenRouter");
  await expectKey(item, KEY);
  expect(await everything()).not.toContain(KEY);
  expect(await page.content()).not.toContain(KEY);
});

test("Connect says in the header whether OpenRouter takes the key, with what it can spend and why it failed inside", async ({
  page,
}) => {
  let next: "ok" | "refused" | "offline" = "ok";
  const openRouter = answerOpenRouter(page, (route) => {
    // Connected, the list of models is asked for at once, without the key.
    if (new URL(route.request().url()).pathname === "/api/v1/models") {
      expect(route.request().headers()["authorization"]).toBeUndefined();
      return openRouter.json(route, 200, OPENROUTER_MODELS);
    }
    expect(route.request().headers()["authorization"]).toMatch(
      new RegExp(`^Bearer ${KEY}x?$`),
    );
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
  const item = await openProvider(dialog, "OpenRouter");
  const connect = item.getByRole("button", { name: "Connect", exact: true });
  const status = item.getByRole("status");
  // No key yet: the link to get one, and Connect (not yet usable).
  await expect(item.getByRole("link", { name: "openrouter.ai" })).toBeVisible();
  await expect(connect).toBeDisabled();
  // Typing asks nothing; the key saved is checked once, by itself.
  next = "refused";
  await keyField(item).fill(KEY);
  expect(openRouter.asked()).toEqual([]);
  await keyField(item).press("Enter");
  await expect(stateOf(item)).toHaveText("Key refused");
  // Said inside Settings → AI, so without pointing there.
  await expect(status).toHaveText("OpenRouter didn’t accept the key.");
  // Never connected: no model to choose yet.
  await expect(modelButton(item)).toHaveCount(0);
  // A key saved: no link to get one; Remove key, quietly.
  await expect(item.getByRole("link", { name: "openrouter.ai" })).toHaveCount(
    0,
  );
  await expect(item.getByRole("button", { name: "Remove key" })).toBeVisible();

  // Not connected: Connect checks again, without typing the key again.
  next = "offline";
  await connect.click();
  await expect(stateOf(item)).toHaveText("Can’t reach it");
  await expect(status).toHaveText(
    "Couldn’t reach OpenRouter. Check your internet connection.",
  );
  // Closed, the header still says it.
  await item.locator("[data-header]").click();
  await expect(stateOf(item)).toHaveText("Can’t reach it");

  // Connected: no Connect, no message; what it can spend is on the row.
  next = "ok";
  await openProvider(dialog, "OpenRouter");
  await connect.click();
  await expect(stateOf(item)).toHaveText("In use");
  await expect(connect).toHaveCount(0);
  // Connected: the model, which a new provider has by default.
  await expect(modelButton(item)).toContainText("google/gemma-4-26b-a4b-it");
  await expect(status).toHaveCount(0);
  await expect(item.locator("[data-credit]")).toHaveText("$4.50 left");
  await expect(item.getByText("left on this key")).toHaveCount(0);
  // A changed key is another key: checked by itself once, anew.
  await typeKey(item, `${KEY}x`);
  await expect
    .poll(() => openRouter.asked().filter((r) => r === "GET /api/v1/key"))
    .toHaveLength(4);
  await expect(stateOf(item)).toHaveText("In use");
  // Another model since the last check: Connect again.
  await modelButton(item).click();
  await page.getByRole("option", { name: /GPT-5\.4 Mini/ }).click();
  await expect(connect).toBeVisible();
  // A failure later keeps the model in sight; removing the key hides it.
  next = "refused";
  await connect.click();
  await expect(stateOf(item)).toHaveText("Key refused");
  await expect(modelButton(item)).toContainText("openai/gpt-5.4-mini");
  await item.getByRole("button", { name: "Remove key" }).click();
  await expect(modelButton(item)).toHaveCount(0);
});

test("the model is chosen from OpenRouter's list, a few recommended first, or typed when it isn't there", async ({
  page,
}) => {
  let listing: "ok" | "down" = "ok";
  const openRouter = answerOpenRouter(page, (route) => {
    const url = new URL(route.request().url());
    // The key saved is checked by itself once.
    if (url.pathname === "/api/v1/key")
      return openRouter.json(route, 200, { data: { limit_remaining: null } });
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
  let item = await openProvider(dialog, "OpenRouter");
  await typeKey(item, KEY);
  const model = modelButton(item);
  // The model's id, as the provider names it in a request.
  await expect(model).toContainText("google/gemma-4-26b-a4b-it");
  await model.click();
  const list = page.getByRole("listbox");
  const recommended = page.getByRole("group", { name: "Recommended" });
  await expect(recommended.getByRole("option")).toHaveText([
    /Gemma 4 26B/,
    /Claude Haiku 5\.5/,
    /GPT-5\.4 Mini/,
  ]);
  await expect(
    page.getByRole("group", { name: "All models" }).getByRole("option"),
  ).toHaveText([/Alpha: Tiny/, /Zeta: Large/]);
  // Searching by name or id.
  await searchModels(page).fill("tiny");
  await expect(list.getByRole("option")).toHaveText([
    /Alpha: Tiny/,
    "Use “tiny”",
  ]);
  await list.getByRole("option", { name: /Alpha: Tiny/ }).click();
  await expect(list).toHaveCount(0);
  await expect(model).toContainText("alpha/tiny");
  // The header shows it.
  await expect(item.locator("[data-header]")).toContainText("Tiny");
  // A model that isn't listed, typed.
  await model.click();
  await searchModels(page).fill("new/model-2");
  await page.getByRole("option", { name: "Use “new/model-2”" }).click();
  await expect(model).toContainText("new/model-2");
  // Asked once while the page is open.
  expect(openRouter.asked().filter((r) => r.endsWith("/models"))).toEqual([
    "GET /api/v1/models",
  ]);

  // No list (no connection): the model is typed.
  listing = "down";
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  dialog = await openAi(page);
  item = await openProvider(dialog, "OpenRouter");
  await expect(modelButton(item)).toContainText("new/model-2");
  await modelButton(item).click();
  await expect(page.getByText(/The list couldn’t be loaded/)).toBeVisible();
  await searchModels(page).fill("z-ai/glm-5.3-flash");
  await page.keyboard.press("Enter");
  await expect(modelButton(item)).toContainText("z-ai/glm-5.3-flash");
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  dialog = await openAi(page);
  item = await openProvider(dialog, "OpenRouter");
  await expect(modelButton(item)).toContainText("z-ai/glm-5.3-flash");
});

test("the model, the choice of edits and the order of providers work from the keyboard", async ({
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
  const item = await openProvider(dialog, "OpenRouter");
  await typeKey(item, KEY);
  // The model, from the keyboard: open, search, pick.
  await modelButton(item).focus();
  await page.keyboard.press("Enter");
  await expect(searchModels(page)).toBeFocused();
  // Once OpenRouter's list is there (Enter before then uses the text as
  // typed, as for a model that isn't listed).
  await expect(
    page.getByRole("option", { name: /GPT-5\.4 Mini/ }),
  ).toBeVisible();
  await page.keyboard.type("gpt");
  await page.keyboard.press("Enter");
  await expect(modelButton(item)).toBeFocused();
  await expect(modelButton(item)).toContainText("openai/gpt-5.4-mini");
  // Arrows move in the list.
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(modelButton(item)).toContainText("openai/gpt-5.4-mini");
  // Escape closes the list, not Settings.
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await auto.focus();
  await page.keyboard.press("Space");
  await expect(auto).toBeChecked();

  // The order: the handle's arrow keys move a provider, and say so.
  const second = await addOpenAi(dialog);
  await second.getByLabel("Name").fill("Second");
  const handle = dialog.getByRole("button", { name: "Move Second" });
  // The arrow keys on the handle move it, open or closed.
  await handle.focus();
  await page.keyboard.press("ArrowUp");
  expect(await order(dialog)).toEqual(["Second", "OpenRouter"]);
  await expect(
    dialog.getByRole("button", { name: "Move Second" }),
  ).toBeFocused();
  await expect(
    dialog.getByText("Second moved to position 1 of 2."),
  ).toBeAttached();
  await page.keyboard.press("ArrowDown");
  expect(await order(dialog)).toEqual(["OpenRouter", "Second"]);
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => order(dialog)).toEqual(["Second", "OpenRouter"]);

  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  dialog = await openAi(page);
  expect(await order(dialog)).toEqual(["Second", "OpenRouter"]);
  await expect(dialog.getByRole("radio", { name: /Auto/ })).toBeChecked();
  await expect(
    modelButton(await openProvider(dialog, "OpenRouter")),
  ).toHaveText("openai/gpt-5.4-mini");
});

test("providers are put in order by dragging one by its handle, closed or open; the first set up is in use", async ({
  page,
}) => {
  await page.route("https://beta.example/**", (route) => route.abort());
  await start(page);
  const dialog = await openAi(page);
  const first = await openProvider(dialog, "OpenRouter");
  await typeKey(first, KEY);
  const a = await addOpenAi(dialog);
  await a.getByLabel("Name").fill("Alpha");
  await a.getByLabel("Address").fill("https://alpha.example/v1");
  await a.locator("[data-header]").click();
  const b = await addOpenAi(dialog);
  await b.getByLabel("Name").fill("Beta");
  await b.getByLabel("Address").fill("https://beta.example/v1");
  await b.locator("[data-header]").click();
  await providerItem(dialog, "OpenRouter").locator("[data-header]").click();
  expect(await order(dialog)).toEqual(["OpenRouter", "Alpha", "Beta"]);
  await expect(
    providerItem(dialog, "OpenRouter").locator("[data-header]"),
  ).toContainText("In use");

  // Beta to the top, with the pointer.
  const handle = dialog.getByRole("button", { name: "Move Beta" });
  const target = dialog.getByRole("button", { name: "Move OpenRouter" });
  const from = (await handle.boundingBox())!;
  const to = (await target.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, to.y - 20, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(() => order(dialog))
    .toEqual(["Beta", "OpenRouter", "Alpha"]);
  // Beta isn't set up (no model): OpenRouter is still the one in use.
  await expect(
    providerItem(dialog, "OpenRouter").locator("[data-header]"),
  ).toContainText("In use");
  await expect(
    providerItem(dialog, "Beta").locator("[data-header]"),
  ).not.toContainText("In use");
  // An open row is dragged too, and stays open with what was typed in it
  // (a key not yet saved: it is saved as the field is left).
  const alpha = await openProvider(dialog, "Alpha");
  await keyField(alpha).fill("alpha-key");
  const alphaHandle = alpha.locator("[data-handle]");
  await expect(alphaHandle).toHaveAttribute(
    "aria-description",
    "Drag, or use the up and down arrow keys.",
  );
  const grip = (await alphaHandle.boundingBox())!;
  const top = (await dialog
    .getByRole("button", { name: "Move Beta" })
    .boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, top.y - 20, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(() => order(dialog))
    .toEqual(["Alpha", "Beta", "OpenRouter"]);
  await expect(alpha.locator("[data-header]")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(alpha.getByLabel("Address")).toHaveValue(
    "https://alpha.example/v1",
  );
  await alpha.getByLabel("Name").click();
  await expectKey(alpha, "alpha-key");
  // Let go in the same moment as the last move, before that is drawn; taken
  // away by the browser instead, it goes back where it was.
  const betaHandle = dialog.getByRole("button", { name: "Move Beta" });
  const drag = async (end: "pointerup" | "pointercancel") => {
    await betaHandle.hover();
    await page.mouse.down();
    await expect(providerItem(dialog, "Beta")).toHaveClass(/bg-accent/);
    const drawn = await betaHandle.evaluate(async (handle, end) => {
      const list = handle.closest("ul")!;
      const last = () =>
        [...list.querySelectorAll("[data-handle]")].at(-1) === handle;
      const clientY = list.getBoundingClientRect().bottom + 20;
      const send = (type: string) =>
        handle.dispatchEvent(
          new PointerEvent(type, { bubbles: true, clientY }),
        );
      send("pointermove");
      // Drawn before the browser takes it away: there is a move to undo.
      while (end === "pointercancel" && !last())
        await new Promise(requestAnimationFrame);
      const drawn = last();
      send(end);
      return drawn;
    }, end);
    await expect(providerItem(dialog, "Beta")).not.toHaveClass(/bg-accent/);
    await page.mouse.up();
    return drawn;
  };
  expect(await drag("pointercancel")).toBe(true);
  await expect
    .poll(() => order(dialog))
    .toEqual(["Alpha", "Beta", "OpenRouter"]);
  expect(await drag("pointerup")).toBe(false);
  await expect
    .poll(() => order(dialog))
    .toEqual(["Alpha", "OpenRouter", "Beta"]);
  await betaHandle.press("ArrowUp");
  await expect
    .poll(() => order(dialog))
    .toEqual(["Alpha", "Beta", "OpenRouter"]);
  // And its arrow keys move it.
  await alphaHandle.focus();
  await page.keyboard.press("ArrowDown");
  await expect
    .poll(() => order(dialog))
    .toEqual(["Beta", "Alpha", "OpenRouter"]);
  await alpha.locator("[data-header]").click();
  // A provider removed goes, with its key.
  const beta = await openProvider(dialog, "Beta");
  await typeKey(beta, "beta-key");
  // What Connect says moves the buttons under it: said before the click, or
  // the button could move from under the pointer as it is pressed.
  await expect(stateOf(beta)).toHaveText("Can’t reach it");
  const id = await beta.getAttribute("data-provider");
  await beta.getByRole("button", { name: "Remove provider" }).click();
  await beta.getByRole("button", { name: "Remove Beta and its key" }).click();
  await expect.poll(() => order(dialog)).toEqual(["Alpha", "OpenRouter"]);
  expect(
    await page.evaluate(
      (k) => localStorage.getItem(k),
      `faden.ai.secret.${id}`,
    ),
  ).toBeNull();
});

test("a save this device refuses says so", async ({ page }) => {
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      // Only in this tab (sessionStorage is a tab's own): the other one
      // below saves.
      if (
        sessionStorage.getItem("refuse-ai-keys") === "1" &&
        (key === "faden.ai.key" || key === "faden.ai.secret.openrouter")
      )
        throw new DOMException(
          "The quota has been exceeded.",
          "QuotaExceededError",
        );
      return setItem.call(this, key, value);
    };
  });
  await start(page);
  await page.evaluate(() => sessionStorage.setItem("refuse-ai-keys", "1"));
  const dialog = await openAi(page);
  const item = await openProvider(dialog, "OpenRouter");
  await typeKey(item, KEY);
  const alert = dialog.getByRole("alert");
  await expect(alert).toHaveText(
    "The key for OpenRouter isn’t saved. This browser didn’t let Faden save it, because its storage is full. It is kept until Faden closes.",
  );
  await expect(alert).not.toContainText(KEY);
  await expect(keyField(item)).toHaveAttribute(
    "placeholder",
    "Kept until Faden closes",
  );
  // What was typed still counts until the page closes.
  await expectKey(item, KEY);
  // A later save of the other settings, which storage takes, doesn't hide
  // that the key isn't saved.
  await dialog.getByRole("radio", { name: /Auto/ }).check();
  await expect(alert).toHaveCount(1);
  // It keeps saying so after leaving the section and coming back.
  await dialog.getByRole("tab", { name: "About", exact: true }).click();
  await dialog.getByRole("tab", { name: "AI", exact: true }).click();
  await expect(alert).toContainText("The key for OpenRouter isn’t saved.");
  await expectKey(await openProvider(dialog, "OpenRouter"), KEY);

  // Another tab saves a key of its own: that one is in use here now, and
  // nothing here is unsaved any more.
  const other = await page.context().newPage();
  await other.goto("/");
  await expect(other.locator(".tiptap")).toBeVisible();
  const there = await openAi(other);
  await typeKey(await openProvider(there, "OpenRouter"), `${KEY}-b`);
  // The save is encrypted first, which takes a moment: closing the tab
  // before it lands would leave nothing saved.
  await expect
    .poll(() =>
      other.evaluate(() => localStorage.getItem("faden.ai.secret.openrouter")),
    )
    .not.toBeNull();
  await expect(there.getByRole("alert")).toHaveCount(0);
  await other.close();
  await expect(alert).toHaveCount(0);
  await expectKey(item, `${KEY}-b`);
});

test("with Settings open in two tabs, each shows the keys, the providers and their order", async ({
  page,
}) => {
  await start(page);
  const here = await openAi(page);
  const item = await openProvider(here, "OpenRouter");
  const field = keyField(item);
  // The cursor stays in the field after typing, and after Enter saves it.
  await field.fill(KEY);
  await field.press("Enter");
  await expect(field).toBeFocused();

  const other = await page.context().newPage();
  await other.goto("/");
  await expect(other.locator(".tiptap")).toBeVisible();
  const there = await openAi(other);
  const thereItem = await openProvider(there, "OpenRouter");
  await expectKey(thereItem, KEY);
  await thereItem.getByRole("button", { name: "Remove key" }).click();
  await expectKey(item, "");
  await expect(
    item.getByRole("button", { name: "Connect", exact: true }),
  ).toBeDisabled();
  await typeKey(thereItem, `${KEY}-b`);
  await expectKey(item, `${KEY}-b`);
  // A key typed here replaces it there too.
  await typeKey(item, `${KEY}-c`);
  await expectKey(thereItem, `${KEY}-c`);
  // A provider added there, with its own key, shows here, in its place.
  const added = await addOpenAi(there);
  await added.getByLabel("Name").fill("Work");
  await added.getByLabel("Address").fill("https://api.example.com/v1");
  await typeKey(added, "other-key-1");
  await expect.poll(() => order(here)).toEqual(["OpenRouter", "Work"]);
  // Closed, it moves by its handle.
  await added.locator("[data-header]").click();
  await there.getByRole("button", { name: "Move Work" }).focus();
  await other.keyboard.press("ArrowUp");
  await expect.poll(() => order(here)).toEqual(["Work", "OpenRouter"]);
  const work = await openProvider(here, "Work");
  await expectKey(work, "other-key-1");
  await expect(work.getByLabel("Address")).toHaveValue(
    "https://api.example.com/v1",
  );
  // Each key is its own: OpenRouter's is as it was.
  await expectKey(item, `${KEY}-c`);
  await other.close();
});

test("a key being shown while another tab saves a new one isn't shown: neither the old one nor any", async ({
  page,
}) => {
  // Decryption here waits until told, so the other tab's save lands first.
  await page.addInitScript(() => {
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    const w = window as unknown as {
      hold?: Promise<void>;
      release?: () => void;
      decrypted?: boolean;
    };
    crypto.subtle.decrypt = async (...args: Parameters<typeof decrypt>) => {
      if (w.hold) await w.hold;
      const result = await decrypt(...args);
      w.decrypted = true;
      return result;
    };
  });
  await start(page);
  const here = await openAi(page);
  const item = await openProvider(here, "OpenRouter");
  await typeKey(item, KEY);
  await expect(keyField(item)).toHaveAttribute("placeholder", "A key is saved");
  await page.evaluate(() => {
    const w = window as unknown as {
      hold?: Promise<void>;
      release?: () => void;
      decrypted?: boolean;
    };
    w.decrypted = false;
    w.hold = new Promise((resolve) => (w.release = resolve));
  });
  await item.getByRole("button", { name: "Show key" }).click();

  const other = await page.context().newPage();
  await other.goto("/");
  await expect(other.locator(".tiptap")).toBeVisible();
  const before = await page.evaluate(() =>
    localStorage.getItem("faden.ai.secret.openrouter"),
  );
  await typeKey(
    await openProvider(await openAi(other), "OpenRouter"),
    `${KEY}-new`,
  );
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem("faden.ai.secret.openrouter")),
    )
    .not.toBe(before);
  await other.close();
  // The old key's decryption ends now: it isn't put in the field.
  await page.evaluate(() =>
    (window as unknown as { release: () => void }).release(),
  );
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { decrypted: boolean }).decrypted,
      ),
    )
    .toBe(true);
  await expect(keyField(item)).toHaveValue("");
  await expect(keyField(item)).toHaveAttribute("type", "password");
  expect(await page.content()).not.toContain(KEY);
});

test("a change in another tab counts here, also after Settings was closed", async ({
  page,
}) => {
  await start(page);
  let dialog = await openAi(page);
  await typeKey(await openProvider(dialog, "OpenRouter"), KEY);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const other = await page.context().newPage();
  await other.goto("/");
  await expect(other.locator(".tiptap")).toBeVisible();
  const there = await openAi(other);
  const thereItem = await openProvider(there, "OpenRouter");
  await expectKey(thereItem, KEY);
  await thereItem.getByRole("button", { name: "Remove key" }).click();
  await there.getByRole("radio", { name: /Auto/ }).check();
  await expectKey(thereItem, "");
  await other.close();

  dialog = await openAi(page);
  const item = await openProvider(dialog, "OpenRouter");
  await expectKey(item, "");
  await expect(dialog.getByRole("radio", { name: /Auto/ })).toBeChecked();
  await expect(
    item.getByRole("button", { name: "Connect", exact: true }),
  ).toBeDisabled();
});

test("what earlier versions stored is read in: OpenRouter's key, model and edits, and the first version's other service, in its order", async ({
  page,
}) => {
  await page.addInitScript(
    ([key]) => {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem("faden.ai.key", key);
      localStorage.setItem(
        "faden.ai.settings",
        JSON.stringify({ model: "openai/gpt-5.4-mini", edits: "auto" }),
      );
      localStorage.setItem(
        "faden.ai.provider",
        JSON.stringify({
          use: "custom",
          address: "https://api.example.com/v1",
          model: "local-small",
        }),
      );
      localStorage.setItem("faden.ai.customKey", "other-key-1");
    },
    [KEY],
  );
  await start(page);
  const dialog = await openAi(page);
  expect(await order(dialog)).toEqual(["api.example.com", "OpenRouter"]);
  const custom = providerItem(dialog, "api.example.com");
  await expect(custom.locator("[data-header]")).toContainText("In use");
  // Set up before Faden kept whether it connected: with its key and model
  // it counts as connected, so its model and the Model field are there.
  await expect(custom.locator("[data-header]")).toContainText("local-small");
  const customOpen = await openProvider(dialog, "api.example.com");
  await expectKey(customOpen, "other-key-1");
  await expect(modelButton(customOpen)).toContainText("local-small");
  const openRouterItem = await openProvider(dialog, "OpenRouter");
  await expectKey(openRouterItem, KEY);
  await expect(modelButton(openRouterItem)).toContainText(
    "openai/gpt-5.4-mini",
  );
  await expect(dialog.getByRole("radio", { name: /Auto/ })).toBeChecked();
  // The plain keys are now encrypted, and the plain copies gone.
  const stored = () =>
    page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
  await expect.poll(stored).not.toContain(KEY);
  expect(await stored()).not.toContain("other-key-1");
  expect(
    await page.evaluate(() => [
      localStorage.getItem("faden.ai.key"),
      localStorage.getItem("faden.ai.customKey"),
      !!localStorage.getItem("faden.ai.secret.openrouter"),
      !!localStorage.getItem("faden.ai.secret.custom"),
    ]),
  ).toEqual([null, null, true, true]);
});

/** An OpenAI-compatible provider at `base`, answering as an OpenAI-compatible one: its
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
      const sentences: string[] = JSON.parse(
        body.messages.at(-1).content,
      ).sentences.map((b: { text: string }) => b.text);
      const fixes = sentences.flatMap((text, i) =>
        text.includes("teh")
          ? [{ n: i + 1, text: text.replaceAll("teh", "the") }]
          : [],
      );
      return json(route, 200, {
        model: body.model,
        choices: [
          {
            message: {
              content: `\`\`\`json\n${JSON.stringify({ fixes })}\n\`\`\``,
            },
            finish_reason: "stop",
          },
        ],
      });
    }),
  };
}

test("an OpenAI-compatible provider: its name, address, own key and model, Connect, beside OpenRouter with nothing lost", async ({
  page,
}) => {
  const service = otherService(page, "https://api.example.com/v1", {
    key: "other-key-1",
  });
  await service.ready;
  await start(page);
  const dialog = await openAi(page);
  await typeKey(await openProvider(dialog, "OpenRouter"), KEY);
  const item = await addOpenAi(dialog);
  // Its own key field, empty, and an address that must be https.
  await expect(item.getByLabel("Key (optional)")).toHaveValue("");
  const address = item.getByLabel("Address");
  await address.fill("http://api.example.com/v1");
  await expect(
    item.getByText(/The address has to start with https:\/\//),
  ).toBeVisible();
  await expect(
    item.getByRole("button", { name: "Connect", exact: true }),
  ).toBeDisabled();
  await address.fill("https://api.example.com/v1/");
  await expect(stateOf(item)).toHaveText("Not set up");

  // Without its key, the service refuses: said in plain words.
  await item.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(stateOf(item)).toHaveText("Needs a key");
  await expect(item.getByRole("status")).toHaveText(
    "api.example.com needs a key. Add it here.",
  );
  // Enter saves the key and checks it.
  await typeKey(item, "other-key-1");
  // It answers and takes the key; what is still missing is said.
  await expect(stateOf(item)).toHaveText("Choose a model");
  await expect(
    item.getByRole("button", { name: "Connect", exact: true }),
  ).toHaveCount(0);
  expect(service.asked.at(-1)).toMatchObject({
    path: "/v1/models",
    auth: "Bearer other-key-1",
  });
  await expect(modelButton(item)).toContainText("Choose a model");
  await modelButton(item).click();
  await page.getByRole("option", { name: "local-small" }).click();
  await expect(modelButton(item)).toContainText("local-small");
  // Its own name, as plain text, everywhere it is named.
  await item.getByLabel("Name").fill("Work <b>server</b>");
  await expect(
    dialog.getByRole("button", { name: "Move Work <b>server</b>" }),
  ).toBeVisible();
  // No key of either provider is in the page's markup or its text.
  const content = await page.content();
  expect(content).not.toContain(KEY);
  expect(content).not.toContain("other-key-1");
  expect(await page.locator("body").innerText()).not.toContain("other-key-1");
  // OpenRouter's key and model are as they were.
  const openRouterItem = await openProvider(dialog, "OpenRouter");
  await expectKey(openRouterItem, KEY);
  await expect(modelButton(openRouterItem)).toContainText(
    "google/gemma-4-26b-a4b-it",
  );
  await expectKey(item, "other-key-1");
  // OpenRouter was never asked anything.
  expect(service.asked.every((r) => r.path.startsWith("/v1/"))).toBe(true);
});

test("a proofread with an OpenAI-compatible provider steps down to the reply form it takes", async ({
  page,
}) => {
  const service = otherService(page, "https://api.example.com/v1");
  await service.ready;
  await start(page);
  const dialog = await openAi(page);
  // OpenRouter, not set up, stays first: the provider set up is in use.
  const item = await addOpenAi(dialog);
  await item.getByLabel("Address").fill("https://api.example.com/v1");
  await item.getByRole("button", { name: "Connect", exact: true }).click();
  await modelButton(item).click();
  await page.getByRole("option", { name: "local-small" }).click();
  // The list has gone, so Escape below is Settings', not the list's.
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await dialog.getByRole("radio", { name: /Auto/ }).check();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const editor = page.locator(".tiptap");
  await editor.fill("I read teh letter.");
  await pageButton(page).click();
  await expect(editor).toHaveText("I read the letter.");
  const proofreads = service.asked.filter((r) =>
    r.path.endsWith("/chat/completions"),
  );
  // Refused as a schema, taken as a JSON object, which the next proofread
  // asks for straight away; no key, as none was set.
  await expect
    .poll(() =>
      service.asked
        .filter((r) => r.path.endsWith("/chat/completions"))
        .map((r) => r.body.response_format?.type),
    )
    .toEqual(["json_schema", "json_object"]);
  // The first one's note dismissed, the views card's button starts the next.
  await page
    .locator(".proofread-item:not(.leaving)")
    .getByRole("button", { name: "Dismiss" })
    .click();
  await editor.fill("I saw teh cat.");
  await pageButton(page).click();
  await expect(editor).toHaveText("I saw the cat.");
  await expect
    .poll(() =>
      service.asked
        .filter((r) => r.path.endsWith("/chat/completions"))
        .map((r) => r.body.response_format?.type),
    )
    .toEqual(["json_schema", "json_object", "json_object"]);
  expect(proofreads.every((r) => r.auth === undefined)).toBe(true);
  expect(proofreads[1].body.provider).toBeUndefined();
  expect(proofreads[1].body.model).toBe("local-small");
});

/** Two OpenAI-compatible providers, First (which refuses for want of a
 *  key) and Second (which answers), with Auto; Settings closed. */
async function twoProviders(page: Page) {
  const first: string[] = [];
  await page.route("https://first.example/v1/**", (route) => {
    const allow = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
    };
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: allow });
    first.push(new URL(route.request().url()).pathname);
    // Its list of models answers (it connects); a proofread is refused.
    if (route.request().method() === "GET")
      return route.fulfill({
        status: 200,
        headers: allow,
        contentType: "application/json",
        body: JSON.stringify({ data: [{ id: "local-small" }] }),
      });
    return route.fulfill({
      status: 401,
      headers: allow,
      contentType: "application/json",
      body: JSON.stringify({ error: { message: "Invalid API key" } }),
    });
  });
  const second = otherService(page, "https://second.example/v1");
  await second.ready;
  await start(page);
  const dialog = await openAi(page);
  for (const [name, base] of [
    ["First", "https://first.example/v1"],
    ["Second", "https://second.example/v1"],
  ]) {
    const item = await addOpenAi(dialog);
    await item.getByLabel("Name").fill(name);
    await item.getByLabel("Address").fill(base);
    await item.getByRole("button", { name: "Connect", exact: true }).click();
    await modelButton(item).click();
    await searchModels(page).fill("local-small");
    await page.keyboard.press("Enter");
    await expect(modelButton(item)).toContainText("local-small");
    await expect(page.getByRole("listbox")).toHaveCount(0);
  }
  await dialog.getByRole("radio", { name: /Auto/ }).check();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  const proofreads = () =>
    second.asked.filter((r) => r.path.endsWith("/chat/completions"));
  return { first, proofreads };
}

test("when the first provider fails, the next one takes over: the note says which finished it, and Settings says why the first failed", async ({
  page,
}) => {
  const { first, proofreads } = await twoProviders(page);
  const editor = page.locator(".tiptap");
  await editor.fill("I read teh letter.");
  await pageButton(page).click();
  await expect(editor).toHaveText("I read the letter.");
  // First was asked to proofread once, then never again; Second finished
  // it.
  expect(
    first.filter((path) => path.endsWith("/chat/completions")),
  ).toHaveLength(1);
  expect(proofreads().length).toBeGreaterThan(0);
  await expect(page.locator(".proofread-item:not(.leaving)")).toContainText(
    "Proofread with Second",
  );
  const dialog = await openAi(page);
  await expect(stateOf(providerItem(dialog, "First"))).toHaveText(
    "Needs a key",
  );
  // The one that can be used now, and finished it, is the one in use.
  await expect(stateOf(providerItem(dialog, "Second"))).toHaveText("In use");
  await expect(
    (await openProvider(dialog, "First")).getByRole("status"),
  ).toContainText("First needs a key.");
});

test("while a proofread goes on with the next provider, its running note says which", async ({
  page,
}) => {
  await twoProviders(page);
  let release = () => {};
  const gate = new Promise<void>((done) => (release = done));
  // Second answers only when let; meanwhile the proofread runs with it.
  await page.route(
    "https://second.example/v1/chat/completions",
    async (route) => {
      if (route.request().method() !== "OPTIONS") await gate;
      await route.fallback();
    },
  );
  const editor = page.locator(".tiptap");
  await editor.fill("I read teh letter.");
  await pageButton(page).click();
  await expect(page.locator(".proofread-item.running")).toContainText(
    "Proofreading with Second",
  );
  release();
  await expect(editor).toHaveText("I read the letter.");
  await expect(page.locator(".proofread-item")).toContainText(
    "Proofread with Second",
  );
});

test("a second OpenRouter key is added beside the first, with its own name", async ({
  page,
}) => {
  await start(page);
  const dialog = await openAi(page);
  await dialog.getByRole("button", { name: "Add provider" }).click();
  await page.getByRole("menuitem", { name: "OpenRouter" }).click();
  await expect
    .poll(() => order(dialog))
    .toEqual(["OpenRouter", "OpenRouter 2"]);
  const id = await providerItem(dialog, "OpenRouter 2").getAttribute(
    "data-provider",
  );
  const second = dialog.locator(`li[data-provider="${id}"]`);
  await expect(second.getByLabel("Name")).toBeFocused();
  // No key yet: nothing about a model on its row, though it has its default.
  await expect(stateOf(second)).toHaveText("Not set up");
  await expect(second.locator("[data-header]")).not.toContainText("Claude");
  await second.getByLabel("Name").fill("Spare key");
  await typeKey(second, `${KEY}-2`);
  await expect.poll(() => order(dialog)).toEqual(["OpenRouter", "Spare key"]);
  await typeKey(await openProvider(dialog, "OpenRouter"), KEY);
  await expectKey(providerItem(dialog, "OpenRouter"), KEY);
  await expectKey(await openProvider(dialog, "Spare key"), `${KEY}-2`);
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

test("a server without a list of models connects all the same: the model is typed, and nothing of the writing is sent to check it", async ({
  page,
}) => {
  const asked: string[] = [];
  const allow = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
  await page.route("https://nolist.example/**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: allow });
    asked.push(`${request.method()} ${new URL(request.url()).pathname}`);
    return route.fulfill({ status: 404, headers: allow, body: "Not Found" });
  });
  await start(page);
  const dialog = await openAi(page);
  const item = await addOpenAi(dialog);
  await item.getByLabel("Address").fill("https://nolist.example/v1");
  await item.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(stateOf(item)).toHaveText("Choose a model");
  expect(asked).toEqual(["GET /v1/models"]);
  await modelButton(item).click();
  await expect(
    page.getByText("The provider lists no models. Type the model’s name."),
  ).toBeVisible();
  await page.getByLabel("Search or type a model").fill("typed-model");
  await page.keyboard.press("Enter");
  await expect(modelButton(item)).toContainText("typed-model");
  await expect(stateOf(item)).not.toHaveText("Choose a model");
});

test("a model on this computer is reached without a key, and the one model it lists is chosen; a server or service that doesn't accept the page's requests says so in plain words", async ({
  page,
}) => {
  const open = await serverHere({ cors: true });
  const closed = await serverHere({ cors: false });
  try {
    await start(page);
    const dialog = await openAi(page);
    const item = await addOpenAi(dialog);
    // A server here that allows the page's requests: no key, plain http.
    await item.getByLabel("Address").fill(open.address);
    await item.getByRole("button", { name: "Connect", exact: true }).click();
    // It lists one model: that one is chosen, with nothing more to pick.
    await expect(modelButton(item)).toContainText("here-small");
    await expect(stateOf(item)).toHaveText("In use");
    expect(open.asked).toContain("GET /v1/models");

    // One that doesn't allow them: the browser refuses its answer.
    await item.getByLabel("Address").fill(closed.address);
    await item.getByRole("button", { name: "Connect", exact: true }).click();
    const origin = await page.evaluate(() => location.origin);
    await expect(stateOf(item)).toHaveText("Can’t reach it");
    await expect(item.getByRole("status")).toHaveText(
      `Couldn’t reach the server at ${closed.host}. Check that it is running and that it allows requests from web pages (often a setting called CORS), such as this app at ${origin}. Some browsers don’t let a web page reach a server on this computer; then use another browser or the desktop app.`,
    );

    // A service elsewhere whose answer the browser refuses fails the same
    // way, without a status: as fetch does, here without the network.
    await page.route("https://api.example.com/**", (route) =>
      route.abort("failed"),
    );
    await item.getByLabel("Address").fill("https://api.example.com/v1");
    await item.getByRole("button", { name: "Connect", exact: true }).click();
    await expect(item.getByRole("status")).toHaveText(
      "Couldn’t reach api.example.com. Check the address and your internet connection. If both are right, the provider may not accept requests from a browser.",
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
  await typeKey(await openProvider(dialog, "OpenRouter"), KEY);
  await dialog.getByRole("radio", { name: /Auto/ }).check();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const backup = await backUp(page);
  expect(backup).toContain("A short piece.");
  expect(backup).not.toContain(KEY);
  expect(backup).not.toContain("gemma-4");

  await page.getByRole("button", { name: "File menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Export" }).click();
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

test("Settings → AI fits a 320-wide screen with a connected provider open, with no sideways scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const openRouter = answerOpenRouter(page, (route) => {
    if (new URL(route.request().url()).pathname === "/api/v1/models")
      return openRouter.json(route, 200, OPENROUTER_MODELS);
    return openRouter.json(route, 200, {
      data: { label: "sk-or-v1-tes…", limit: 5, limit_remaining: 4.5 },
    });
  });
  await openRouter.ready;
  await start(page);
  const dialog = await openAi(page);
  const item = await openProvider(dialog, "OpenRouter");
  await typeKey(item, KEY);
  await page.keyboard.press("Enter");
  await expect(item.locator("[data-credit]")).toHaveText("$4.50 left");
  await expect(stateOf(item)).toHaveText("In use");
  // Measured once the list has named the model, with its id beside it. Until
  // then the id stands in the provider's row too.
  await expect(item.getByRole("combobox", { name: "Model" })).toHaveText(
    /Gemma 4 26B A4B.*google\/gemma-4-26b-a4b-it/,
  );
  // Nothing in the dialog passes its right edge, and nothing scrolls along.
  const over = await dialog.evaluate((box) => {
    const edge = box.getBoundingClientRect().right;
    return [...box.querySelectorAll("*")]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.right > edge + 0.5;
      })
      .map((el) => el.outerHTML.slice(0, 80));
  });
  expect(over).toEqual([]);
  expect(await item.evaluate((li) => li.scrollWidth <= li.clientWidth)).toBe(
    true,
  );
  // The name is there in full.
  const name = item.locator("[data-header] .truncate").first();
  await expect(name).toHaveText("OpenRouter");
  expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
});
