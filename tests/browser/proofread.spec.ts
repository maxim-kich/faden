import { test, expect, type Page, type Route } from "./test";
import { savedWorkspace } from "./helpers";

// AI proofreading from the click to the result. OpenRouter is never asked
// for real: a route answers as the model would, finding a few known slips
// in the blocks it is sent. The key is made up.
const KEY = "sk-or-v1-test-key-not-real-0123456789";
const SLIPS: Record<string, string> = {
  recieve: "receive",
  teh: "the",
  wierd: "weird",
  adress: "address",
  mistakke: "mistake",
  cwo: "cow",
  dgo: "dog",
  CEO: "the CEO",
  small: "a small",
  Idea: "idea",
  toxic: "toxic.",
  wief: "wife",
};

type Model = {
  /** The text of each request's blocks, in order. */
  asked: string[][];
  /** Holds every answer until the returned function is called. */
  hold(): () => void;
  /** The next answers fail with this status and OpenRouter's message. */
  fail(status: number | null): void;
  /** From now on, only this slip, in the first line that holds `line`
   *  (or the slip), with that line as its context. */
  only(wrong: string, line?: string): void;
};

async function fakeModel(page: Page): Promise<Model> {
  const asked: string[][] = [];
  let gate: Promise<void> = Promise.resolve();
  let failing: number | null = null;
  let only: string | null = null;
  let onlyLine: string | null = null;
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
    const firstLine = (text: string) =>
      text.split("\n").find((line) => line.includes(onlyLine ?? only!));
    const edits = only
      ? blocks.flatMap((text, i) => {
          const line = firstLine(text);
          return line && !line.includes(SLIPS[only!])
            ? [
                {
                  block: i + 1,
                  original: only,
                  replacement: SLIPS[only!],
                  context: line,
                  kind: "spelling",
                  reason: "Misspelled word.",
                },
              ]
            : [];
        })
      : blocks.flatMap((text, i) => [
          // A formatting slip, for edits of Markdown syntax.
          ...(text.includes("bold me") && !text.includes("**bold me**")
            ? [
                {
                  block: i + 1,
                  original: "bold me",
                  replacement: "**bold me**",
                  context: "bold me",
                  kind: "formatting",
                  reason: "Missing bold.",
                },
              ]
            : []),
          ...Object.entries(SLIPS)
            // Whole words, in any alphabet, not already fixed: the second
            // reading sees the first's fixes made.
            .filter(([wrong, right]) =>
              [
                ...text.matchAll(
                  new RegExp(`(?<!\\p{L})${wrong}(?!\\p{L})`, "gu"),
                ),
              ].some((m) => {
                const at = m.index - right.indexOf(wrong);
                return text.slice(at, at + right.length) !== right;
              }),
            )
            .map(([wrong, right]) => ({
              block: i + 1,
              original: wrong,
              replacement: right,
              context: wrong,
              kind: "spelling",
              reason: "Misspelled word.",
            })),
        ]);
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
    only(wrong, line) {
      only = wrong;
      onlyLine = line ?? null;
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

/** Selects the first place `text` is written (or the one after `skip`
 *  others), in the visual editor or the source view, as a writer's drag
 *  would. */
async function select(page: Page, text: string, skip = 0) {
  await page.evaluate(
    ([text, skip]) => {
      const root = document.querySelector(".tiptap, .cm-content")!;
      (root as HTMLElement).focus();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const at = (n as Text).data.indexOf(text);
        if (at < 0 || skip-- > 0) continue;
        const range = document.createRange();
        range.setStart(n, at);
        range.setEnd(n, at + text.length);
        const selection = getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
      throw new Error(`“${text}” isn’t on the page`);
    },
    [text, skip] as const,
  );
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
  // The first of its two readings.
  expect(model.asked[0]).toEqual(["I recieve teh letter.", "A wierd day."]);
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
  await expect(editor(page)).toHaveText("I receive the letter.A weird day.");
  // Once that is saved.
  await expect
    .poll(async () =>
      (await savedWorkspace(page)).docs.map((d: any) => d.markdown),
    )
    .toContain("I receive the letter.\n\nA weird day.");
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
  // Made while the file was closed: no Undo in the item, and the way back
  // is in History.
  await expect(item(page)).toHaveText(
    "2 edits made while this file was closed. The text from before is in History.History",
  );
  await expect(item(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  await item(page).getByRole("button", { name: "History" }).click();
  await expect(page.locator("#history-panel-title")).toBeVisible();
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

test("after a switch of view there is no Undo in the item; it points to History, which holds the text from before", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  await pageButton(page).click();
  await expect(item(page)).toContainText("2 edits made");
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  await expect(page.locator(".cm-content")).toBeVisible();
  await expect(item(page)).toContainText(
    "2 edits made. The text from before is in History.",
  );
  await expect(item(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  // The visual editor opens anew from the text: still no Undo there, and
  // History holds the text from before.
  await page.getByRole("button", { name: "Visual editor" }).click();
  await expect(editor(page)).toHaveText("I receive the letter.");
  await expect(item(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  await item(page).getByRole("button", { name: "History" }).click();
  await expect(page.locator("#history-panel-title")).toBeVisible();
  await expect
    .poll(async () =>
      (await savedWorkspace(page)).docs.flatMap((d: any) =>
        (d.revisions ?? []).map((r: any) => r.markdown),
      ),
    )
    .toContain("I recieve teh letter.");
});

/** Opens a file from outside Faden, in a form the editor writes otherwise:
 *  a final line break, `_italic_`, `* ` bullets. */
async function importFile(page: Page) {
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({
    name: "Letter.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("I recieve teh _letter_.\n\n* one wierd item\n* two\n"),
  });
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Letter");
}

test("a file in another form: Undo in the item works in the editor that made the edits", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page, { edits: "auto" });
  await importFile(page);
  await pageButton(page).click();
  await expect(item(page)).toContainText("3 edits made");
  await expect(editor(page)).toContainText("I receive the letter.");
  await expect(editor(page)).toContainText("one weird item");
  await item(page).getByRole("button", { name: "Undo" }).click();
  await expect(item(page)).toHaveCount(0);
  await expect(editor(page)).toContainText("I recieve teh letter.");
  await expect(editor(page)).toContainText("one wierd item");
  await expect(editor(page).locator("em")).toHaveText("letter");
});

test("a proofread of a file in another form ends when the file is closed, and makes nothing", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page, { edits: "auto" });
  await importFile(page);
  const release = model.hold();
  await pageButton(page).click();
  await expect(item(page)).toHaveText("AI proofread in progress");
  await page.getByRole("button", { name: "Untitled", exact: true }).click();
  release();
  await page.getByRole("button", { name: "Letter", exact: true }).click();
  await expect(item(page)).toContainText(ENDED);
  await expect(editor(page)).toContainText("I recieve teh letter.");
  await expect(editor(page)).toContainText("one wierd item");
  expect(model.asked).toHaveLength(1);
});

/** Opens `text` as a file from outside Faden. */
async function openFile(page: Page, text: string, title = "Letter") {
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({
    name: `${title}.md`,
    mimeType: "text/markdown",
    buffer: Buffer.from(text),
  });
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue(title);
}

async function toSource(page: Page) {
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  await expect(page.locator(".cm-content")).toBeVisible();
}
async function toVisual(page: Page) {
  await page
    .getByRole("button", { name: "Visual editor", exact: true })
    .click();
  await expect(editor(page)).toBeVisible();
}

const ENDED = "The proofread ended because the view changed.";
const again = (page: Page) =>
  item(page).getByRole("button", { name: "Proofread again" });

test("a proofread in the source view of a file in another form ends at a switch, so a deleted item can't pass its fix to its twin", async ({
  page,
}) => {
  const model = await fakeModel(page);
  model.only("teh", "Second");
  await start(page);
  await openFile(page, "1) First: teh\n1) Second: teh\n\nEnd.\n");
  await toSource(page);
  await select(page, "Second: teh");
  await selectionButton(page).click();
  await expect(item(page)).toContainText("1 suggestion");
  await toVisual(page);
  await expect(item(page)).toHaveText(`${ENDED}Proofread again`);
  await expect(page.locator(".proofread-line")).toHaveCount(0);
  // The second item deleted, then back: nothing left to accept.
  await editor(page).locator("li").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(editor(page).locator("li")).toHaveText(["First: teh"]);
  await toSource(page);
  await expect(
    item(page).getByRole("button", { name: "Accept all" }),
  ).toHaveCount(0);
  await expect(page.locator(".cm-content")).toContainText("First: teh");
  // A new proofread starts at once, here.
  model.only("teh");
  await again(page).click();
  await expect(item(page)).toContainText("1 suggestion");
});

test("a proofread kept through a switch of a file in Faden's form ends when an edit there makes the forms differ", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await editor(page).fill("I recieve teh letter.");
  await pageButton(page).click();
  await expect(item(page)).toContainText("2 suggestions");
  await toSource(page);
  await expect(item(page)).toContainText("2 suggestions");
  // "_" for emphasis, which the visual editor writes as "*".
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("\n\n_Yours_");
  await expect(item(page)).toContainText("2 suggestions");
  await toVisual(page);
  await expect(item(page)).toContainText(ENDED);
  await expect(editor(page)).toContainText("I recieve teh letter.");
  await again(page).click();
  await expect(item(page)).toContainText("2 suggestions");
});

test("a failed proofread of a file in another form is gone after a switch, with no Try again on the other text", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page);
  await openFile(page, "Title\n=====\n\nSome text with teh typo.\n");
  await select(page, "Some text with teh typo.");
  const release = model.hold();
  model.fail(402);
  await selectionButton(page).click();
  await expect(item(page)).toHaveText("AI proofread in progress");
  await toSource(page);
  await expect(item(page)).toContainText(ENDED);
  release();
  await expect(item(page)).toHaveCount(1);
  await expect(item(page)).toContainText(ENDED);
  await expect(
    item(page).getByRole("button", { name: "Try again" }),
  ).toHaveCount(0);
  await expect(page.locator(".cm-content")).toContainText("Title=====");
  expect(model.asked).toHaveLength(1);
});

test("an Auto proofread of a file in another form makes nothing after a switch, also once the file can only be shown as source", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page, { edits: "auto" });
  await openFile(page, "* one item\n\nSome text with teh typo.\n");
  const release = model.hold();
  await pageButton(page).click();
  await expect(item(page)).toHaveText("AI proofread in progress");
  await toSource(page);
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("\n<div>raw</div>\n");
  release();
  await expect(item(page)).toContainText(ENDED);
  await expect(page.locator(".cm-content")).toContainText(
    "Some text with teh typo.",
  );
  expect(model.asked).toHaveLength(1);
  await again(page).click();
  await expect(item(page)).toContainText("1 edit made");
  await expect(page.locator(".cm-content")).toContainText(
    "Some text with the typo.",
  );
  await expect(page.locator(".cm-content")).toContainText("* one item");
});

const SETEXT = "Title\n=====\n\nSome text with teh typo.\n";

test("renaming another file keeps the open file's waiting suggestions", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await openFile(page, SETEXT);
  await pageButton(page).click();
  await expect(item(page)).toContainText("1 suggestion");
  await page
    .getByRole("button", { name: "File actions: Untitled", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Other");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "File actions: Other", exact: true }),
  ).toBeVisible();
  await expect(item(page)).toContainText("1 suggestion");
  await item(page).getByRole("button", { name: "Accept all" }).click();
  await expect(item(page)).toContainText("1 edit made");
  await expect(editor(page).locator("p")).toHaveText(
    "Some text with the typo.",
  );
});

test("an Auto answer that arrives after another file is opened changes nothing in a file in another form", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page, { edits: "auto" });
  await openFile(page, SETEXT);
  const release = model.hold();
  await pageButton(page).click();
  await expect(item(page)).toHaveText("AI proofread in progress");
  await openFile(page, "Another file.\n", "Second");
  release();
  await expect(
    page.getByRole("img", { name: "AI proofread finished" }),
  ).toHaveCount(1);
  expect(
    (await savedWorkspace(page)).docs.find((d: any) => d.title === "Letter")
      .markdown,
  ).toBe(SETEXT);
  await page.getByRole("button", { name: "Letter", exact: true }).click();
  await expect(item(page)).toContainText(ENDED);
  await expect(editor(page).locator("p")).toHaveText(
    "Some text with teh typo.",
  );
});

for (const fromSource of [true, false])
  test(`a file typed in the source view with a final line break keeps its proofread from ${fromSource ? "the source view to the visual editor" : "the visual editor to the source view"}`, async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page);
    await toSource(page);
    await page.locator(".cm-content").click();
    await page.keyboard.type("A first line.\n\nI recieve teh letter.\n");
    if (!fromSource) await toVisual(page);
    await pageButton(page).click();
    await expect(item(page)).toContainText("2 suggestions");
    await (fromSource ? toVisual(page) : toSource(page));
    await expect(item(page)).toContainText("2 suggestions");
    await expect(page.locator(".proofread-line")).toHaveCount(1);
    await item(page).getByRole("button", { name: "Accept all" }).click();
    await expect(item(page)).toContainText("2 edits made");
    if (fromSource)
      await expect(editor(page).locator("p")).toHaveText([
        "A first line.",
        "I receive the letter.",
      ]);
    else
      await expect(page.locator(".cm-content")).toHaveText(
        "A first line.I receive the letter.",
      );
  });

test("in a file whose two forms are the same, suggestions are shown and accepted in both views", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await editor(page).fill("I recieve teh letter.");
  await pageButton(page).click();
  await expect(item(page)).toContainText("2 suggestions");
  await toSource(page);
  await expect(item(page)).toContainText("2 suggestions");
  await expect(page.locator(".proofread-line")).toHaveCount(1);
  await item(page).getByRole("button", { name: "Accept all" }).click();
  await expect(item(page)).toContainText("2 edits made");
  await expect(page.locator(".cm-content")).toHaveText("I receive the letter.");
});

test("Try again proofreads the same text in a file whose title is underlined", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page, { edits: "auto" });
  await openFile(
    page,
    "Title\n=====\n\nFirst para.\n\nSecond para with teh typo.\n",
  );
  await select(page, "Second para with teh typo.");
  model.fail(402);
  await selectionButton(page).click();
  await expect(item(page)).toContainText(
    "The OpenRouter account is out of credit.",
  );
  model.fail(null);
  await item(page).getByRole("button", { name: "Try again" }).click();
  await expect(item(page)).toContainText("1 edit made");
  // Each time the same paragraph, read twice once it works.
  expect(model.asked.flat().map((t) => t.slice(0, 16))).toEqual(
    Array(model.asked.length).fill("Second para with"),
  );
  await expect(editor(page).locator("p").last()).toHaveText(
    "Second para with the typo.",
  );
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

test("suggestions left out because the text changed while the proofread ran are counted in the item", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  const release = model.hold();
  await pageButton(page).click();
  await expect(item(page)).toHaveText("AI proofread in progress");
  // The writer fixes one of the slips by hand meanwhile.
  await select(page, "teh");
  await page.keyboard.type("the");
  release();
  await expect(item(page)).toContainText(
    "1 edit made. 1 suggestion was left out because the text changed while the proofread ran.",
  );
  await expect(editor(page)).toHaveText("I receive the letter.");
});

test("a paragraph that ends with a typed space takes its fixes", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page, { edits: "auto" });
  // A space before Enter stays in the editor, though the Markdown leaves
  // it out of what the paragraph reads.
  await editor(page).click();
  await page.keyboard.type("I want to come, a mistakke here. ");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Second paragraph.");
  await pageButton(page).click();
  await expect(item(page)).toContainText("1 edit made.");
  await expect(editor(page)).toContainText("a mistake here.");
});

test("a whole-page proofread runs in the file it was started in, even when its code arrives after a switch", async ({
  page,
}) => {
  const model = await fakeModel(page);
  // The proofreading code arrives late.
  let arrive = () => {};
  const late = new Promise<void>((done) => (arrive = done));
  await page.route(/proofreadScreen/, async (route) => {
    await late;
    await route.continue();
  });
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  await pageButton(page).click();
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.getByRole("textbox", { name: "File name" }).fill("Second");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Second");
  await editor(page).fill("A wierd day.");
  arrive();
  await expect(
    page.getByRole("img", { name: "AI proofread finished" }),
  ).toHaveCount(1);
  expect(model.asked[0]).toEqual(["I recieve teh letter."]);
  expect(model.asked.flat()).not.toContain("A wierd day.");
  await expect(editor(page)).toHaveText("A wierd day.");
  await page.getByRole("button", { name: "Untitled", exact: true }).click();
  await expect(editor(page)).toHaveText("I receive the letter.");
});

/** A long text as a web page or a word processor pastes it: every
 *  paragraph ends with a non-breaking space, and non-breaking spaces,
 *  «» and „“ quotes, dashes, letters with accents, a soft hyphen, a line
 *  break, a tab, and characters the Markdown writer escapes are all
 *  through it. What the test needs is those, not the language. */
async function pasteFromWeb(page: Page) {
  const N = "\u00a0";
  const paras = [
    `In${N}this letter there is a mistakke and${N}— as usual —${N}a long dash.`,
    `«Hello», — he said. „Here“ all is well, naïve café, and${N}the dgo sleeps.`,
    `The first line, where a mistakke<br>second line of the same thought.`,
    `Price 5 * 3 = 15, and _underlined_ and #hashtag, [brackets] and &lt;angle&gt; &amp; cwo.`,
    `1984. The year the cwo went away.`,
    // "com" and "ing" joined by a soft hyphen.
    `\tWith a tab the dgo barks, and com\u00ading is not allowed.`,
  ];
  // Each paragraph once, as in real writing: a copy number makes each its
  // own (the "1984." one keeps its number at the start).
  const html = Array.from({ length: 4 }, (_, n) =>
    paras
      .map(
        (p) =>
          `<p><span style="font-size:12pt">${p} Part ${n + 1}.</span>&nbsp;</p>`,
      )
      .join(""),
  ).join("");
  await editor(page).click();
  // As the browser's paste hands it to the editor.
  await page.evaluate((html) => {
    const view = (document.querySelector(".tiptap") as any).editor.view;
    view.pasteHTML(html);
  }, html);
  await expect(editor(page)).toContainText("The year the cwo went away.");
}

for (const edits of ["approve", "auto"])
  test(`every ordinary fix in a long pasted text is made in the visual editor (${edits})`, async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page, { edits });
    await pasteFromWeb(page);
    await pageButton(page).click();
    if (edits === "approve") {
      await expect(item(page)).toContainText("24 suggestions");
      await item(page).getByRole("button", { name: "Accept all" }).click();
    }
    await expect(item(page)).toHaveText("24 edits made.Undo");
    await expect(editor(page)).not.toContainText("mistakke");
    await expect(editor(page)).not.toContainText("cwo");
    await expect(editor(page)).not.toContainText("dgo");
    await expect(editor(page)).toContainText(
      "1984. The year the cow went away.",
    );
  });

/** The owner's writing as they typed it: lines joined with Shift+Enter
 *  after a space or two, empty paragraphs, and a quote between them. */
async function typeOwnersText(page: Page) {
  await editor(page).click();
  await page.keyboard.type("Is my boss toxic  ");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("A message from CEO of it.");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type('"Please! No initiatives"');
  await page.getByRole("button", { name: "Quote" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Quote" }).click();
  await page.keyboard.press("Enter");
  await page.keyboard.type("I did small talk about my wief ");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type(" A job unrelated Idea, etc.");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Am I right?");
  await expect(editor(page).locator("blockquote")).toHaveCount(1);
}

for (const edits of ["approve", "auto"])
  test(`the owner's writing, with spaces at its line breaks and a quote, takes every fix (${edits})`, async ({
    page,
  }) => {
    // Typing it takes a while.
    test.slow();
    await fakeModel(page);
    await start(page, { edits });
    await typeOwnersText(page);
    await pageButton(page).click();
    if (edits === "approve") {
      await expect(item(page)).toContainText("5 suggestions");
      await item(page).getByRole("button", { name: "Accept all" }).click();
    }
    await expect(item(page)).toHaveText("5 edits made.Undo");
    await expect(editor(page)).toContainText("Is my boss toxic.");
    await expect(editor(page)).toContainText("from the CEO of");
    await expect(editor(page)).toContainText(
      "I did a small talk about my wife",
    );
    await expect(editor(page)).toContainText("job unrelated idea,");
    // The full stop goes right after the word, before the spaces of the
    // line break, which stay as they were.
    await page.getByRole("button", { name: "Edit Markdown source" }).click();
    await expect(page.locator(".cm-content")).toContainText("toxic.  ");
    await expect(page.locator(".cm-content")).not.toContainText("toxic .");
    await expect(page.locator(".cm-content")).toContainText("my wife ");
  });
