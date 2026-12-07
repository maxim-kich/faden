import { test, expect, type Page, type Route } from "./test";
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
  // It says who receives the text, and that nothing goes before a proofread.
  await expect(dialog.getByText("Provider: OpenRouter")).toBeVisible();
  await expect(
    dialog.getByText("Nothing is sent until you start a proofread."),
  ).toBeVisible();
  const key = dialog.getByLabel("OpenRouter key");
  await expect(key).toHaveAttribute("type", "password");
  await expect(
    dialog.getByRole("button", { name: "Check key" }),
  ).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: "Remove key" }),
  ).toBeDisabled();
  await key.fill(KEY);
  await dialog.getByRole("button", { name: "Show key" }).click();
  await expect(key).toHaveAttribute("type", "text");
  await dialog.getByRole("button", { name: "Hide key" }).click();
  await expect(key).toHaveAttribute("type", "password");

  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  dialog = await openAi(page);
  await expect(dialog.getByLabel("OpenRouter key")).toHaveValue(KEY);
  await expect(dialog.getByLabel("OpenRouter key")).toHaveAttribute(
    "type",
    "password",
  );
  await dialog.getByRole("button", { name: "Remove key" }).click();
  await expect(dialog.getByLabel("OpenRouter key")).toHaveValue("");
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  dialog = await openAi(page);
  await expect(dialog.getByLabel("OpenRouter key")).toHaveValue("");
});

test("Check key says whether OpenRouter takes the key, and when it can't be reached", async ({
  page,
}) => {
  let next: "ok" | "refused" | "offline" = "ok";
  const openRouter = answerOpenRouter(page, (route) => {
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
  await dialog.getByLabel("OpenRouter key").fill(KEY);
  await dialog.getByLabel("Model").fill("some/model");
  await dialog.getByText("Auto", { exact: true }).click();
  // Typing a key and choosing never asks OpenRouter anything.
  expect(openRouter.asked()).toEqual([]);

  const check = dialog.getByRole("button", { name: "Check key" });
  const status = dialog.getByRole("status");
  await check.click();
  await expect(status).toHaveText("The key works. It can spend $4.50 more.");
  expect(openRouter.asked()).toEqual(["GET /api/v1/key"]);

  next = "refused";
  await check.click();
  await expect(status).toHaveText(
    "OpenRouter didn’t accept the key in Settings → AI.",
  );

  next = "offline";
  await check.click();
  await expect(status).toHaveText(
    "Couldn’t reach OpenRouter. Check your internet connection.",
  );
  // A changed key clears what was found about the old one.
  await dialog.getByLabel("OpenRouter key").fill(`${KEY}x`);
  await expect(status).toHaveText("");
  expect(openRouter.asked()).toHaveLength(3);
});

test("the model and the choice of edits are kept on this device", async ({
  page,
}) => {
  await start(page);
  let dialog = await openAi(page);
  const model = dialog.getByLabel("Model");
  await expect(model).toHaveValue("anthropic/claude-haiku-5.5");
  const approve = dialog.getByRole("radio", { name: /Approve/ });
  const auto = dialog.getByRole("radio", { name: /Auto/ });
  await expect(approve).toBeChecked();
  await auto.check();
  await model.fill("");
  // Emptied while typing, it stays empty until the writer leaves it.
  await expect(model).toHaveValue("");
  await model.pressSequentially("z-ai/glm-5.3-flash");
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  dialog = await openAi(page);
  await expect(dialog.getByLabel("Model")).toHaveValue("z-ai/glm-5.3-flash");
  await expect(dialog.getByRole("radio", { name: /Auto/ })).toBeChecked();
  // Left empty, it is the default again.
  await dialog.getByLabel("Model").fill("");
  await dialog.getByLabel("OpenRouter key").focus();
  await expect(dialog.getByLabel("Model")).toHaveValue(
    "anthropic/claude-haiku-5.5",
  );
});

test("a save this device refuses says so", async ({ page }) => {
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith("faden.ai."))
        throw new DOMException(
          "The quota has been exceeded.",
          "QuotaExceededError",
        );
      return setItem.call(this, key, value);
    };
  });
  await start(page);
  const dialog = await openAi(page);
  await dialog.getByLabel("OpenRouter key").fill(KEY);
  const alert = dialog.getByRole("alert");
  await expect(alert).toHaveText(
    "Not saved. This browser didn’t let Faden save it, because its storage is full. It is kept until Faden closes.",
  );
  await expect(alert).not.toContainText(KEY);
  // What was typed still counts until the page closes.
  await expect(dialog.getByLabel("OpenRouter key")).toHaveValue(KEY);
  await dialog.getByRole("radio", { name: /Auto/ }).check();
  await expect(alert).toBeVisible();
});

test("the key is never in the writing, a backup or an export", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("A short piece.");
  const dialog = await openAi(page);
  await dialog.getByLabel("OpenRouter key").fill(KEY);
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
