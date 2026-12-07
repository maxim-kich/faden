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
  ошибкка: "ошибка",
  карова: "корова",
  сабака: "собака",
  CEO: "the CEO",
  small: "a small",
  Idea: "idea",
  toxic: "toxic.",
  wief: "wife",
};

/** Formatting slips the model finds as they are written, and fixes. */
const FORMATTING: Record<string, string> = {
  "**watering plan*": "**watering plan**",
  "plan*s": "plans",
};

/** Slips of SLIPS the model calls grammar. */
const GRAMMAR = new Set(["CEO", "small"]);

type Model = {
  /** The text of each request's blocks, in order. */
  asked: string[][];
  /** Holds every answer until the returned function is called. */
  hold(): () => void;
  /** The next answers fail with this status and OpenRouter's message. */
  fail(status: number | null): void;
  /** Requests whose blocks match are never answered (null: none). */
  never(match: ((blocks: string[]) => boolean) | null): void;
  /** Lets the requests never answered go, once their page is gone. */
  abandon(): Promise<void>;
};

async function fakeModel(page: Page): Promise<Model> {
  const asked: string[][] = [];
  let gate: Promise<void> = Promise.resolve();
  let failing: number | null = null;
  let never: ((blocks: string[]) => boolean) | null = null;
  const unanswered: Route[] = [];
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
    // Left unanswered: the page's reload takes the request away.
    if (never?.(blocks)) return void unanswered.push(route);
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
    const edits = blocks.flatMap((text, i) => [
      // A formatting slip, for edits of Markdown syntax.
      ...(text.includes("bold me")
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
      // A tab for a space.
      ...(text.includes("as\tfine")
        ? [
            {
              block: i + 1,
              original: "as\tfine",
              replacement: "as fine",
              context: "as\tfine",
              kind: "punctuation",
              reason: "A space, not a tab.",
            },
          ]
        : []),
      // A non-breaking space for an ordinary one.
      ...(text.includes("so\u00a0fine")
        ? [
            {
              block: i + 1,
              original: "so\u00a0fine",
              replacement: "so fine",
              context: "so\u00a0fine",
              kind: "punctuation",
              reason: "Ordinary space.",
            },
          ]
        : []),
      // A change of spaces only.
      ...[/is {2,}fine/.exec(text)?.[0]]
        .filter((wrong) => wrong !== undefined)
        .map((wrong) => ({
          block: i + 1,
          original: wrong,
          replacement: "is fine",
          context: wrong,
          kind: "punctuation",
          reason: "Double space.",
        })),
      ...Object.entries(SLIPS)
        // Whole words, in any alphabet.
        .filter(([wrong]) =>
          new RegExp(`(?<!\\p{L})${wrong}(?!\\p{L})`, "u").test(text),
        )
        .map(([wrong, right]) => ({
          block: i + 1,
          original: wrong,
          replacement: right,
          context: wrong,
          ...(GRAMMAR.has(wrong)
            ? { kind: "grammar", reason: "Missing article." }
            : { kind: "spelling", reason: "Misspelled word." }),
        })),
      ...Object.entries(FORMATTING)
        .filter(
          ([wrong]) => text.includes(wrong) && !text.includes(`${wrong}*`),
        )
        .map(([wrong, right]) => ({
          block: i + 1,
          original: wrong,
          replacement: right,
          context: wrong,
          kind: "formatting",
          reason: "The bold isn’t closed.",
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
    never(match) {
      never = match;
    },
    async abandon() {
      for (const route of unanswered.splice(0))
        await route.abort().catch(() => {});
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

/** What is kept of proofreads on this device, as stored. */
const kept = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<any[]>((resolve, reject) => {
        const open = indexedDB.open("faden-proofreads");
        open.onupgradeneeded = () =>
          open.result.createObjectStore("proofreads");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("proofreads", "readonly");
          const all = tx.objectStore("proofreads").getAll();
          tx.oncomplete = () => {
            open.result.close();
            resolve(all.result);
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );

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
  await expect.poll(() => model.asked).toEqual([["I recieve teh letter."]]);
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

test("the whole page is proofread from the formatting bar; Approve shows the review, with Accept all and Reject all", async ({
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
  await expect(item(page)).toContainText("Suggestion 1 of 3");
  await expect
    .poll(() => model.asked)
    .toEqual([["I recieve teh letter.", "A wierd day."]]);
  // Waiting suggestions block a new proofread of the same text.
  await expect(pageButton(page)).toHaveAttribute("aria-disabled", "true");
  await item(page).getByRole("button", { name: "Reject all" }).click();
  await expect(item(page)).toContainText(
    "3 rejected. Your text wasn’t changed.",
  );
  await item(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(item(page)).toHaveCount(0);
  await expect(editor(page)).toHaveText("I recieve teh letter.A wierd day.");

  await pageButton(page).click();
  await item(page).getByRole("button", { name: "Accept all" }).click();
  await expect(item(page)).toContainText("3 accepted.");
  await expect(editor(page)).toHaveText("I receive the letter.A weird day.");
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor(page)).toHaveText("I recieve teh letter.A wierd day.");

  // A reload keeps the text, and the closing line, whose Undo is now
  // History.
  await page.keyboard.press("ControlOrMeta+y");
  await expect(editor(page)).toHaveText("I receive the letter.A weird day.");
  // Once that is saved.
  await expect
    .poll(async () =>
      (await savedWorkspace(page)).docs.map((d: any) => d.markdown),
    )
    .toContain("I receive the letter.\n\nA weird day.");
  await expect
    .poll(async () => (await kept(page)).map((r) => r.notice?.message))
    .toEqual(["3 accepted."]);
  await page.reload();
  await expect(editor(page)).toHaveText("I receive the letter.A weird day.");
  await expect(item(page)).toContainText("3 accepted.");
  await expect(item(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  await expect(item(page).getByRole("button", { name: "History" })).toHaveCount(
    1,
  );
  await item(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(item(page)).toHaveCount(0);
  await expect.poll(() => kept(page)).toEqual([]);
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
  await expect.poll(() => model.asked).toEqual([]);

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
  await expect.poll(() => model.asked).toEqual([["A wierd day."]]);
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

test("a file in another form changed while closed: the item points to History, with no Undo", async ({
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
  await expect(
    page.getByRole("img", { name: "AI proofread finished" }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "Letter", exact: true }).click();
  await expect(editor(page)).toContainText("I receive the letter.");
  await expect(item(page)).toContainText(
    "3 edits made while this file was closed. The text from before is in History.",
  );
  await expect(item(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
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

test("a paragraph that ends with a typed space takes its fixes, in Russian too", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page, { edits: "auto" });
  // A space before Enter stays in the editor, though the Markdown leaves
  // it out of what the paragraph reads.
  await editor(page).click();
  await page.keyboard.type("Я хочу приехать, тут ошибкка. ");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Второй абзац.");
  await pageButton(page).click();
  await expect(item(page)).toContainText("1 edit made.");
  await expect(editor(page)).toContainText("тут ошибка.");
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
  await expect.poll(() => model.asked).toEqual([["I recieve teh letter."]]);
  await expect(editor(page)).toHaveText("A wierd day.");
  await page.getByRole("button", { name: "Untitled", exact: true }).click();
  await expect(editor(page)).toHaveText("I receive the letter.");
});

/** A long Russian text as a web page or a word processor pastes it: every
 *  paragraph ends with a non-breaking space, and non-breaking spaces,
 *  «» and „“ quotes, dashes, ё, a soft hyphen, a line break, a tab, and
 *  characters the Markdown writer escapes are all through it. */
async function pasteRussian(page: Page) {
  const N = " ";
  const paras = [
    `В${N}этом письме есть ошибкка и${N}— как обычно —${N}длинное тире.`,
    `«Привет», — сказал он. „Здесь“ всё хорошо, ёлки-палки, а${N}сабака спит.`,
    `Первая строка, где ошибкка<br>вторая строка той же мысли.`,
    `Цена 5 * 3 = 15, а _подчёркнутое_ и #хэштег, [скобки] и &lt;угол&gt; &amp; карова.`,
    `1984. Год, когда карова ушла.`,
    `\tС табуляцией сабака лает, а при­ехать нельзя.`,
  ];
  // Each paragraph once, as in real writing: a copy number makes each its
  // own (the "1984." one keeps its number at the start).
  const html = Array.from({ length: 4 }, (_, n) =>
    paras
      .map(
        (p) =>
          `<p><span style="font-size:12pt">${p} Часть ${n + 1}.</span>&nbsp;</p>`,
      )
      .join(""),
  ).join("");
  await editor(page).click();
  // As the browser's paste hands it to the editor.
  await page.evaluate((html) => {
    const view = (document.querySelector(".tiptap") as any).editor.view;
    view.pasteHTML(html);
  }, html);
  await expect(editor(page)).toContainText("Год, когда карова ушла.");
}

for (const edits of ["approve", "auto"])
  test(`every ordinary fix in a long pasted Russian text is made in the visual editor (${edits})`, async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page, { edits });
    await pasteRussian(page);
    await pageButton(page).click();
    if (edits === "approve") {
      await expect(card(page)).toContainText("Suggestion 1 of 24");
      // Every one is drawn in the text, where Accept makes it.
      await expect(card(page)).not.toContainText("Not shown in the text");
      await expect(coming(page)).toHaveCount(24);
      await card(page).getByRole("button", { name: "Accept all" }).click();
      await expect(item(page)).toHaveText("24 accepted.Undo");
    } else await expect(item(page)).toHaveText("24 edits made.Undo");
    await expect(editor(page)).not.toContainText("ошибкка");
    await expect(editor(page)).not.toContainText("карова");
    await expect(editor(page)).not.toContainText("сабака");
    await expect(editor(page)).toContainText("1984. Год, когда корова ушла.");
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
      await expect(card(page)).toContainText("Suggestion 1 of 5");
      // Every one is drawn in the text, and none is said to be impossible.
      await expect(card(page)).not.toContainText("can’t be made");
      await expect(card(page)).not.toContainText("source view only");
      await expect(coming(page)).toHaveCount(5);
      await card(page).getByRole("button", { name: "Accept all" }).click();
      await expect(item(page)).toHaveText("5 accepted.Undo");
    } else await expect(item(page)).toHaveText("5 edits made.Undo");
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
// The review in Approve mode: the diff in the text, the popover at a
// suggestion and the card beside the text.
const card = (page: Page) => page.locator(".proofread-review");
const entry = (page: Page, text: string) =>
  card(page).locator("li", { hasText: text });
const going = (page: Page, text: string) =>
  page.locator(".proofread-del", { hasText: new RegExp(`^${text}$`) });
const coming = (page: Page) => page.locator(".proofread-ins");
const popover = (page: Page) =>
  page.getByRole("group", { name: "AI suggestion" });

/** The text as written, without the suggestions drawn in it. */
const written = (page: Page, root = ".tiptap") =>
  page.locator(root).evaluate((el) => {
    const copy = el.cloneNode(true) as Element;
    copy.querySelectorAll(".proofread-ins").forEach((n) => n.remove());
    return copy.textContent;
  });

const ORIGINAL = "I recieve teh letter.A wierd day.";

async function threeSlips(page: Page) {
  await editor(page).fill("I recieve teh letter.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("A wierd day.");
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 3");
}

/** The plain text that copying the selection gives away. The editor
 *  takes a new selection a moment after the keys: until then the copy is
 *  the browser's own, so it is asked again. */
async function copied(page: Page) {
  const copy = async () => {
    await page.evaluate(() => {
      const w = window as unknown as { taken?: string };
      w.taken = undefined;
      document.addEventListener(
        "copy",
        (event) => (w.taken = event.clipboardData!.getData("text/plain")),
        { once: true },
      );
    });
    await page.keyboard.press("ControlOrMeta+c");
    return page.evaluate(() => (window as unknown as { taken?: string }).taken);
  };
  let taken: string | undefined;
  await expect.poll(async () => (taken = await copy())).toBeTruthy();
  return taken;
}

test("Approve shows each suggestion as a diff in the text, which stays as written until accepted", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  for (const word of ["recieve", "teh", "wierd"])
    await expect(going(page, word)).toBeVisible();
  await expect(coming(page)).toHaveText(["receive", "the", "weird"]);
  expect(await written(page)).toBe(ORIGINAL);
  // A copy gives the text as written, not the suggestions.
  await editor(page).focus();
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(".tiptap p")!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  expect(await copied(page)).toBe("I recieve teh letter.");
  // So does the Markdown.
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  await expect(page.locator(".cm-content .proofread-del")).toHaveCount(3);
  expect(await written(page, ".cm-content")).toBe(ORIGINAL);
});

test("a suggestion is accepted or rejected at its place in the text or in the card; Undo brings the text back", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);

  await going(page, "teh").hover();
  await expect(popover(page)).toContainText("Spelling Misspelled word.");
  await popover(page).getByRole("button", { name: "Accept" }).click();
  expect(await written(page)).toBe("I recieve the letter.A wierd day.");
  await expect(card(page)).toContainText("Suggestion 1 of 2");
  await expect(popover(page)).toHaveCount(0);

  await going(page, "recieve").hover();
  await popover(page).getByRole("button", { name: "Reject" }).click();
  await expect(going(page, "recieve")).toHaveCount(0);
  await expect(card(page)).toContainText("Suggestion 1 of 1");
  expect(await written(page)).toBe("I recieve the letter.A wierd day.");

  // Undo takes the accepted edit back; the suggestion doesn't return.
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => written(page)).toBe(ORIGINAL);
  await expect(going(page, "teh")).toHaveCount(0);
  await expect(going(page, "wierd")).toHaveCount(1);

  await entry(page, "wierd").getByRole("button", { name: "Accept" }).click();
  await expect(editor(page)).toHaveText("I recieve teh letter.A weird day.");
  await expect(card(page)).toHaveCount(0);
  await expect(item(page)).toContainText("2 accepted, 1 rejected");
});

test("the card walks through the suggestions and points at them in the text, and the text at the card", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await expect(going(page, "recieve")).toHaveClass(/current/);
  await card(page).getByRole("button", { name: "Next suggestion" }).click();
  await expect(card(page)).toContainText("Suggestion 2 of 3");
  await expect(going(page, "teh")).toHaveClass(/current/);
  await expect(going(page, "recieve")).not.toHaveClass(/current/);
  await card(page).getByRole("button", { name: "Previous suggestion" }).click();
  await card(page).getByRole("button", { name: "Previous suggestion" }).click();
  await expect(card(page)).toContainText("Suggestion 3 of 3");
  await expect(going(page, "wierd")).toHaveClass(/current/);
  await expect(entry(page, "wierd")).toContainText(
    /Spelling\s*Misspelled word\./,
  );

  await entry(page, "teh").hover();
  await expect(going(page, "teh")).toHaveClass(/pointed/);
  await going(page, "recieve").hover();
  await expect(entry(page, "recieve")).toHaveClass(/marked/);
  await expect(going(page, "teh")).not.toHaveClass(/pointed/);
  await entry(page, "recieve").getByText("recieve").click();
  await expect(card(page)).toContainText("Suggestion 1 of 3");

  await card(page).getByRole("button", { name: "Accept all" }).click();
  await expect(item(page)).toContainText("3 accepted.");
  await expect(editor(page)).toHaveText("I receive the letter.A weird day.");
  await expect(coming(page)).toHaveCount(0);
});

test("typing into a suggestion's word removes it; typing elsewhere keeps every suggestion in place", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Fine.");
  await expect(card(page)).toContainText("Suggestion 1 of 3");
  await expect(coming(page)).toHaveText(["receive", "the", "weird"]);

  await page.keyboard.press("Home");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.type("x");
  await expect(card(page)).toContainText("Suggestion 1 of 2");
  await expect(going(page, "wierd")).toHaveCount(0);
  await expect(coming(page)).toHaveText(["receive", "the"]);
  await card(page).getByRole("button", { name: "Accept all" }).click();
  // Where in the word the caret lands differs a little between browsers.
  await expect(editor(page)).toHaveText(
    /^I receive the letter\.A w[a-z]*x[a-z]* day\. Fine\.$/,
  );
});

test("in the source view the review shows the same diff and card", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await editor(page).fill("I recieve teh letter.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("A wierd day.");
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  const source = page.locator(".cm-content");
  await expect(source).toBeVisible();
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 3");
  await expect(source.locator(".proofread-del")).toHaveCount(3);
  await expect(source.locator(".proofread-ins")).toHaveText([
    "receive",
    "the",
    "weird",
  ]);
  await entry(page, "teh").getByRole("button", { name: "Accept" }).click();
  await expect
    .poll(() => written(page, ".cm-content"))
    .toBe("I recieve the letter.A wierd day.");
  await going(page, "wierd").hover();
  await popover(page).getByRole("button", { name: "Reject" }).click();
  await expect(source.locator(".proofread-del")).toHaveCount(1);
  await page.getByRole("button", { name: "Visual editor" }).click();
  await expect(going(page, "recieve")).toBeVisible();
  await expect(card(page)).toContainText("Suggestion 1 of 1");
});

test("waiting suggestions stay with a file switched away from, marked in the file panel, and two reviews can show at once", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await editor(page).fill("I recieve teh letter.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("A wierd day.");
  await select(page, "I recieve teh letter.");
  await selectionButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 2");
  await select(page, "A wierd day.");
  await selectionButton(page).click();
  await expect(card(page)).toHaveCount(2);
  await expect(card(page).nth(1)).toContainText("Suggestion 1 of 1");

  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.getByRole("textbox", { name: "File name" }).fill("Second");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Second");
  await expect(card(page)).toHaveCount(0);
  await expect(coming(page)).toHaveCount(0);
  const mark = page.getByRole("img", { name: "AI proofread finished" });
  await expect(mark).toHaveCount(1);
  await page.getByRole("button", { name: "Untitled", exact: true }).click();
  await expect(card(page)).toHaveCount(2);
  await expect(coming(page)).toHaveText(["receive", "the", "weird"]);
  await expect(mark).toHaveCount(0);
});

test("the review works from the keyboard alone", async ({ page }) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  const focused = () =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return el?.getAttribute("aria-label") ?? el?.textContent ?? "";
    });

  // The caret in a suggestion opens its popover; Tab reaches its buttons.
  // The caret is put there through the editor: arrow keys around the
  // drawn suggestions move it differently in each browser.
  await page.evaluate(() => {
    const dom = document.querySelector(".tiptap") as HTMLElement & {
      editor: { commands: { focus(at: number): void } };
    };
    // Inside "recieve".
    dom.editor.commands.focus(5);
  });
  await expect(editor(page)).toBeFocused();
  await expect(popover(page)).toContainText("Spelling");
  await page.keyboard.press("Tab");
  expect(await focused()).toBe("Accept");
  await page.keyboard.press("Enter");
  await expect
    .poll(() => written(page))
    .toBe("I receive teh letter.A wierd day.");
  await expect(editor(page)).toBeFocused();

  // From the text to the card, and through it.
  await page.keyboard.press("ControlOrMeta+End");
  for (let i = 0; i < 8 && (await focused()) !== "Next suggestion"; i++)
    await page.keyboard.press("Tab");
  expect(await focused()).toBe("Next suggestion");
  await page.keyboard.press("Enter");
  await expect(card(page)).toContainText("Suggestion 2 of 2");
  await expect(going(page, "wierd")).toHaveClass(/current/);
  for (let i = 0; i < 8; i++) {
    const at = await page.evaluate(
      () => !!document.activeElement?.matches(".current [data-act='accept']"),
    );
    if (at) break;
    await page.keyboard.press("Tab");
  }
  await page.keyboard.press("Enter");
  await expect
    .poll(() => written(page))
    .toBe("I receive teh letter.A weird day.");
  // The focus stays in the card, on the next suggestion's Accept.
  await expect.poll(focused).toMatch(/^Accept: /);
  await page.keyboard.press("Tab");
  expect(await focused()).toMatch(/^Reject: /);
  await page.keyboard.press("Enter");
  await expect(card(page)).toHaveCount(0);
  await expect(item(page)).toContainText("2 accepted, 1 rejected");
});

test("a formatting suggestion is accepted in the visual editor", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await editor(page).fill("Please bold me now.");
  await pageButton(page).click();
  // The fix comes as two suggestions: "bold" → "**bold", "me" → "me**".
  await expect(card(page)).toContainText("Suggestion 1 of 2");
  await expect(card(page)).toContainText("Formatting");
  await expect(card(page)).not.toContainText("Can’t be made");
  await expect(coming(page)).toHaveCount(2);
  await card(page).getByRole("button", { name: "Accept all" }).click();
  await expect(editor(page).locator("strong")).toHaveText("bold me");
  await expect(editor(page)).toHaveText("Please bold me now.");
});

test("a formatting fix in a paragraph the editor reads differently is made in the source view", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await writeMarkdown(page, "Check the **watering plan* today.\n");
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 1");
  await expect(card(page)).toContainText("The bold isn’t closed.");
  // The editor shows the stray `*` as a character, so the fix can't be
  // confirmed there: it isn't drawn, and the card says where it can be made.
  await expect(card(page)).toContainText(
    "This one can’t be made in this view.",
  );
  await expect(coming(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  await card(page)
    .getByRole("button", { name: /^Accept:/ })
    .first()
    .click();
  await expect(page.locator(".cm-content")).toHaveText(
    "Check the **watering plan** today.",
  );
});

test("the diff and accepting work in a file written in its own Markdown style", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  const source = page.locator(".cm-content");
  await source.click();
  // As an imported file: `*` bullets, `_` for italic, a final line break.
  await page.keyboard.type("* I recieve _teh_ letter.");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Enter");
  await page.keyboard.type("A wierd day.");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Visual editor" }).click();
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 3");
  await expect(coming(page)).toHaveText(["receive", "the", "weird"]);
  await expect(going(page, "teh")).toBeVisible();
  await going(page, "teh").hover();
  await popover(page).getByRole("button", { name: "Accept" }).click();
  await expect(editor(page).locator("li em")).toHaveText("the");
  await expect(editor(page)).toHaveText("I recieve the letter.A wierd day.");
  // The first edit writes the file in the editor's own Markdown form, so
  // suggestions near what it rewrote no longer fit, and the card says so.
  await expect(item(page)).toContainText(
    "1 accepted. 2 suggestions went away because the text changed.",
  );
});

/** Writes `markdown` as the file's whole text, in the source view, and
 *  goes back to the visual editor. */
async function writeMarkdown(page: Page, markdown: string) {
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(markdown);
  await page.getByRole("button", { name: "Visual editor" }).click();
  await expect(editor(page)).toBeVisible();
}

test("Accept all after some decisions adds to the tally and says nothing went stale", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await entry(page, "teh").getByRole("button", { name: "Accept" }).click();
  await entry(page, "recieve").getByRole("button", { name: "Reject" }).click();
  await expect(card(page)).toContainText("Suggestion 1 of 1");
  await card(page).getByRole("button", { name: "Accept all" }).click();
  await expect(item(page)).toHaveText(/^2 accepted, 1 rejected\./);
  await expect(item(page)).not.toContainText("went away");
  await expect(editor(page)).toHaveText("I recieve the letter.A weird day.");
  // Undo takes back what Accept all made.
  await item(page).getByRole("button", { name: "Undo" }).click();
  await expect(editor(page)).toHaveText("I recieve the letter.A wierd day.");
});

test("a suggestion whose place the editor can't confirm is in the card only, never drawn elsewhere", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  // Two paragraphs side by side that the editor reads differently from the
  // Markdown: the suggestion's words are also in the other one.
  await writeMarkdown(
    page,
    "Intro.\n\nOur plan*s are set.\n\nThe *plans* for spring *start now.\n\nEnd.\n",
  );
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 1");
  await expect(card(page)).toContainText(
    "This one can’t be made in this view.",
  );
  await expect(page.locator(".proofread-del, .proofread-ins")).toHaveCount(0);
  await card(page)
    .getByRole("button", { name: /^Accept:/ })
    .first()
    .click();
  // Accept changes nothing here, and the other paragraph stays.
  await expect(card(page)).toContainText(
    "This edit can’t be made in the visual editor here",
  );
  await expect(editor(page).locator("p").nth(1)).toContainText(
    "Our plan*s are set.",
  );
  await expect(editor(page).locator("p").nth(2)).toContainText(
    "plans for spring",
  );
});

test("a double click on Reject decides only the suggestion it was drawn for", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await entry(page, "recieve")
    .getByRole("button", { name: "Reject" })
    .dblclick();
  await expect(card(page)).toContainText("Suggestion 1 of 2");
  await expect(entry(page, "teh")).toHaveCount(1);
  await expect(entry(page, "wierd")).toHaveCount(1);
});

test.describe("with comments", () => {
  test.use({ flags: "comments" });

  test("an Accept that can't be made in the visual editor leaves the suggestion waiting, for the source view", async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page);
    await editor(page).fill("Please bold me now. It is a good day.");
    // A formatting fix in a passage with a comment isn't made in the
    // visual editor, which would pull the comment out of the text.
    await select(page, "good day");
    await page.keyboard.press("ControlOrMeta+Alt+KeyM");
    const field = page.getByRole("textbox", { name: "Comment", exact: true });
    await field.fill("Nice.");
    await field.press("ControlOrMeta+Enter");
    await expect(field).toHaveCount(0);
    await pageButton(page).click();
    // The fix comes as two suggestions: "bold" → "**bold", "me" → "me**".
    await expect(card(page)).toContainText("Suggestion 1 of 2");
    await card(page)
      .getByRole("button", { name: /^Accept:/ })
      .first()
      .click();
    await expect(card(page)).toContainText(
      "This edit can’t be made in the visual editor here",
    );
    await expect(card(page)).toContainText("Suggestion 1 of 2");
    await page.getByRole("button", { name: "Edit Markdown source" }).click();
    await card(page).getByRole("button", { name: "Accept all" }).click();
    await expect(page.locator(".cm-content")).toContainText("**bold me**");
    await expect(item(page)).toContainText("2 accepted.");
  });

  test("a fix Accept can't make in the visual editor isn't drawn as one it can, and says so", async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page);
    await editor(page).fill("I saw teh letter.");
    // A comment over part of the word: its marks differ inside the word.
    await select(page, "eh");
    await page.keyboard.press("ControlOrMeta+Alt+KeyM");
    const field = page.getByRole("textbox", { name: "Comment", exact: true });
    await field.fill("Hm.");
    await field.press("ControlOrMeta+Enter");
    await expect(field).toHaveCount(0);
    await pageButton(page).click();
    await expect(card(page)).toContainText("Suggestion 1 of 1");
    await expect(card(page)).toContainText(
      "This one can’t be made in this view.",
    );
    await expect(page.locator(".tiptap .proofread-del")).toHaveCount(0);
  });

  test("when nothing can be placed here, Accept all says so and changes nothing", async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page);
    await editor(page).fill("Please bold me now. It is a good day.");
    await select(page, "good day");
    await page.keyboard.press("ControlOrMeta+Alt+KeyM");
    const field = page.getByRole("textbox", { name: "Comment", exact: true });
    await field.fill("Nice.");
    await field.press("ControlOrMeta+Enter");
    await expect(field).toHaveCount(0);
    await pageButton(page).click();
    await expect(card(page)).toContainText("Suggestion 1 of 2");
    await expect(card(page)).toContainText(
      "None of these can be made in this view.",
    );
    const acceptAll = card(page).getByRole("button", { name: "Accept all" });
    await expect(acceptAll).toHaveAttribute("aria-disabled", "true");
    // Pressed anyway (from the keyboard): nothing happens.
    await acceptAll.focus();
    await page.keyboard.press("Enter");
    await expect(card(page)).toContainText("Suggestion 1 of 2");
    await expect(editor(page)).toHaveText(
      "Please bold me now. It is a good day.",
    );
  });
});

test("Escape closes the popover until the caret leaves the suggestion", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  // The caret is put in place through the editor: arrow keys around the
  // drawn suggestions move it differently in each browser.
  const caretAt = (pos: number) =>
    page.evaluate((pos) => {
      const dom = document.querySelector(".tiptap") as HTMLElement & {
        editor: { commands: { focus(at: number): void } };
      };
      dom.editor.commands.focus(pos);
    }, pos);
  // "recieve" is at 3–10 in the editor.
  await caretAt(5);
  await expect(popover(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popover(page)).toHaveCount(0);
  await caretAt(7);
  await expect(editor(page)).toBeFocused();
  await expect(popover(page)).toHaveCount(0);
  // Away and back: it opens again.
  await caretAt(20);
  await caretAt(5);
  await expect(popover(page)).toBeVisible();
  // From the popover too.
  const accept = popover(page).getByRole("button", { name: "Accept" });
  for (
    let i = 0;
    i < 4 && !(await accept.evaluate((b) => b === document.activeElement));
    i++
  )
    await page.keyboard.press("Tab");
  await expect(accept).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(popover(page)).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
});

test("when the last suggestion goes because the text changed, the tally still closes the review", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await entry(page, "teh").getByRole("button", { name: "Accept" }).click();
  await entry(page, "recieve").getByRole("button", { name: "Reject" }).click();
  await expect(card(page)).toContainText("Suggestion 1 of 1");
  await editor(page).focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Home");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.type("x");
  await expect(card(page)).toHaveCount(0);
  await expect(item(page)).toContainText(
    "1 accepted, 1 rejected. 1 suggestion went away because the text changed.",
  );
});

test("on a phone the review card stays above the formatting bar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await fakeModel(page);
  await start(page);
  const filler = Array.from(
    { length: 12 },
    (_, i) => `Paragraph ${i + 1} is here to fill the page with text.`,
  ).join("\n\n");
  await writeMarkdown(page, `I recieve teh letter.\n\n${filler}\n`);
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 2");
  const bar = await page.locator(".formatbar").boundingBox();
  await expect
    .poll(async () => {
      const box = await card(page).boundingBox();
      return box!.y + box!.height;
    })
    .toBeLessThanOrEqual(bar!.y);
});

test("when the source view's diff can't be loaded, the card says so, and it is tried again", async ({
  page,
}) => {
  await fakeModel(page);
  const blocked = /proofreadSourceMarks/;
  const block = (route: Route) => route.abort("internetdisconnected");
  await page.route(blocked, block);
  await start(page);
  await editor(page).fill("I recieve teh letter.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("A wierd day.");
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  await pageButton(page).click();
  await expect(card(page)).toContainText(
    "The suggestions can’t be shown in the text here.",
  );
  await page.unroute(blocked, block);
  await entry(page, "recieve").getByRole("button", { name: "Reject" }).click();
  await expect(page.locator(".cm-content .proofread-del")).toHaveCount(2);
  await expect(card(page)).not.toContainText("can’t be shown");
});

test("in paragraphs that start or end with a space, the review lines up with the text in both views", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  // A space before Enter, and one at the start of the next paragraph, stay
  // in the editor, though what the Markdown reads leaves them out.
  await editor(page).click();
  await page.keyboard.type("I recieve teh letter. ");
  await page.keyboard.press("Enter");
  await page.keyboard.type(" A wierd day.");
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 3");
  await expect(card(page)).not.toContainText("Not shown in the text");
  for (const word of ["recieve", "teh", "wierd"])
    await expect(going(page, word)).toBeVisible();
  await expect(coming(page)).toHaveText(["receive", "the", "weird"]);

  await going(page, "teh").hover();
  await popover(page).getByRole("button", { name: "Accept" }).click();
  await expect.poll(() => written(page)).toContain("I recieve the letter.");
  await going(page, "recieve").hover();
  await popover(page).getByRole("button", { name: "Reject" }).click();
  await expect(card(page)).toContainText("Suggestion 1 of 1");
  await expect(going(page, "wierd")).toBeVisible();

  // The source view draws the last one at the same words.
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  const source = page.locator(".cm-content");
  await expect(source.locator(".proofread-del")).toHaveText(["wierd"]);
  await expect(source.locator(".proofread-ins")).toHaveText(["weird"]);
  await card(page).getByRole("button", { name: "Accept all" }).click();
  await expect(item(page)).toContainText("2 accepted, 1 rejected.");
  await expect(source).toContainText("A weird day.");
  await expect(source).toContainText("I recieve the letter.");
});

test("with many suggestions the list scrolls on its own, points at the text both ways and stays in step", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  const lines = Array.from(
    { length: 25 },
    (_, i) => `Line ${i + 1} has teh slip.`,
  ).join("\n\n");
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(`${lines}\n`);
  await page.getByRole("button", { name: "Visual editor" }).click();
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 25");
  // Every one is drawn in the text at once.
  await expect(coming(page)).toHaveCount(25);
  const items = card(page).locator("li");
  await expect(items).toHaveCount(25);
  // The list scrolls inside the card, which fits on the screen.
  const list = card(page).locator(".proofread-review-list");
  expect(
    await list.evaluate((ul) => ul.scrollHeight > ul.clientHeight + 20),
  ).toBe(true);
  const box = await card(page).boundingBox();
  expect(box!.height).toBeLessThan(page.viewportSize()!.height);
  // Accept all and Reject all are at the top.
  await expect(
    card(page).getByRole("button", { name: "Accept all" }),
  ).toBeInViewport();

  const markOf = async (n: number) => {
    const id = await items.nth(n).getAttribute("data-id");
    return page.locator(`.tiptap .proofread-del[data-suggestion="${id}"]`);
  };
  // Hovering an item highlights its suggestion in the text.
  // The pointer itself, onto the item as it is on the screen.
  const pointAt = async (target: ReturnType<typeof items.nth>) => {
    const b = (await target.boundingBox())!;
    await page.mouse.move(b.x + b.width / 3, b.y + b.height / 2);
  };
  await pointAt(items.nth(3));
  await expect(await markOf(3)).toHaveClass(/pointed/);
  // Clicking an item goes to it in the text and makes it current.
  await items.nth(19).locator(".proofread-review-change").click();
  await expect(card(page)).toContainText("Suggestion 20 of 25");
  const twentieth = await markOf(19);
  await expect(twentieth).toHaveClass(/current/);
  await expect(twentieth).toBeInViewport();
  // The other way: the next one is current in the list, scrolled to.
  await card(page).getByRole("button", { name: "Next suggestion" }).click();
  await expect(items.nth(20)).toHaveClass(/current/);
  await expect(items.nth(20)).toBeInViewport();
  // Pointing at one in the text marks its item.
  await (await markOf(20)).hover();
  await expect(items.nth(20)).toHaveClass(/marked/);

  // Decisions keep the list and the text in step.
  await items.nth(20).getByRole("button", { name: "Accept" }).click();
  await items.nth(0).getByRole("button", { name: "Reject" }).click();
  await expect(card(page)).toContainText("of 23");
  await expect(items).toHaveCount(23);
  await expect(coming(page)).toHaveCount(23);
  await expect(editor(page)).toContainText("Line 21 has the slip.");
});

test("a change of spaces only shows a sign for each space, in the card and in the text of both views", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await writeMarkdown(page, "All is  fine here.\n");
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 1");
  const only = card(page).locator("li").first();
  await expect(only.locator("del")).toHaveText("is··");
  await expect(only.locator("ins")).toHaveText("is·");
  await expect(only).toContainText("Only spaces change. Double space.");
  // In the text, only the space that goes is marked, with dots, not struck.
  const gone = page.locator(".tiptap .proofread-del.space");
  await expect(gone).toHaveCount(1);
  await expect(page.locator(".tiptap .proofread-ins")).toHaveCount(0);
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  await expect(page.locator(".cm-content .proofread-del.space")).toHaveText(
    " ",
  );
  await card(page)
    .getByRole("button", { name: /^Accept:/ })
    .first()
    .click();
  await expect(page.locator(".cm-content")).toHaveText("All is fine here.");
});

test("in the source view, pointing at an item highlights it in the text and clicking it goes there", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  const lines = Array.from(
    { length: 30 },
    (_, i) => `Line ${i + 1} has teh slip.`,
  ).join("\n\n");
  await writeMarkdown(page, `${lines}\n`);
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+Home");
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 30");
  const items = card(page).locator("li");
  const markOf = async (n: number) => {
    const id = await items.nth(n).getAttribute("data-id");
    return page.locator(`.cm-content .proofread-del[data-suggestion="${id}"]`);
  };
  const b = (await items.nth(2).boundingBox())!;
  await page.mouse.move(b.x + b.width / 3, b.y + b.height / 2);
  await expect(await markOf(2)).toHaveClass(/pointed/);
  await items.nth(27).locator(".proofread-review-change").click();
  await expect(card(page)).toContainText("Suggestion 28 of 30");
  const far = await markOf(27);
  await expect(far).toBeInViewport();
  await expect(far).toHaveClass(/current/);
});

test("clicking a suggestion that isn't drawn in the text goes to its paragraph", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  const filler = Array.from(
    { length: 30 },
    (_, i) => `Filler line ${i + 1}.`,
  ).join("\n\n");
  await writeMarkdown(page, `${filler}\n\nOur plan*s are set.\n`);
  await editor(page).focus();
  await page.keyboard.press("ControlOrMeta+Home");
  await pageButton(page).click();
  await expect(card(page)).toContainText(
    "This one can’t be made in this view.",
  );
  const paragraph = editor(page).locator("p", { hasText: "are set." });
  await expect(paragraph).not.toBeInViewport();
  await card(page).locator(".proofread-review-change").first().click();
  await expect(paragraph).toBeInViewport();
  await expect(paragraph).toHaveClass(/proofread-flash/);
});

test("in pasted text the review draws what Accept makes: hover, click and accept work there", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 700 });
  await fakeModel(page);
  await start(page);
  await pasteRussian(page);
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 24");
  await expect(card(page)).not.toContainText("Not shown in the text");
  await expect(coming(page)).toHaveCount(24);
  const items = card(page).locator("li");
  // The last «1984. Год…» paragraph's slip: far down the page.
  const last = items.filter({ hasText: "карова" }).last();
  const id = await last.getAttribute("data-id");
  const mark = page.locator(`.tiptap .proofread-del[data-suggestion="${id}"]`);
  await expect(mark).toHaveText("карова");
  await last.scrollIntoViewIfNeeded();
  const b = (await last.boundingBox())!;
  await page.mouse.move(b.x + b.width / 3, b.y + b.height / 2);
  await expect(mark).toHaveClass(/pointed/);
  await last.locator(".proofread-review-change").click();
  await expect(mark).toBeInViewport();
  await expect(mark).toHaveClass(/current/);
  await last.getByRole("button", { name: "Accept" }).click();
  await expect(card(page)).toContainText("of 23");
  await expect(editor(page)).toContainText("1984. Год, когда корова ушла.");
  // Only that one: the other copies are as written.
  expect(
    ((await written(page)) ?? "").split("1984. Год, когда карова ушла.").length,
  ).toBe(4);
});

test("each kind of space has its own sign in the card, and each space that goes its own dot in the text", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await writeMarkdown(
    page,
    "All is   fine here.\n\nIt is so\u00a0fine.\n\nJust as\tfine.\n",
  );
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 3");
  const items = card(page).locator("li");
  await expect(items.nth(0).locator("del")).toHaveText("is···");
  await expect(items.nth(0).locator("ins")).toHaveText("is·");
  await expect(items.nth(1).locator("del")).toHaveText("so°");
  await expect(items.nth(1).locator("ins")).toHaveText("so·");
  await expect(items.nth(2).locator("del")).toHaveText("as⇥");
  await expect(items.nth(2).locator("ins")).toHaveText("as·");
  // In words for a screen reader, and in the buttons' names.
  await expect(items.nth(0).locator(".sr-only")).toHaveText(
    "two spaces to nothing",
  );
  await expect(
    items.nth(1).getByRole("button", {
      name: "Accept: one non-breaking space to one space",
    }),
  ).toHaveCount(1);
  await expect(
    items.nth(2).getByRole("button", { name: "Reject: one tab to one space" }),
  ).toHaveCount(1);
  // Two spaces go: two dots.
  const id = await items.nth(0).getAttribute("data-id");
  await expect(
    page.locator(`.tiptap .proofread-del.space[data-suggestion="${id}"]`),
  ).toHaveCount(2);
});

test("going up a long list keeps the current item in view, also when pointing at the text", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  const lines = Array.from(
    { length: 25 },
    (_, i) => `Line ${i + 1} has teh slip.`,
  ).join("\n\n");
  await writeMarkdown(page, `${lines}\n`);
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 25");
  const list = card(page).locator(".proofread-review-list");
  const inList = () =>
    list.evaluate((ul) => {
      const li = ul.querySelector<HTMLElement>("li.current")!;
      const a = ul.getBoundingClientRect();
      const b = li.getBoundingClientRect();
      return b.top >= a.top - 1 && b.bottom <= a.bottom + 1;
    });
  const next = card(page).getByRole("button", { name: "Next suggestion" });
  const previous = card(page).getByRole("button", {
    name: "Previous suggestion",
  });
  // Straight to the 15th, then up one at a time.
  await card(page)
    .locator("li")
    .nth(14)
    .locator(".proofread-review-change")
    .click();
  await expect(card(page)).toContainText("Suggestion 15 of 25");
  await expect.poll(inList).toBe(true);
  for (let i = 15; i > 5; i--) {
    await previous.click();
    await expect(card(page)).toContainText(`Suggestion ${i - 1} of 25`);
    await expect.poll(inList).toBe(true);
  }
  // Pointing at an earlier one in the text brings its item into view.
  const items = card(page).locator("li");
  await items.nth(22).locator(".proofread-review-change").click();
  await expect(card(page)).toContainText("Suggestion 23 of 25");
  const id = await items.nth(1).getAttribute("data-id");
  await page.locator(`.tiptap .proofread-del[data-suggestion="${id}"]`).hover();
  await expect(items.nth(1)).toHaveClass(/marked/);
  await expect
    .poll(() =>
      list.evaluate((ul) => {
        const li = ul.querySelector<HTMLElement>("li.marked")!;
        const a = ul.getBoundingClientRect();
        const b = li.getBoundingClientRect();
        return b.top >= a.top - 1 && b.bottom <= a.bottom + 1;
      }),
    )
    .toBe(true);
});

test("in a document that doesn't line up, a suggestion in a repeated paragraph is said to be impossible here, and Accept all says what it left out", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  // A stray `*` that the editor shows as a character: the document no
  // longer lines up, and the two paragraphs below read the same.
  await writeMarkdown(
    page,
    "Our plan*s are set.\n\nThe teh day.\n\nThe teh day.\n",
  );
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 3");
  const items = card(page).locator("li");
  // Said once, above the list; each item has only a quiet mark.
  await expect(card(page)).toContainText(
    "None of these can be made in this view.",
  );
  await expect(
    card(page).getByRole("button", { name: "Open in Markdown source" }),
  ).toHaveClass(/primary/);
  await expect(
    card(page).getByRole("button", { name: "Accept all" }),
  ).not.toHaveClass(/primary/);
  // The two repeated paragraphs: not drawn.
  for (const n of [1, 2]) {
    await expect(items.nth(n)).toContainText("teh");
    await expect(items.nth(n)).toContainText("source view only");
    const id = await items.nth(n).getAttribute("data-id");
    await expect(page.locator(`.tiptap [data-suggestion="${id}"]`)).toHaveCount(
      0,
    );
  }
  // Accept all would change nothing here and drop them all: it says so
  // and does nothing; Reject all still works.
  const acceptAll = card(page).getByRole("button", { name: "Accept all" });
  await expect(acceptAll).toHaveAttribute("aria-disabled", "true");
  await expect(acceptAll).toHaveAttribute(
    "title",
    "Nothing here can be made in this view. Open the Markdown source to accept them there.",
  );
  await card(page).getByRole("button", { name: "Reject all" }).click();
  await expect(item(page)).toContainText(
    "3 rejected. Your text wasn’t changed.",
  );
  await expect(written(page)).resolves.toContain("The teh day.The teh day.");
});

test("one suggestion among many that can't be made here has a short line of its own", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await writeMarkdown(
    page,
    "Our plan*s are set.\n\nThe teh day.\n\nA wierd day.\n",
  );
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 3");
  await expect(card(page)).not.toContainText("can’t be made in this view");
  const items = card(page).locator("li");
  await expect(items.nth(0)).toContainText(
    "Can’t be made here; accept it in the source view.",
  );
  await expect(items.nth(1)).not.toContainText("Can’t be made");
  await expect(coming(page)).toHaveCount(2);
  await expect(
    card(page).getByRole("button", { name: "Accept all" }),
  ).toHaveClass(/primary/);
});

test("when several can't be made here, it is said once, and the source view opens with the review", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await writeMarkdown(
    page,
    "Our plan*s are set.\n\nThe teh day.\n\nThe teh day.\n\nA wierd day.\n",
  );
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 4");
  await expect(card(page)).toContainText("3 of 4 can’t be made in this view.");
  const items = card(page).locator("li");
  for (const n of [0, 1, 2])
    await expect(items.nth(n)).toContainText("source view only");
  await expect(items.nth(3)).not.toContainText("source view only");
  // No long line under each.
  await expect(card(page)).not.toContainText("accept it in the source view");
  await expect(
    card(page).getByRole("button", { name: "Accept all" }),
  ).toHaveClass(/primary/);

  await card(page)
    .getByRole("button", { name: "Open in Markdown source" })
    .click();
  const source = page.locator(".cm-content");
  await expect(source).toBeVisible();
  // The review is there, with its marks, and every one can be made.
  await expect(card(page)).toContainText("Suggestion 1 of 4");
  await expect(card(page)).not.toContainText("source view only");
  await expect(source.locator(".proofread-ins")).toHaveText([
    "plans",
    "the",
    "the",
    "weird",
  ]);
  await items
    .nth(1)
    .getByRole("button", { name: /^Accept:/ })
    .click();
  await expect(source).toContainText("The the day.");
  await expect(card(page)).toContainText("of 3");
});

test("in the owner's writing, hover and click work on a line in the middle of a paragraph", async ({
  page,
}) => {
  test.slow();
  await fakeModel(page);
  await start(page);
  await typeOwnersText(page);
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 5");
  // "Idea" is on the middle line of a paragraph of three lines.
  const items = card(page).locator("li");
  const middle = items.filter({ hasText: "Idea" });
  const id = await middle.getAttribute("data-id");
  const mark = page.locator(`.tiptap .proofread-del[data-suggestion="${id}"]`);
  await expect(mark).toHaveText("Idea");
  const b = (await middle.boundingBox())!;
  await page.mouse.move(b.x + b.width / 3, b.y + b.height / 2);
  await expect(mark).toHaveClass(/pointed/);
  await middle.locator(".proofread-review-change").click();
  await expect(mark).toHaveClass(/current/);
  await expect(mark).toBeInViewport();
  await mark.hover();
  await popover(page).getByRole("button", { name: "Accept" }).click();
  await expect(editor(page)).toContainText("job unrelated idea,");
  await expect(card(page)).toContainText("of 4");
});

test("Accept all with some that can't be made here makes the others and counts the rest", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await writeMarkdown(
    page,
    "Our plan*s are set.\n\nThe teh day.\n\nA wierd day.\n",
  );
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 3");
  await card(page).getByRole("button", { name: "Accept all" }).click();
  await expect(item(page)).toContainText(
    "2 accepted. 1 suggestion couldn’t be placed exactly in your text, so it wasn’t made.",
  );
  await expect(editor(page)).toContainText("Our plan*s are set.");
  await expect(editor(page)).toContainText("The the day.");
  await expect(editor(page)).toContainText("A weird day.");
});

test("the note about what can't be made follows the text as the writer edits", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  // A stray `*` in a paragraph with no suggestion keeps the document from
  // lining up, so the two repeated paragraphs can't take their fixes.
  await writeMarkdown(
    page,
    "Take 5*3 here.\n\nA quiet paragraph with nothing to fix in it, only words and more words.\n\nThe teh day.\n\nThe teh day.\n",
  );
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 2");
  await expect(card(page)).toContainText(
    "None of these can be made in this view.",
  );
  // Each says so to a screen reader, on the item and on its Accept.
  const first = card(page).locator("li").first();
  await expect(first.locator(".sr-only").last()).toHaveText(
    ": Can’t be made in the visual editor here. Accept it in the Markdown source view.",
  );
  await expect(
    first.getByRole("button", { name: /\(can’t be made in this view\)$/ }),
  ).toHaveCount(1);
  // The writer takes the `*` out: the document lines up again.
  await select(page, "*");
  await page.keyboard.press("Backspace");
  await expect(card(page)).not.toContainText("can’t be made");
  await expect(coming(page)).toHaveCount(2);
  await expect(
    card(page).getByRole("button", { name: "Accept all" }),
  ).not.toHaveAttribute("aria-disabled");
});

test("at a line's end, a fix is drawn over its own word, not the spaces of the break, and makes exactly that change", async ({
  page,
}) => {
  test.slow();
  await fakeModel(page);
  await start(page);
  // "toxic" and "wief" end their lines, with spaces before the break.
  await typeOwnersText(page);
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 5");
  const items = card(page).locator("li");
  // A grammar slip is labelled so.
  await expect(items.filter({ hasText: "CEO" })).toContainText("Grammar");
  for (const [wrong, right] of [
    ["toxic", "toxic."],
    ["wief", "wife"],
  ]) {
    const mark = going(page, wrong);
    await expect(mark).toHaveText(wrong);
    const id = await mark.getAttribute("data-suggestion");
    await expect(
      page.locator(`.tiptap .proofread-ins[data-suggestion="${id}"]`),
    ).toHaveText(right);
  }
  // Pointing and clicking.
  const wief = items.filter({ hasText: "wief" });
  const b = (await wief.boundingBox())!;
  await page.mouse.move(b.x + b.width / 3, b.y + b.height / 2);
  await expect(going(page, "wief")).toHaveClass(/pointed/);
  await wief.locator(".proofread-review-change").click();
  await expect(going(page, "wief")).toHaveClass(/current/);
  // Accept one from the text, one from the card.
  await going(page, "toxic").hover();
  await popover(page).getByRole("button", { name: "Accept" }).click();
  await wief.getByRole("button", { name: /^Accept:/ }).click();
  await expect(card(page)).toContainText("of 3");
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  const source = page.locator(".cm-content");
  await expect(source).toContainText("Is my boss toxic.  ");
  await expect(source).not.toContainText("toxic .");
  await expect(source).toContainText("talk about my wife");
  await expect(source).not.toContainText("wife .");
});

// Kept across a reload: waiting suggestions, a proofread midway, and the
// closing items, each checked against the text as it is after the reload.

/** The text of the open file, once it is saved. */
async function saved(page: Page, markdown: string) {
  await expect
    .poll(async () =>
      (await savedWorkspace(page))?.docs.map((d: any) => d.markdown),
    )
    .toContain(markdown);
}

test("waiting suggestions come back after a reload, in both views, and Accept all and the tally work as before", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await entry(page, "recieve").getByRole("button", { name: "Reject" }).click();
  await expect(card(page)).toContainText("Suggestion 1 of 2");
  await saved(page, "I recieve teh letter.\n\nA wierd day.");
  await expect
    .poll(async () => (await kept(page)).map((r) => r.suggestions?.length))
    .toEqual([2]);
  // The key is never kept with them.
  expect(JSON.stringify(await kept(page))).not.toContain(KEY);

  await page.reload();
  await expect(card(page)).toContainText("Suggestion 1 of 2");
  await expect(going(page, "teh")).toBeVisible();
  await expect(going(page, "wierd")).toBeVisible();
  await expect(going(page, "recieve")).toHaveCount(0);
  expect(await written(page)).toBe(ORIGINAL);

  await page.reload();
  await page.getByRole("button", { name: "Edit Markdown source" }).click();
  const source = page.locator(".cm-content");
  await expect(source.locator(".proofread-del")).toHaveCount(2);
  await expect(card(page)).toContainText("Suggestion 1 of 2");
  await card(page).getByRole("button", { name: "Accept all" }).click();
  await expect
    .poll(() => written(page, ".cm-content"))
    .toBe("I recieve the letter.A weird day.");
  // The tally counts what was decided before the reloads too.
  await expect(item(page)).toContainText("2 accepted, 1 rejected.");
  await saved(page, "I recieve the letter.\n\nA weird day.");
  await expect
    .poll(async () => (await kept(page)).map((r) => r.notice?.message))
    .toEqual(["2 accepted, 1 rejected."]);

  // Its closing line comes back too, with History in place of Undo.
  await page.reload();
  await expect(item(page)).toContainText("2 accepted, 1 rejected.");
  await expect(item(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  await item(page).getByRole("button", { name: "History" }).click();
  await expect(page.locator("#history-panel-title")).toBeVisible();
});

test("after Auto made its edits, the item comes back after a reload and points to History", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  await pageButton(page).click();
  await expect(item(page)).toContainText("2 edits made");
  await expect(item(page).getByRole("button", { name: "Undo" })).toHaveCount(1);
  await saved(page, "I receive the letter.");
  await expect
    .poll(async () => (await kept(page)).map((r) => r.kind))
    .toEqual(["notice"]);
  await page.reload();
  await expect(editor(page)).toHaveText("I receive the letter.");
  await expect(item(page)).toHaveText(
    "2 edits made. The text from before is in History.History",
  );
  await expect(item(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
});

/** Three paragraphs long enough to be sent in a request each. */
const LONG = ["Alpha", "Beta", "Gamma"].map(
  (name) => `${name} has teh slip. ${"Words to read on. ".repeat(220)}End.`,
);

test("a proofread reloaded midway asks only the parts not yet answered, shows its progress, and finishes", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page);
  await editor(page).focus();
  for (const [i, paragraph] of LONG.entries()) {
    if (i) await page.keyboard.press("Enter");
    await page.keyboard.insertText(paragraph);
  }
  await saved(page, LONG.join("\n\n"));
  // Alpha is answered; Beta and Gamma are still out when the page goes.
  model.never((blocks) => !blocks[0].startsWith("Alpha"));
  await pageButton(page).click();
  await expect(item(page)).toHaveText(
    "AI proofread in progress (1 of 3 parts)",
  );
  expect(model.asked.length).toBe(3);
  await expect
    .poll(async () => (await kept(page)).map((r) => [r.kind, r.done]))
    .toEqual([["running", [0]]]);

  model.never(null);
  const release = model.hold();
  await page.reload();
  // Going on, as before the reload: the item, the line, the shade and the
  // file panel's icon.
  await expect(item(page)).toHaveText(
    "AI proofread in progress (1 of 3 parts)",
  );
  await expect(page.locator(".proofread-line.running")).toHaveCount(1);
  await expect(page.locator(".proofread-overlay")).toHaveCount(1);
  await expect(
    page.getByRole("img", { name: "AI proofread in progress" }),
  ).toHaveCount(1);
  await expect.poll(() => model.asked.length).toBe(5);
  // Only the two parts not answered, once each.
  expect(model.asked.slice(3).map((blocks) => blocks[0].slice(0, 5))).toEqual([
    "Beta ",
    "Gamma",
  ]);
  release();
  await expect(card(page)).toContainText("Suggestion 1 of 3");
  expect(model.asked.length).toBe(5);
  await expect(going(page, "teh")).toHaveCount(3);
});

test("text changed in another tab while suggestions waited: only the suggestions whose words changed go", async ({
  page,
  context,
}) => {
  const model = await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await saved(page, "I recieve teh letter.\n\nA wierd day.");
  await expect
    .poll(async () => (await kept(page)).map((r) => r.suggestions?.length))
    .toEqual([3]);

  // Another tab: this tab's proofreads are its own, so the other shows
  // none of them, starts none of them again, and sends nothing.
  const other = await context.newPage();
  const otherModel = await fakeModel(other);
  await other.goto("/");
  await expect(editor(other)).toHaveText(ORIGINAL);
  await expect(item(other)).toHaveCount(0);
  await expect(other.locator(".proofread-del")).toHaveCount(0);
  // There the writer fixes "wierd" by hand.
  await editor(other).focus();
  await other.keyboard.press("ControlOrMeta+End");
  await other.keyboard.press("Home");
  for (let i = 0; i < 3; i++) await other.keyboard.press("ArrowRight");
  await other.keyboard.press("Shift+ArrowRight");
  await other.keyboard.press("Shift+ArrowRight");
  await other.keyboard.type("ei");
  await saved(other, "I recieve teh letter.\n\nA weird day.");
  expect(otherModel.asked).toEqual([]);
  await other.close();

  await page.reload();
  await expect(editor(page)).toContainText("A weird day.");
  await expect(card(page)).toContainText("Suggestion 1 of 2");
  await expect(going(page, "recieve")).toBeVisible();
  await expect(going(page, "teh")).toBeVisible();
  await expect(going(page, "wierd")).toHaveCount(0);
  await card(page).getByRole("button", { name: "Reject all" }).click();
  await expect(item(page)).toContainText(
    "2 rejected. 1 suggestion went away because the text changed.",
  );
  expect(model.asked.length).toBe(1);
});

test("two tabs: a proofread running in one never runs in the other, which takes it up once the first is gone", async ({
  page,
  context,
}) => {
  const model = await fakeModel(page);
  await start(page);
  await editor(page).fill("I recieve teh letter.");
  await saved(page, "I recieve teh letter.");
  model.never(() => true);
  await pageButton(page).click();
  await expect(item(page)).toHaveText("AI proofread in progress");
  await expect.poll(async () => (await kept(page)).length).toBe(1);

  const other = await context.newPage();
  const otherModel = await fakeModel(other);
  // What the other tab is told when it asks to hold a kept proofread.
  await other.addInitScript(() => {
    const w = window as unknown as { holds: string[] };
    w.holds = [];
    const request = LockManager.prototype.request as any;
    LockManager.prototype.request = function (
      this: LockManager,
      ...args: any[]
    ) {
      const [name, options, callback] = args;
      if (typeof callback !== "function" || !options?.ifAvailable)
        return request.apply(this, args);
      return request.call(this, name, options, (lock: Lock | null) => {
        w.holds.push(lock ? "held" : "taken");
        return callback(lock);
      });
    } as any;
  });
  await other.goto("/");
  await expect(editor(other)).toHaveText("I recieve teh letter.");
  // It asked, and was told another tab has it.
  await expect
    .poll(() =>
      other.evaluate(() => (window as unknown as { holds: string[] }).holds),
    )
    .toEqual(["taken"]);
  await expect(item(other)).toHaveCount(0);
  await expect(
    other.getByRole("img", { name: "AI proofread in progress" }),
  ).toHaveCount(0);
  expect(otherModel.asked).toEqual([]);

  // The first tab leaves midway: the next load of the other goes on with
  // it. (Leaving lets its hold go at once; a closed tab's goes a while
  // later.)
  await page.goto("about:blank");
  await model.abandon();
  await expect
    .poll(() =>
      other.evaluate(async () => (await navigator.locks.query()).held?.length),
    )
    .toBe(0);
  await other.reload();
  await expect(other.locator(".proofread-review")).toContainText(
    "Suggestion 1 of 2",
  );
  expect(otherModel.asked).toEqual([["I recieve teh letter."]]);
});

test("Accept all that leaves out what it can't make keeps nothing of the review but its closing line", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await writeMarkdown(
    page,
    "Our plan*s are set.\n\nThe teh day.\n\nA wierd day.\n",
  );
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 3");
  await card(page).getByRole("button", { name: "Accept all" }).click();
  await expect(item(page)).toContainText("2 accepted.");
  await expect
    .poll(async () => (await kept(page)).map((r) => r.kind))
    .toEqual(["notice"]);
  await page.reload();
  await expect(item(page)).toContainText("2 accepted.");
  await expect(card(page)).toHaveCount(0);
  await expect(page.locator(".proofread-del")).toHaveCount(0);
});

test("a reload right after Accept all shows the edits made or the suggestions waiting, never both", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await saved(page, "I recieve teh letter.\n\nA wierd day.");
  await card(page).getByRole("button", { name: "Accept all" }).click();
  await page.reload();
  await expect(editor(page)).toBeVisible();
  // Whichever reached the device first: never a suggestion for words
  // already changed.
  await expect
    .poll(async () => {
      const text = await written(page);
      const shown = await page.locator(".proofread-del").count();
      if (text === "I receive the letter.A weird day." && !shown) return "made";
      if (text === ORIGINAL && shown === 3) return "waiting";
      return `${text} with ${shown} shown`;
    })
    .toMatch(/^(made|waiting)$/);
});

test("deleting a file deletes what was kept of its proofreads", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.getByRole("textbox", { name: "File name" }).fill("Second");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Second");
  await threeSlips(page);
  await expect
    .poll(async () => (await kept(page)).map((r) => r.kind))
    .toEqual(["ready"]);
  await page
    .getByRole("button", { name: "File actions: Second", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Second", exact: true }),
  ).toHaveCount(0);
  await expect.poll(() => kept(page)).toEqual([]);
});

test("after a reload, a review none of whose suggestions can be made in the visual editor says so again, with Accept all off", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await writeMarkdown(
    page,
    "Our plan*s are set.\n\nThe teh day.\n\nThe teh day.\n",
  );
  await pageButton(page).click();
  await expect(card(page)).toContainText("Suggestion 1 of 3");
  await expect
    .poll(async () => (await kept(page)).map((r) => r.suggestions?.length))
    .toEqual([3]);
  await page.reload();
  await expect(card(page)).toContainText("Suggestion 1 of 3");
  await expect(card(page)).toContainText(
    "None of these can be made in this view.",
  );
  const acceptAll = card(page).getByRole("button", { name: "Accept all" });
  await expect(acceptAll).toHaveAttribute("aria-disabled", "true");
  await expect(
    card(page).getByRole("button", { name: "Open in Markdown source" }),
  ).toHaveClass(/primary/);
  // In the source view they can be made, and are.
  await card(page)
    .getByRole("button", { name: "Open in Markdown source" })
    .click();
  await card(page).getByRole("button", { name: "Accept all" }).click();
  await expect(item(page)).toContainText("3 accepted.");
});

test("a note comes back at its place only while the file is as long as it was; otherwise beside the whole file", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("All is well in this first line.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("I recieve teh letter.");
  await select(page, "I recieve teh letter.");
  await selectionButton(page).click();
  await expect(item(page)).toContainText("2 edits made");
  await saved(page, "All is well in this first line.\n\nI receive the letter.");
  await expect
    .poll(async () => (await kept(page)).map((r) => r.kind))
    .toEqual(["notice"]);
  const line = page.locator(".proofread-line.notice");
  const height = () => line.evaluate((l) => l.getBoundingClientRect().height);

  // The same length: beside its own paragraph only.
  await page.reload();
  await expect(item(page)).toContainText("2 edits made");
  await expect(line).toHaveCount(1);
  const own = await height();
  const paragraph = await page
    .locator(".tiptap p")
    .nth(1)
    .evaluate((p) => p.getBoundingClientRect().height);
  expect(own).toBeLessThan(paragraph * 1.5);

  // As if the file had been changed while closed: its length differs, so
  // where its text went can't be told, and it is beside the whole file.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("faden-proofreads");
        open.onsuccess = () => {
          const tx = open.result.transaction("proofreads", "readwrite");
          const store = tx.objectStore("proofreads");
          const all = store.getAll();
          const keys = store.getAllKeys();
          tx.oncomplete = () => {
            const t2 = open.result.transaction("proofreads", "readwrite");
            const s2 = t2.objectStore("proofreads");
            all.result.forEach((r: any, i: number) =>
              s2.put({ ...r, length: r.length + 1 }, keys.result[i]),
            );
            t2.oncomplete = () => {
              open.result.close();
              resolve();
            };
            t2.onerror = () => reject(t2.error);
          };
        };
        open.onerror = () => reject(open.error);
      }),
  );
  await page.reload();
  await expect(item(page)).toContainText("2 edits made");
  await expect.poll(height).toBeGreaterThan(own * 1.5);
});
