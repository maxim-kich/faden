import { test, expect, type Page, type Route } from "./test";

// AI proofreading from the click to the result. OpenRouter is never asked
// for real: a route answers as the model would, finding a few known slips
// in the blocks it is sent. The key is made up.
const KEY = "sk-or-v1-test-key-not-real-0123456789";
const SLIPS: Record<string, string> = {
  recieve: "receive",
  teh: "the",
  wierd: "weird",
  adress: "address",
};

type Model = {
  /** The text of each request's blocks, in order. */
  asked: string[][];
  /** Holds every answer until the returned function is called. */
  hold(): () => void;
  /** The next answers fail with this status and OpenRouter's message. */
  fail(status: number | null): void;
};

async function fakeModel(page: Page): Promise<Model> {
  const asked: string[][] = [];
  let gate: Promise<void> = Promise.resolve();
  let failing: number | null = null;
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Title",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
  const answer = async (route: Route) => {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    expect(route.request().headers()["authorization"]).toBe(`Bearer ${KEY}`);
    const body = route.request().postDataJSON();
    const message: string = body.messages.at(-1).content;
    const blocks: string[] = JSON.parse(message).blocks.map(
      (b: { text: string }) => b.text,
    );
    asked.push(blocks);
    await gate;
    if (failing !== null)
      return route
        .fulfill({
          status: failing,
          headers: cors,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: failing, message: "No." } }),
        })
        .catch(() => {});
    const edits = blocks.flatMap((text, i) =>
      Object.entries(SLIPS)
        .filter(([wrong]) => new RegExp(`\\b${wrong}\\b`).test(text))
        .map(([wrong, right]) => ({
          block: i + 1,
          original: wrong,
          replacement: right,
          context: wrong,
          kind: "spelling",
          reason: "Misspelled word.",
        })),
    );
    await route
      .fulfill({
        status: 200,
        headers: cors,
        contentType: "application/json",
        body: JSON.stringify({
          model: "test/model",
          choices: [
            {
              message: { content: JSON.stringify({ edits }) },
              finish_reason: "stop",
            },
          ],
        }),
      })
      // A cancelled proofread's request is gone by then.
      .catch(() => {});
  };
  await page.route("https://openrouter.ai/**", answer);
  return {
    asked,
    hold() {
      let release = () => {};
      gate = new Promise((done) => (release = done));
      return release;
    },
    fail(status) {
      failing = status;
    },
  };
}

async function start(
  page: Page,
  { key = true, edits = "approve" }: { key?: boolean; edits?: string } = {},
) {
  await page.addInitScript(
    ({ key, edits }) => {
      if (sessionStorage.getItem("proofread-test")) return;
      sessionStorage.setItem("proofread-test", "1");
      if (key) localStorage.setItem("faden.ai.key", key);
      localStorage.setItem(
        "faden.ai.settings",
        JSON.stringify({ model: "test/model", edits }),
      );
    },
    { key: key ? KEY : null, edits },
  );
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
}

const editor = (page: Page) => page.locator(".tiptap");

/** Selects the first place `text` is written, in the visual editor or the
 *  source view, as a writer's drag would. */
async function select(page: Page, text: string) {
  await page.evaluate((text) => {
    const root = document.querySelector(".tiptap, .cm-content")!;
    (root as HTMLElement).focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = (n as Text).data.indexOf(text);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(n, at);
      range.setEnd(n, at + text.length);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    throw new Error(`“${text}” isn’t on the page`);
  }, text);
}

const selectionButton = (page: Page) =>
  page.getByRole("button", { name: "Proofread selection with AI" });
const pageButton = (page: Page) =>
  page.getByRole("button", { name: "Proofread the whole page with AI" });
const item = (page: Page) => page.locator(".proofread-item");

async function tooltipOf(page: Page, button: ReturnType<typeof pageButton>) {
  // From elsewhere, so a tooltip a click closed opens again.
  await page.mouse.move(0, 0);
  await button.hover();
  return page.getByRole("tooltip");
}

test("a selection is proofread from the button beside it; Auto makes the edits as one undoable step", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("A wierd day.");
  await select(page, "I recieve teh letter.");
  const button = selectionButton(page);
  await expect(button).toBeVisible();
  await expect(button).toHaveAttribute(
    "title",
    "Proofread selection with AI: sends it to OpenRouter",
  );
  const release = model.hold();
  await button.click();

  // While it runs: the line, the overlay and the item beside the text.
  await expect(item(page)).toHaveText("AI proofread in progress");
  await expect(page.locator(".proofread-line.running")).toHaveCount(1);
  await expect(page.locator(".proofread-overlay")).toHaveCount(1);
  await expect
    .poll(() => page.locator(".proofread-line").evaluate((l) => l.clientHeight))
    .toBeGreaterThan(10);
  // Only the selection was sent.
  expect(model.asked).toEqual([["I recieve teh letter."]]);
  // The same text can't be proofread twice; the whole page can't start
  // beside it; other text can.
  await select(page, "recieve teh");
  await expect(selectionButton(page)).toHaveAttribute("aria-disabled", "true");
  await expect(selectionButton(page)).toHaveAttribute(
    "title",
    "A proofread is in progress.",
  );
  await expect(pageButton(page)).toHaveAttribute("aria-disabled", "true");
  await expect(await tooltipOf(page, pageButton(page))).toHaveText(
    "A proofread is in progress.",
  );
  await select(page, "A wierd day.");
  await expect(selectionButton(page)).not.toHaveAttribute("aria-disabled");

  release();
  await expect(item(page)).toContainText("2 edits made");
  await expect(page.locator(".proofread-overlay")).toHaveCount(0);
  await expect(editor(page)).toHaveText("I receive the letter.A wierd day.");
  await item(page).getByRole("button", { name: "Undo" }).click();
  await expect(editor(page)).toHaveText("I recieve teh letter.A wierd day.");
  await expect(item(page)).toHaveCount(0);

  // Again, and this time the editor's own Undo takes it all back in one.
  await select(page, "I recieve teh letter.");
  await selectionButton(page).click();
  await expect(editor(page)).toHaveText("I receive the letter.A wierd day.");
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor(page)).toHaveText("I recieve teh letter.A wierd day.");
});

test("the whole page is proofread from the formatting bar; Approve shows the count, Accept all and Discard", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page);
  await editor(page).fill("I recieve teh letter.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("A wierd day.");
  await expect(await tooltipOf(page, pageButton(page))).toHaveText(
    "Proofread the whole page with AI: sends it to OpenRouter",
  );
  await pageButton(page).click();
  await expect(item(page)).toContainText("3 suggestions");
  expect(model.asked).toEqual([["I recieve teh letter.", "A wierd day."]]);
  // Waiting suggestions block a new proofread of the same text.
  await expect(pageButton(page)).toHaveAttribute("aria-disabled", "true");
  await item(page).getByRole("button", { name: "Discard" }).click();
  await expect(item(page)).toHaveCount(0);
  await expect(editor(page)).toHaveText("I recieve teh letter.A wierd day.");

  await pageButton(page).click();
  await item(page).getByRole("button", { name: "Accept all" }).click();
  await expect(item(page)).toContainText("3 edits made");
  await expect(editor(page)).toHaveText("I receive the letter.A weird day.");
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor(page)).toHaveText("I recieve teh letter.A wierd day.");

  // Nothing about it is kept: a reload leaves the text as it is.
  await page.keyboard.press("ControlOrMeta+y");
  await page.reload();
  await expect(editor(page)).toHaveText("I receive the letter.A weird day.");
  await expect(item(page)).toHaveCount(0);
});

test("a running proofread can be cancelled and leaves nothing behind; a clean text says so", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  const release = model.hold();
  await pageButton(page).click();
  await expect(item(page)).toHaveText("AI proofread in progress");
  await item(page).getByRole("button", { name: "Cancel proofread" }).click();
  await expect(item(page)).toHaveCount(0);
  await expect(page.locator(".proofread-overlay, .proofread-line")).toHaveCount(
    0,
  );
  release();
  await expect(pageButton(page)).not.toHaveAttribute("aria-disabled");
  await expect(editor(page)).toHaveText("I recieve teh letter.");

  await editor(page).fill("All is well here.");
  await pageButton(page).click();
  await expect(item(page)).toContainText("No slips found.");
  await item(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(item(page)).toHaveCount(0);
});

test("the file panel shows a running proofread, also in a file switched away from, whose edits are made there", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  const release = model.hold();
  await pageButton(page).click();
  const mark = page.getByRole("img", { name: "AI proofread in progress" });
  await expect(mark).toHaveCount(1);

  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.getByRole("textbox", { name: "File name" }).fill("Second");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Second");
  await expect(mark).toHaveCount(1);
  release();
  await expect(mark).toHaveCount(0);
  // A quiet mark says it ended there, until the file is opened.
  const done = page.getByRole("img", { name: "AI proofread finished" });
  await expect(done).toHaveCount(1);
  await page.getByRole("button", { name: "Untitled", exact: true }).click();
  await expect(editor(page)).toHaveText("I receive the letter.");
  await expect(done).toHaveCount(0);
  await expect(item(page)).toContainText("2 edits made");
  // Made while the file was closed, they are still taken back by Undo.
  await item(page).getByRole("button", { name: "Undo" }).click();
  await expect(editor(page)).toHaveText("I recieve teh letter.");
  await expect(item(page)).toHaveCount(0);
});

test("a failure is shown in plain words, with Try again", async ({ page }) => {
  const model = await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  model.fail(402);
  await pageButton(page).click();
  await expect(item(page)).toContainText(
    "The OpenRouter account is out of credit.",
  );
  await expect(page.locator(".proofread-overlay")).toHaveCount(0);
  model.fail(null);
  await item(page).getByRole("button", { name: "Try again" }).click();
  await expect(item(page)).toContainText("2 edits made");
  await expect(editor(page)).toHaveText("I receive the letter.");
});

test("typing during the request keeps both the typing and the right edits", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  const release = model.hold();
  await pageButton(page).click();
  await expect(item(page)).toHaveText("AI proofread in progress");
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.type("Today ");
  await page.keyboard.press("End");
  await page.keyboard.type(" More adress here.");
  release();
  await expect(item(page)).toContainText("2 edits made");
  await expect(editor(page)).toHaveText(
    "Today I receive the letter. More adress here.",
  );
});

test("with no key the button opens Settings → AI and sends nothing; offline it says why it can't start", async ({
  page,
  context,
}) => {
  const model = await fakeModel(page);
  await start(page, { key: false });
  await editor(page).fill("I recieve teh letter.");
  await pageButton(page).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(
    dialog.getByRole("heading", { name: "AI proofreading" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(model.asked).toEqual([]);

  await context.setOffline(true);
  await expect(pageButton(page)).toHaveAttribute("aria-disabled", "true");
  await expect(await tooltipOf(page, pageButton(page))).toHaveText(
    "Proofreading needs an internet connection.",
  );
  await context.setOffline(false);
  await expect(pageButton(page)).not.toHaveAttribute("aria-disabled");
});

test("in the source view a proofread starts, shows its progress and makes its edits", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("A wierd day.");
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  const source = page.locator(".cm-content");
  await expect(source).toBeVisible();
  await select(page, "A wierd day.");
  const release = model.hold();
  await selectionButton(page).click();
  await expect(item(page)).toHaveText("AI proofread in progress");
  await expect(page.locator(".proofread-line.running")).toHaveCount(1);
  expect(model.asked).toEqual([["A wierd day."]]);
  release();
  await expect(item(page)).toContainText("1 edit made");
  await expect(source).toContainText("A weird day.");
  await expect(source).toContainText("I recieve teh letter.");
  await item(page).getByRole("button", { name: "Undo" }).click();
  await expect(source).toContainText("A wierd day.");
});

test("Undo in the item takes back exactly the proofread's edits, after more typing too, and only while the text is as they left it", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  await pageButton(page).click();
  await expect(item(page)).toContainText("2 edits made");
  // Typing that is taken out again leaves the text as the edits left it.
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("x");
  await expect(item(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  await page.keyboard.press("Backspace");
  await item(page).getByRole("button", { name: "Undo" }).click();
  await expect(editor(page)).toHaveText("I recieve teh letter.");
  // The reverse is a step of its own: the editor's undo brings the edits
  // back, and its undo again leaves the writer's typing as it was.
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor(page)).toHaveText("I receive the letter.");
});

test("an answer that arrives after switching to the source view is made there", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  const release = model.hold();
  await pageButton(page).click();
  await expect(item(page)).toHaveText("AI proofread in progress");
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  const source = page.locator(".cm-content");
  await expect(source).toBeVisible();
  release();
  await expect(item(page)).toContainText("2 edits made");
  await expect(source).toHaveText("I receive the letter.");
  await item(page).getByRole("button", { name: "Undo" }).click();
  await expect(source).toHaveText("I recieve teh letter.");
});

test("when proofreading can't be loaded, the page stays and the buttons say so or wait", async ({
  page,
}) => {
  await fakeModel(page);
  // Both parts fail to load, as offline before they were kept for it.
  const blocked = /proofreadScreen|ProofreadSelection/;
  const block = (route: Route) => route.abort("internetdisconnected");
  await page.route(blocked, block);
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  await select(page, "recieve");
  await pageButton(page).click();
  await expect(await tooltipOf(page, pageButton(page))).toHaveText(
    "Proofreading couldn’t be loaded. Check your internet connection and try again.",
  );
  // The page and the writing are still there; no button beside the text.
  await expect(editor(page)).toHaveText("I recieve teh letter.");
  await expect(selectionButton(page)).toHaveCount(0);

  // Once they can load, the next try works.
  await page.unroute(blocked, block);
  await select(page, "I recieve teh letter.");
  await expect(selectionButton(page)).toBeVisible();
  await pageButton(page).click();
  await expect(item(page)).toContainText("2 edits made");
});

test("after an item's button is used from the keyboard, the focus goes back to the writing", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("All is well here.");
  await pageButton(page).click();
  await expect(item(page)).toContainText("No slips found.");
  await item(page).getByRole("button", { name: "Dismiss" }).focus();
  await page.keyboard.press("Enter");
  await expect(item(page)).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
});
