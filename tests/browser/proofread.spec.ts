import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, expect, type Locator, type Page, type Route } from "./test";
import { animationsDone, savedWorkspace, switchSource } from "./helpers";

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

/** Formatting slips the model "mends" as they are written: Faden drops
 *  every change of Markdown syntax, so none of these becomes a suggestion. */
const FORMATTING: Record<string, string> = {
  "\\**watering plan*": "**watering plan**",
  "**watering plan*": "**watering plan**",
  "plan*s": "plans",
};

type Model = {
  /** The text of each request's sentences, in order. */
  asked: string[][];
  /** Holds every answer until the returned function is called. */
  hold(): () => void;
  /** The next answers fail with this status and OpenRouter's message. */
  fail(status: number | null): void;
  /** Requests whose sentences match are never answered (null: none). */
  never(match: ((sentences: string[]) => boolean) | null): void;
  /** Lets the requests never answered go, once their page is gone. */
  abandon(): Promise<void>;
  /** From now on, only this slip, in the first sentence of a request
   *  that holds `line` (or the slip). */
  only(wrong: string, line?: string): void;
};

async function fakeModel(page: Page): Promise<Model> {
  const asked: string[][] = [];
  let gate: Promise<void> = Promise.resolve();
  let failing: number | null = null;
  let never: ((sentences: string[]) => boolean) | null = null;
  const unanswered: Route[] = [];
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
    const sentences: string[] = JSON.parse(message).sentences.map(
      (b: { text: string }) => b.text,
    );
    asked.push(sentences);
    // Left unanswered: the page's reload takes the request away.
    if (never?.(sentences)) return void unanswered.push(route);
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
    // Each slip of SLIPS, as a whole word in any alphabet, unless fixed
    // already ("CEO" in "the CEO").
    const fixSlip = (text: string, wrong: string, right: string) =>
      text.replace(
        new RegExp(`(?<!\\p{L})${wrong}(?!\\p{L})`, "gu"),
        (m, at: number) => {
          const from = at - right.indexOf(wrong);
          return text.slice(from, from + right.length) === right ? m : right;
        },
      );
    /** The sentence as the model corrects it. */
    const correct = (text: string) => {
      let t = text;
      // Spaces.
      t = t
        .replace("as\tfine", "as fine")
        .replace("so\u00a0fine", "so fine")
        .replace(/is {2,}fine/, "is fine");
      for (const [wrong, right] of Object.entries(SLIPS))
        t = fixSlip(t, wrong, right);
      for (const [wrong, right] of Object.entries(FORMATTING))
        if (
          t.includes(wrong) &&
          !t.includes(`${wrong}*`) &&
          !t.includes(`\\${wrong}`)
        )
          t = t.replace(wrong, right);
      return t;
    };
    let onlyDone = false;
    const fixes = sentences.flatMap((text, i) => {
      let t: string;
      if (only) {
        if (onlyDone || !text.includes(onlyLine ?? only)) return [];
        t = fixSlip(text, only, SLIPS[only]);
        if (t !== text) onlyDone = true;
      } else t = correct(text);
      return t === text ? [] : [{ n: i + 1, text: t }];
    });
    await route
      .fulfill({
        status: 200,
        headers: cors,
        contentType: "application/json",
        body: JSON.stringify({
          model: "test/model",
          choices: [
            {
              message: { content: JSON.stringify({ fixes }) },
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

/** Selects the first place `text` is written (or the one after `skip`
 *  others), in the visual editor or the source view, as a writer's drag
 *  would. Text a suggestion's marks split into pieces is found across
 *  them, leaving out the letters a suggestion would put in. */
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
      // Across text nodes, without the drawn insertions.
      const nodes: { node: Text; at: number }[] = [];
      let all = "";
      const pieces = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = pieces.nextNode(); n; n = pieces.nextNode()) {
        if (n.parentElement?.closest(".proofread-ins")) continue;
        nodes.push({ node: n as Text, at: all.length });
        all += (n as Text).data;
      }
      let from = all.indexOf(text);
      while (from >= 0 && skip-- > 0) from = all.indexOf(text, from + 1);
      if (from >= 0) {
        const to = from + text.length;
        const at = (offset: number, end: boolean) => {
          const hit = nodes.findLast((x) =>
            end ? x.at < offset : x.at <= offset,
          )!;
          return [hit.node, offset - hit.at] as const;
        };
        const range = document.createRange();
        range.setStart(...at(from, false));
        range.setEnd(...at(to, true));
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
  page.getByRole("button", { name: "Proofread the selection" });
/** The formatting bar's button; in the new look, the views card's. */
const pageButton = (page: Page) =>
  page
    .getByRole("button", { name: "Proofread the page" })
    .or(
      page
        .getByRole("complementary", { name: "Views" })
        .getByRole("button", { name: "Proofreading" }),
    );
/** The notes and cards beside the text; not the copy a note leaves for a
 *  moment as it goes. */
const item = (page: Page) => page.locator(".proofread-item:not(.leaving)");
/** Both buttons' hover text: what they do, and the shortcut. */
const HOVER = "Proofread";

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
  await expect(button).toHaveAttribute("title", HOVER);
  const release = model.hold();
  await button.click();

  // While it runs: the item beside the text, and no line, and no shade
  // over its paragraph, which would cover more than the selection.
  await expect(item(page)).toHaveText("Proofreading");
  await expect(page.locator(".proofread-overlay")).toHaveCount(0);
  await expect(page.locator(".proofread-line")).toHaveCount(0);
  // Only the selection was sent.
  await expect.poll(() => model.asked).toEqual([["I recieve teh letter."]]);
  // The same text can't be proofread twice; the whole page can't start
  // beside it; other text can.
  await select(page, "recieve teh");
  await expect(selectionButton(page)).toHaveAttribute("aria-disabled", "true");
  // A word or two on hover; the whole reason is read out with it.
  await expect(selectionButton(page)).toHaveAttribute("title", "Proofreading");
  await expect(selectionButton(page)).toHaveAttribute(
    "aria-description",
    "A proofread is in progress.",
  );
  await expect(pageButton(page)).toHaveAttribute("aria-disabled", "true");
  await expect(await tooltipOf(page, pageButton(page))).toHaveText(
    "Proofreading",
  );
  await expect(pageButton(page)).toHaveAttribute(
    "aria-description",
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

test("a selection in a paragraph with a web address is proofread from the button beside it", async ({
  page,
}) => {
  // The address is read as one character, never sent as words, so the
  // paragraph reads differently in the editor: the button still starts.
  const model = await fakeModel(page);
  await start(page);
  await editor(page).fill(
    "I recieve teh letter from https://example.com today.",
  );
  await page.keyboard.press("Enter");
  await page.keyboard.type("A wierd day.");
  await select(page, "I recieve teh letter");
  await selectionButton(page).click();
  await expect(item(page)).toContainText("1 of 2 suggestions");
  expect(model.asked).toHaveLength(1);
  expect(model.asked[0][0]).toContain("I recieve teh letter from");
  await item(page).getByRole("button", { name: "Accept all" }).click();
  await expect(editor(page)).toHaveText(
    "I receive the letter from https://example.com today.A wierd day.",
  );
});

test("a selection in a list item with a web address is proofread alone, not the whole list", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page);
  await switchSource(page);
  await page
    .locator(".cm-content")
    .fill(
      "- I recieve teh mail.\n- A wierd site https://example.com here.\n- A teh end.\n",
    );
  await switchSource(page);
  await select(page, "A wierd site");
  await selectionButton(page).click();
  // Only the selected item gets suggestions.
  await expect(item(page)).toContainText("1 of 1 suggestions");
  await item(page).getByRole("button", { name: "Accept all" }).click();
  await expect(editor(page).locator("li")).toHaveText([
    "I recieve teh mail.",
    "A weird site https://example.com here.",
    "A teh end.",
  ]);
});

test("a selection over middle paragraphs of a longer file shows no shade while it runs, and only it is proofread", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page);
  // Paragraphs made with line breaks, as typed with Shift+Enter: the
  // whole file is one paragraph in the editor.
  const lines = [
    "The first line.",
    "",
    "I recieve teh letter.",
    "- a wierd day",
    "",
    "Another teh line.",
    "",
    "The last teh line.",
  ];
  await editor(page).click();
  for (const [i, line] of lines.entries()) {
    if (i) await page.keyboard.press("Shift+Enter");
    if (line) await page.keyboard.insertText(line);
  }
  await page.evaluate(() => {
    const root = document.querySelector(".tiptap")!;
    const find = (text: string) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode())
        if ((n as Text).data.includes(text))
          return [n, (n as Text).data.indexOf(text)] as const;
      throw new Error(text);
    };
    const [a, i] = find("I recieve");
    const [z, j] = find("Another teh line.");
    const range = document.createRange();
    range.setStart(a, i);
    range.setEnd(z, j + "Another teh line.".length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
  const release = model.hold();
  await selectionButton(page).click();
  await expect(item(page)).toHaveText("Proofreading");
  // No shade: over its paragraph it would cover the whole file.
  await expect(page.locator(".proofread-overlay")).toHaveCount(0);
  await expect
    .poll(() => model.asked.flat())
    .toEqual(["I recieve teh letter.", "- a wierd day", "Another teh line."]);
  release();
  await expect(item(page)).toContainText("1 of 4 suggestions");
  await item(page).getByRole("button", { name: "Accept all" }).click();
  await expect(editor(page)).toContainText(
    "The first line.I receive the letter.- a weird dayAnother the line.The last teh line.",
  );
});

test("the formatting bar's proofread button comes last, after Undo and Redo, which have a divider on each side", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await fakeModel(page);
  await start(page);
  const order = await page
    .locator(".formatbar")
    .evaluate((bar) =>
      [...bar.children].map((el) =>
        el.getAttribute("role") === "separator" ||
        el.getAttribute("data-orientation") === "vertical"
          ? "|"
          : (el.getAttribute("aria-label") ?? el.textContent ?? ""),
      ),
    );
  expect(order.slice(-5)).toEqual([
    "|",
    "Undo",
    "Redo",
    "|",
    "Proofread the page",
  ]);
  // Each divider is drawn, as a short line.
  for (const line of await page
    .locator('.formatbar > [data-orientation="vertical"]')
    .all()) {
    const box = (await line.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(12);
    expect(box.width).toBeGreaterThan(0);
  }
});

/** Answers every proofread with these fixes, by sentence number. */
async function answerWith(page: Page, fixes: { n: number; text: string }[]) {
  // Registered after fakeModel's, so it answers first.
  await page.route("https://openrouter.ai/**/chat/completions", (route) =>
    route.request().method() === "OPTIONS"
      ? route.fallback()
      : route.fulfill({
          status: 200,
          headers: { "Access-Control-Allow-Origin": "*" },
          contentType: "application/json",
          body: JSON.stringify({
            model: "test/model",
            choices: [
              {
                message: { content: JSON.stringify({ fixes }) },
                finish_reason: "stop",
              },
            ],
          }),
        }),
  );
}

for (const width of [1280, 320])
  test(`changes too large to place are said only when nothing is shown, and never in the note after accepting (${width} wide)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await fakeModel(page);
    // One small fix and a rewrite: only the fix is shown, and nothing is
    // said of the rewrite.
    await answerWith(page, [
      { n: 1, text: "I receive the letter." },
      { n: 2, text: "Our hound slept near an entrance." },
    ]);
    await start(page);
    await editor(page).fill("I recieve the letter. The dog lay by the door.");
    await pageButton(page).click();
    await expect(card(page)).toContainText("1 of 1 suggestion");
    await expect(card(page)).not.toContainText(/large|skipped|left out/);
    await card(page).getByRole("button", { name: "Accept all" }).click();
    await expect(item(page)).toHaveText("1 accepted. Undo");
    await expect(editor(page)).toHaveText(
      "I receive the letter. The dog lay by the door.",
    );

    // Only a rewrite: said in a sentence, instead of "No slips found".
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await fakeModel(page);
    await answerWith(page, [
      { n: 1, text: "Our hound slept near an entrance." },
    ]);
    await editor(page).fill("The dog lay by the door.");
    await pageButton(page).click();
    await expect(item(page)).toContainText(
      "The model’s changes were too large to place, so none are shown.",
    );
    expect(
      await item(page).evaluate((e) => e.scrollWidth <= e.clientWidth),
    ).toBe(true);
  });

test("a rewrite outside a selection, in its paragraph, gives No slips found; a rewrite inside it is said as too large", async ({
  page,
}) => {
  await fakeModel(page);
  // The paragraph is sent whole, and the model rewrites only the sentence
  // after the selection.
  await answerWith(page, [{ n: 2, text: "Our hound slept near an entrance." }]);
  await start(page);
  await editor(page).fill("I read the letter. The dog lay by the door.");
  await select(page, "I read the letter.");
  await selectionButton(page).click();
  await expect(item(page)).toHaveText("No slips found.");

  await page.unrouteAll({ behavior: "ignoreErrors" });
  await fakeModel(page);
  await answerWith(page, [{ n: 1, text: "Yesterday I opened every letter." }]);
  // Another stretch of the same sentence: the very same selection again
  // is no change of selection, so its button wouldn't show anew.
  await select(page, "read the letter.");
  await selectionButton(page).click();
  await expect(item(page)).toHaveText(
    "The model’s changes were too large to place, so none are shown.",
  );
});

test("the whole page is proofread from the formatting bar; Approve shows the review, with Accept all and Reject all", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page);
  await editor(page).fill("I recieve teh letter.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("A wierd day.");
  await expect(await tooltipOf(page, pageButton(page))).toHaveText(HOVER);
  await pageButton(page).click();
  await expect(item(page)).toContainText("1 of 3 suggestions");
  // One request, with the page's sentences.
  expect(model.asked).toEqual([["I recieve teh letter.", "A wierd day."]]);
  // Waiting suggestions block a new proofread of the same text.
  await expect(pageButton(page)).toHaveAttribute("aria-disabled", "true");
  // Its hover text says why, in a word or two (the button was just
  // clicked, so from the writing).
  await editor(page).click();
  await expect(await tooltipOf(page, pageButton(page))).toHaveText(
    "Suggestions waiting",
  );
  // The foot's pair is the dialogs' own: Accept all the primary button,
  // Reject all the quiet one beside it.
  await expect(
    item(page).getByRole("button", { name: "Accept all" }),
  ).toHaveAttribute("data-variant", "default");
  await expect(
    item(page).getByRole("button", { name: "Reject all" }),
  ).toHaveAttribute("data-variant", "ghost");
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

test("a proofread taking longer than usual says so on a line under what runs, also on a narrow phone", async ({
  page,
}) => {
  await page.clock.install();
  const model = await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  const release = model.hold();
  await pageButton(page).click();
  await expect(item(page)).toHaveText("Proofreading");
  await page.clock.fastForward(16_000);
  const slow = item(page).getByText("Taking longer than usual");
  await expect(slow).toBeVisible();
  // Under the label, starting where it starts, on one line; × stays at
  // the top right. Measured at one moment: the note may still slide in.
  const laidOut = () =>
    item(page).evaluate((note) => {
      const box = (selector: string) =>
        note.querySelector(selector)!.getBoundingClientRect();
      const label = box(".proofread-label");
      const slow = box(".proofread-slow");
      const close = box('[aria-label="Cancel proofread"]');
      const size = parseFloat(
        getComputedStyle(note.querySelector(".proofread-slow")!).fontSize,
      );
      return {
        under: slow.top >= label.bottom - 1,
        aligned: Math.abs(slow.left - label.left) < 2,
        oneLine: slow.height < size * 2,
        closeAtTop: close.top < slow.top && close.left >= label.right - 1,
      };
    });
  const right = { under: true, aligned: true, oneLine: true, closeAtTop: true };
  expect(await laidOut()).toEqual(right);
  // On a narrow phone the note is its icon at the text's edge until tapped.
  await page.setViewportSize({ width: 320, height: 700 });
  await page.locator(".proofread-item.round button").click();
  await expect(slow).toBeVisible();
  expect(await laidOut()).toEqual(right);
  release();
  await expect(editor(page)).toHaveText("I receive the letter.");
});

test("a running proofread can be cancelled and leaves nothing behind; a clean text says so", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page, { edits: "auto" });
  await editor(page).fill("I recieve teh letter.");
  const release = model.hold();
  await pageButton(page).click();
  await expect(item(page)).toHaveText("Proofreading");
  // A whole page's proofread shades the text while it runs.
  await expect(page.locator(".proofread-overlay")).toHaveCount(1);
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
    "2 edits made while this file was closed. The text from before is in History. History",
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
  await expect(item(page)).toHaveText("Proofreading");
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
    dialog.getByRole("heading", { name: "AI functionality" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => model.asked).toEqual([]);

  await context.setOffline(true);
  await expect(pageButton(page)).toHaveAttribute("aria-disabled", "true");
  await expect(await tooltipOf(page, pageButton(page))).toHaveText("Offline");
  await expect(pageButton(page)).toHaveAttribute(
    "aria-description",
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
  await switchSource(page);
  const source = page.locator(".cm-content");
  await expect(source).toBeVisible();
  await select(page, "A wierd day.");
  const release = model.hold();
  await selectionButton(page).click();
  await expect(item(page)).toHaveText("Proofreading");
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
  await expect(item(page)).toHaveText("Proofreading");
  await switchSource(page);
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
  await switchSource(page);
  await expect(page.locator(".cm-content")).toBeVisible();
  await expect(item(page)).toContainText(
    "2 edits made. The text from before is in History.",
  );
  await expect(item(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  // The visual editor opens anew from the text: still no Undo there, and
  // History holds the text from before.
  await switchSource(page);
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
  await expect(item(page)).toHaveText("Proofreading");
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
  await switchSource(page);
  await expect(page.locator(".cm-content")).toBeVisible();
}
async function toVisual(page: Page) {
  await switchSource(page);
  await expect(editor(page)).toBeVisible();
}

const ENDED = "The proofread ended because the view changed.";
const again = (page: Page) =>
  item(page).getByRole("button", { name: "Proofread again" });

test("a suggestion in the source view of a file in another form whose line the visual editor writes otherwise is dropped at a switch, so a deleted item can't pass its fix to its twin", async ({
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
  await expect(item(page)).toContainText(
    "the text changed before you decided, so it went away",
  );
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
  await pageButton(page).click();
  await expect(item(page)).toContainText("1 suggestion");
});

test("suggestions kept through a switch of a file in Faden's form stay when an edit elsewhere makes the forms differ", async ({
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
  await expect(item(page)).toContainText("2 suggestions");
  await expect(page.getByText(ENDED)).toHaveCount(0);
  await expect.poll(() => drawn(page)).toHaveLength(2);
  await expect.poll(() => written(page)).toContain("I recieve teh letter.");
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
  await expect(item(page)).toHaveText("Proofreading");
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
  await expect(item(page)).toHaveText("Proofreading");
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
  await expect(item(page)).toContainText("1 accepted.");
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
  await expect(item(page)).toHaveText("Proofreading");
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
    await expect.poll(() => drawn(page)).toHaveLength(2);
    await item(page).getByRole("button", { name: "Accept all" }).click();
    await expect(item(page)).toContainText("2 accepted.");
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
  await expect.poll(() => drawn(page)).toHaveLength(2);
  await item(page).getByRole("button", { name: "Accept all" }).click();
  await expect(item(page)).toContainText("2 accepted.");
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
  // Each time the same paragraph.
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
  await expect(await tooltipOf(page, pageButton(page))).toHaveText("Try again");
  await expect(pageButton(page)).toHaveAttribute(
    "aria-description",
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
  await expect(item(page)).toHaveText("Proofreading");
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
  await expect.poll(() => model.asked[0]).toEqual(["I recieve teh letter."]);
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
      await expect(card(page)).toContainText("1 of 24 suggestions");
      // Every one is drawn in the text, where Accept makes it.
      await expect(card(page)).not.toContainText("Not shown in the text");
      await expect.poll(() => drawn(page)).toHaveLength(24);
      await card(page).getByRole("button", { name: "Accept all" }).click();
      await expect(item(page)).toHaveText("24 accepted. Undo");
    } else await expect(item(page)).toHaveText("24 edits made. Undo");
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
      await expect(card(page)).toContainText("1 of 5 suggestions");
      // Every one is drawn in the text, and none is said to be impossible.
      await expect(card(page)).not.toContainText("can’t be made");
      await expect(card(page).locator("li.blk")).toHaveCount(0);
      await expect.poll(() => drawn(page)).toHaveLength(5);
      await card(page).getByRole("button", { name: "Accept all" }).click();
      await expect(item(page)).toHaveText("5 accepted. Undo");
    } else await expect(item(page)).toHaveText("5 edits made. Undo");
    await expect(editor(page)).toContainText("Is my boss toxic.");
    await expect(editor(page)).toContainText("from the CEO of");
    await expect(editor(page)).toContainText(
      "I did a small talk about my wife",
    );
    await expect(editor(page)).toContainText("job unrelated idea,");
    // The full stop goes right after the word, before the spaces of the
    // line break, which stay as they were.
    await switchSource(page);
    await expect(page.locator(".cm-content")).toContainText("toxic.  ");
    await expect(page.locator(".cm-content")).not.toContainText("toxic .");
    await expect(page.locator(".cm-content")).toContainText("my wife ");
  });
// The review in Approve mode: the diff in the text, the popover at a
// suggestion and the card beside the text.
const card = (page: Page) => page.locator(".proofread-review");
const entry = (page: Page, text: string) =>
  card(page).locator("li", { hasText: text });
/** A suggestion drawn in the text, by the words it would change: its first
 *  piece (only the letters that change are marked, so it is in pieces). */
const going = (page: Page, text: string) =>
  page
    .locator(`.proofread-mark[data-original="${text.replace(/"/g, '\\"')}"]`)
    .first();
/** What each suggestion drawn in the text would make, in text order. */
const drawn = (page: Page, root = ".tiptap, .cm-content") =>
  page.evaluate((root) => {
    const reads = new Map<string, string>();
    for (const el of document.querySelectorAll<HTMLElement>(
      `:is(${root}) [data-suggestion][data-reads]`,
    ))
      if (!reads.has(el.dataset.suggestion!))
        reads.set(el.dataset.suggestion!, el.dataset.reads!);
    return [...reads.values()];
  }, root);
/** Accepts or rejects a suggestion from its row: rows other than the
 *  current one are made current first, as a writer clicks them. */
async function decideRow(row: Locator, what: "Accept" | "Reject") {
  if (!(await row.evaluate((li) => li.classList.contains("current"))))
    await row.locator(".proofread-row-main").click();
  await row.getByRole("button", { name: new RegExp(`^${what}:`) }).click();
}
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
  await expect(card(page)).toContainText("1 of 3 suggestions");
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
  await expect.poll(() => drawn(page)).toEqual(["receive", "the", "weird"]);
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
  await switchSource(page);
  await expect.poll(() => drawn(page, ".cm-content")).toHaveLength(3);
  expect(await written(page, ".cm-content")).toBe(ORIGINAL);
});

test("a suggestion is accepted or rejected at its place in the text or in the card; Undo brings the text back", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);

  await going(page, "teh").hover();
  // Its kind, and no reason: a proofread doesn't ask why.
  await expect(popover(page).locator("p")).toHaveText("Spelling");
  await popover(page).getByRole("button", { name: "Accept" }).click();
  expect(await written(page)).toBe("I recieve the letter.A wierd day.");
  await expect(card(page)).toContainText("1 of 2 suggestions");
  await expect(popover(page)).toHaveCount(0);

  await going(page, "recieve").hover();
  await popover(page).getByRole("button", { name: "Reject" }).click();
  await expect(going(page, "recieve")).toHaveCount(0);
  await expect(card(page)).toContainText("1 of 1 suggestions");
  expect(await written(page)).toBe("I recieve the letter.A wierd day.");

  // Undo takes the accepted edit back; the suggestion doesn't return.
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => written(page)).toBe(ORIGINAL);
  await expect(going(page, "teh")).toHaveCount(0);
  await expect(going(page, "wierd")).toHaveCount(1);

  await decideRow(entry(page, "wierd"), "Accept");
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
  await expect(card(page)).toContainText("2 of 3 suggestions");
  await expect(going(page, "teh")).toHaveClass(/current/);
  await expect(going(page, "recieve")).not.toHaveClass(/current/);
  await card(page).getByRole("button", { name: "Previous suggestion" }).click();
  await card(page).getByRole("button", { name: "Previous suggestion" }).click();
  await expect(card(page)).toContainText("3 of 3 suggestions");
  await expect(going(page, "wierd")).toHaveClass(/current/);
  await expect(entry(page, "wierd")).toContainText("Spelling");

  await entry(page, "teh").hover();
  await expect(going(page, "teh")).toHaveClass(/pointed/);
  await going(page, "recieve").hover();
  await expect(entry(page, "recieve")).toHaveClass(/marked/);
  await expect(going(page, "teh")).not.toHaveClass(/pointed/);
  await entry(page, "recieve").getByText("recieve").click();
  await expect(card(page)).toContainText("1 of 3 suggestions");

  await card(page).getByRole("button", { name: "Accept all" }).click();
  await expect(item(page)).toContainText("3 accepted.");
  await expect(editor(page)).toHaveText("I receive the letter.A weird day.");
  await expect.poll(() => drawn(page)).toHaveLength(0);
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
  await expect(card(page)).toContainText("1 of 3 suggestions");
  await expect.poll(() => drawn(page)).toEqual(["receive", "the", "weird"]);

  await page.keyboard.press("Home");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.type("x");
  await expect(card(page)).toContainText("1 of 2 suggestions");
  await expect(going(page, "wierd")).toHaveCount(0);
  await expect.poll(() => drawn(page)).toEqual(["receive", "the"]);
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
  await switchSource(page);
  const source = page.locator(".cm-content");
  await expect(source).toBeVisible();
  await pageButton(page).click();
  await expect(card(page)).toContainText("1 of 3 suggestions");
  await expect.poll(() => drawn(page, ".cm-content")).toHaveLength(3);
  await expect
    .poll(() => drawn(page, ".cm-content"))
    .toEqual(["receive", "the", "weird"]);
  await decideRow(entry(page, "teh"), "Accept");
  await expect
    .poll(() => written(page, ".cm-content"))
    .toBe("I recieve the letter.A wierd day.");
  await going(page, "wierd").hover();
  await popover(page).getByRole("button", { name: "Reject" }).click();
  await expect.poll(() => drawn(page, ".cm-content")).toHaveLength(1);
  await switchSource(page);
  await expect(going(page, "recieve")).toBeVisible();
  await expect(card(page)).toContainText("1 of 1 suggestions");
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
  await expect(card(page)).toContainText("1 of 2 suggestions");
  await select(page, "A wierd day.");
  await selectionButton(page).click();
  await expect(card(page)).toHaveCount(2);
  await expect(card(page).nth(1)).toContainText("1 of 1 suggestions");

  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.getByRole("textbox", { name: "File name" }).fill("Second");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Second");
  await expect(card(page)).toHaveCount(0);
  await expect.poll(() => drawn(page)).toHaveLength(0);
  const mark = page.getByRole("img", { name: "AI proofread finished" });
  await expect(mark).toHaveCount(1);
  await page.getByRole("button", { name: "Untitled", exact: true }).click();
  await expect(card(page)).toHaveCount(2);
  await expect.poll(() => drawn(page)).toEqual(["receive", "the", "weird"]);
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
  await expect(card(page)).toContainText("2 of 2 suggestions");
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

test("the diff and accepting work in a file written in its own Markdown style", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await switchSource(page);
  const source = page.locator(".cm-content");
  await source.click();
  // As an imported file: `*` bullets, `_` for italic, a final line break.
  // The slips have words on both sides: a proofread never touches a word
  // beside a formatting mark.
  await page.keyboard.type("* I recieve _my teh old_ letter.");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Enter");
  await page.keyboard.type("A wierd day.");
  await page.keyboard.press("Enter");
  await switchSource(page);
  await pageButton(page).click();
  await expect(card(page)).toContainText("1 of 3 suggestions");
  await expect.poll(() => drawn(page)).toEqual(["receive", "the", "weird"]);
  await expect(going(page, "teh")).toBeVisible();
  await going(page, "teh").hover();
  await popover(page).getByRole("button", { name: "Accept" }).click();
  await expect(editor(page).locator("li em")).toHaveText("my the old");
  await expect
    .poll(() => written(page))
    .toBe("I recieve my the old letter.A wierd day.");
  // The first edit writes the file in the editor's own Markdown form; the
  // other suggestions follow that and stay.
  await expect(card(page)).toContainText("1 of 2 suggestions");
  await expect.poll(() => drawn(page, ".tiptap")).toHaveLength(2);
  await card(page).getByRole("button", { name: "Accept all" }).click();
  await expect(editor(page)).toHaveText(
    "I receive my the old letter.A weird day.",
  );
  await expect(item(page)).toContainText("3 accepted.");
});

/** Puts a comment on `words` in the visual editor, once the editor has
 *  taken the selection (a slow browser may not have it at once). */
async function addComment(page: Page, words: string, note: string) {
  const field = await newComment(page, words);
  await field.fill(note);
  await field.press("ControlOrMeta+Enter");
  await expect(field).toHaveCount(0);
  // Its card, still open after sending, is closed. On a suggestion's word,
  // the first Escape closes the suggestion's box.
  const open = page.locator(".comment-margin > .comment-card");
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(open).toHaveCount(0, { timeout: 1000 });
  }).toPass();
}

/** Opens a new comment on `words` by its shortcut; gives its field. */
async function newComment(page: Page, words: string) {
  await select(page, words);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          !(
            document.querySelector(".tiptap") as HTMLElement & {
              editor: { state: { selection: { empty: boolean } } };
            }
          ).editor.state.selection.empty,
      ),
    )
    .toBe(true);
  await page.keyboard.press("ControlOrMeta+Alt+KeyM");
  return page.getByRole("textbox", { name: "Comment", exact: true });
}

/** Two animation frames: what the page places on scroll is placed. */
const settled = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );

/** Writes `markdown` as the file's whole text, in the source view, and
 *  goes back to the visual editor. */
async function writeMarkdown(page: Page, markdown: string) {
  await switchSource(page);
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(markdown);
  await switchSource(page);
  await expect(editor(page)).toBeVisible();
}

test("Accept all after some decisions adds to the tally and says nothing went stale", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await decideRow(entry(page, "teh"), "Accept");
  await decideRow(entry(page, "recieve"), "Reject");
  await expect(card(page)).toContainText("1 of 1 suggestions");
  await card(page).getByRole("button", { name: "Accept all" }).click();
  await expect(item(page)).toHaveText(/^2 accepted, 1 rejected\./);
  await expect(item(page)).not.toContainText("went away");
  await expect(editor(page)).toHaveText("I recieve the letter.A weird day.");
  // Undo takes back what Accept all made.
  await item(page).getByRole("button", { name: "Undo" }).click();
  await expect(editor(page)).toHaveText("I recieve the letter.A wierd day.");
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
  await expect(card(page)).toContainText("1 of 2 suggestions");
  await expect(entry(page, "teh")).toHaveCount(1);
  await expect(entry(page, "wierd")).toHaveCount(1);
});

/** A sentence with two slips, and the stretch a comment covers in it:
 *  the end of one slip's word and the start of the other's. */
const PARTLY = "Please read teh old wierd note.";
const PART = "eh old wi";

/** Where the sheet, its header and the panels lie. */
const layout = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) => {
      const el = document.querySelector(selector);
      return el && !el.classList.contains("leaving")
        ? el.getBoundingClientRect()
        : null;
    };
    const sheet = box("article.document")!;
    const panel = box(".proofread-panel");
    return {
      aligned: Math.round(sheet.left - box(".topbar")!.left),
      // Level with the sheet's top and clear of its right edge.
      panelTop: panel && Math.round(panel.top - sheet.top),
      panelClear: !!panel && panel.left >= sheet.right,
    };
  });

test.describe("with the stone flag on", () => {
  test.use({ flags: "stone" });

  const views = (page: Page) =>
    page.getByRole("complementary", { name: "Views" });
  const proofreadPanel = (page: Page) =>
    page.getByRole("region", { name: "Proofreading" });

  test("the formatting bar has no proofread button and no divider at its end: the views card has Proofreading", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await fakeModel(page);
    await start(page);
    await editor(page).fill("I recieve teh letter.");
    const bar = page.locator(".formatbar");
    await expect(bar).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Proofread the page" }),
    ).toHaveCount(0);
    await expect(bar.getByRole("separator").last()).toBeHidden();
    await expect(
      views(page).getByRole("button", { name: "Proofreading" }),
    ).toBeVisible();
    // The selection's own button stays.
    await select(page, "I recieve teh letter.");
    await expect(selectionButton(page)).toBeVisible();
  });

  test("a proofread that finds nothing says so and goes by itself after a moment, held while the pointer is over it, and leaves the views card's button unpressed", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.clock.install();
    await fakeModel(page);
    await start(page);
    await editor(page).fill("A quiet morning.");
    const button = views(page).getByRole("button", { name: "Proofreading" });
    const note = item(page);
    // The page's time stands still from here, and moves only in the steps
    // below: real time spent before the pointer reaches the note, which a
    // busy machine stretches, never counts towards its 2.5 seconds.
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    await button.click();
    // Until it shows, in steps of 50 ms: it has been up for less than one.
    await expect
      .poll(async () => {
        if (await note.count()) return true;
        await page.clock.runFor(50);
        return false;
      })
      .toBe(true);
    await expect(note).toHaveText("No slips found.");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    // Held under the pointer, past the time it would go.
    await note.hover();
    await page.clock.fastForward(10_000);
    await expect(note).toHaveText("No slips found.");
    // Held while the focus is in it, too.
    await note.getByRole("button").first().focus();
    await page.mouse.move(2, 2);
    await page.clock.fastForward(10_000);
    await expect(note).toHaveText("No slips found.");
    // Let go, it goes after a moment, sooner than other notes (6s).
    await editor(page).focus();
    await page.clock.fastForward(2_000);
    await expect(note).toHaveText("No slips found.");
    await page.clock.fastForward(1_500);
    await expect(note).toHaveCount(0);
  });

  test("the views card's Proofreading button is pressed while a proofread runs and while its suggestions wait, and not once all are decided", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const model = await fakeModel(page);
    await start(page);
    await editor(page).fill("I recieve teh letter.");
    await page.keyboard.press("Enter");
    await page.keyboard.type("A wierd day.");
    const button = views(page).getByRole("button", { name: "Proofreading" });
    await expect(button).toHaveAttribute("aria-pressed", "false");
    const release = model.hold();
    await button.click();
    await expect(item(page)).toHaveText(/Proofreading/);
    await expect(button).toHaveAttribute("aria-pressed", "true");
    release();
    await expect(card(page)).toContainText("1 of 3 suggestions");
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await card(page).getByRole("button", { name: "Accept all" }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(button).toHaveAttribute("aria-pressed", "false");
  });

  for (const width of [1440, 1800])
    test(`at ${width}px the review lies in a panel where version history does, level with the sheet, with Accept all as a 28px button and Reject all a quiet one beside it`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await fakeModel(page);
      await start(page);
      await threeSlips(page);
      await expect(proofreadPanel(page)).toBeVisible();
      await expect(
        proofreadPanel(page).locator(".proofread-review"),
      ).toHaveCount(1);
      await expect
        .poll(() => layout(page))
        .toEqual({ aligned: 0, panelTop: 0, panelClear: true });
      const accept = card(page).getByRole("button", { name: "Accept all" });
      const reject = card(page).getByRole("button", { name: "Reject all" });
      await expect(accept).toHaveCSS("height", "28px");
      await expect(card(page)).toHaveCSS("border-radius", "2px");
      // Side by side at their own widths, not stretched across the foot.
      const [a, r, c] = await Promise.all(
        [accept, reject, card(page)].map((l) => l.boundingBox()),
      );
      expect(a!.width + r!.width).toBeLessThan(c!.width - 50);
      expect(Math.abs(a!.y - r!.y)).toBeLessThan(1);
      await expect(reject).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

      // At a suggestion: Accept the ink button, Reject a quiet one.
      await going(page, "teh").hover();
      const pop = popover(page);
      await expect(pop.getByRole("button", { name: "Accept" })).toHaveCSS(
        "height",
        "28px",
      );
      await expect(pop.getByRole("button", { name: "Reject" })).toHaveCSS(
        "border-top-width",
        "0px",
      );
    });

  test("proofreading's panel and version history or find take turns; its button in the views card brings it back, and Hide for now puts it away", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await fakeModel(page);
    await start(page);
    // Its button sits under its own divider, after Focus mode.
    const proofreading = views(page).getByRole("button", {
      name: "Proofreading",
    });
    await expect(proofreading).toHaveAttribute("aria-pressed", "false");
    await expect(views(page).locator("hr")).toHaveCount(2);
    await threeSlips(page);
    await expect(proofreading).toHaveAttribute("aria-pressed", "true");

    const history = page.getByRole("dialog", { name: /Version history/ });
    await views(page).getByRole("button", { name: "Version history" }).click();
    await expect(history).toBeVisible();
    await expect(proofreadPanel(page)).toHaveCount(0);
    await expect(proofreading).toHaveAttribute("aria-pressed", "false");
    // The suggestions stay in the text meanwhile.
    await expect(going(page, "teh")).toBeVisible();
    await expect.poll(() => layout(page)).toMatchObject({ aligned: 0 });

    await proofreading.click();
    await expect(proofreadPanel(page)).toBeVisible();
    await expect(history).toHaveCount(0);
    await expect
      .poll(() => layout(page))
      .toEqual({ aligned: 0, panelTop: 0, panelClear: true });

    await views(page).getByRole("button", { name: "Find" }).click();
    await expect(page.locator(".document-find")).toBeVisible();
    await expect(proofreadPanel(page)).toHaveCount(0);
    await proofreading.click();
    await expect(page.locator(".document-find:not(.leaving)")).toHaveCount(0);
    await expect(proofreadPanel(page)).toBeVisible();

    await card(page).getByRole("button", { name: "Hide for now" }).click();
    await expect(proofreadPanel(page)).toHaveCount(0);
    await expect(proofreading).toHaveAttribute("aria-pressed", "false");
    await proofreading.click();
    await expect(card(page)).toContainText("1 of 3 suggestions");
  });

  test("the views card's Proofreading button proofreads the page when nothing waits, and a proofread started closes version history", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await fakeModel(page);
    await start(page);
    await editor(page).fill("I recieve teh letter.");
    const history = page.getByRole("dialog", { name: /Version history/ });
    await views(page).getByRole("button", { name: "Version history" }).click();
    await expect(history).toBeVisible();
    await views(page).getByRole("button", { name: "Proofreading" }).click();
    await expect(card(page)).toContainText("1 of 2 suggestions");
    await expect(history).toHaveCount(0);
  });

  test("after the window narrows, version history opens and it widens again, only version history shows", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await fakeModel(page);
    await start(page);
    await threeSlips(page);
    await expect(proofreadPanel(page)).toBeVisible();
    await page.setViewportSize({ width: 700, height: 900 });
    await expect(views(page)).toHaveCount(0);
    await editor(page).focus();
    await page.keyboard.press("ControlOrMeta+Alt+Shift+KeyH");
    const history = page.getByRole("dialog", { name: /Version history/ });
    await expect(history).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(views(page)).toBeVisible();
    await expect(history).toBeVisible();
    await expect(proofreadPanel(page)).toHaveCount(0);
    await expect(
      views(page).getByRole("button", { name: "Proofreading" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  test("in focus mode, Hide for now folds the review to its tab, which brings it back", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await fakeModel(page);
    await start(page);
    await threeSlips(page);
    await views(page)
      .getByRole("button", { name: /^Focus mode/ })
      .click();
    await expect(views(page)).toHaveCount(0);
    await card(page).getByRole("button", { name: "Hide for now" }).click();
    await expect(card(page)).toHaveCount(0);
    const tab = proofreadPanel(page).getByRole("button", {
      name: "Show the 3 suggestions",
    });
    await expect(tab).toBeVisible();
    await tab.click();
    await expect(card(page)).toContainText("1 of 3 suggestions");
  });

  test("the button beside a selection stays while its proofread runs, disabled", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const model = await fakeModel(page);
    await start(page);
    await editor(page).fill("I recieve teh letter.");
    await select(page, "I recieve teh letter.");
    const button = selectionButton(page);
    await expect(button).toBeVisible();
    const release = model.hold();
    await button.click();
    await expect(proofreadPanel(page)).toContainText("Proofreading");
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAttribute(
      "aria-description",
      "A proofread is in progress.",
    );
    release();
    await expect(card(page)).toContainText("1 of 2 suggestions");
  });
});

test.describe("with comments", () => {
  test.use({ flags: "comments" });

  test("an Accept that can't be made in the visual editor leaves the suggestion waiting, for the source view", async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page);
    await writeMarkdown(page, `${PARTLY} It is a good day.\n`);
    // A comment over part of each slip's word: the fix can't be typed in
    // place, and reading the paragraph anew would pull the comment out of
    // the text, so the visual editor can't make it.
    await addComment(page, PART, "Nice.");
    await pageButton(page).click();
    await expect(card(page)).toContainText("1 of 2 suggestions");
    // Its Accept says it can't be used here; the row says where it can.
    await expect(
      card(page).getByRole("button", { name: /^Accept:/ }),
    ).toHaveAttribute("aria-disabled", "true");
    await expect(card(page)).toContainText("Only in the Markdown source");
    await expect(card(page)).toContainText("1 of 2 suggestions");
    await switchSource(page);
    await card(page).getByRole("button", { name: "Accept all" }).click();
    await expect(page.locator(".cm-content")).toContainText(
      "Please read the old weird note.",
    );
    await expect(item(page)).toContainText("2 accepted.");
  });

  test("a fix Accept can't make in the visual editor isn't drawn as one it can, and says so", async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page);
    await editor(page).fill("I saw teh letter.");
    // A comment over part of the word: its marks differ inside the word.
    await addComment(page, "eh", "Hm.");
    await pageButton(page).click();
    await expect(card(page)).toContainText("1 of 1 suggestions");
    await expect(card(page)).toContainText(
      "This one can’t be made in this view.",
    );
    await expect.poll(() => drawn(page, ".tiptap")).toHaveLength(0);
  });

  test("when nothing can be placed here, there is no Accept all, and the source view is offered", async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page);
    await writeMarkdown(page, `${PARTLY} It is a good day.\n`);
    await addComment(page, PART, "Nice.");
    await pageButton(page).click();
    await expect(card(page)).toContainText("1 of 2 suggestions");
    await expect(card(page)).toContainText(
      "None of these can be made in this view.",
    );
    // Accept all would only close the review: it isn't offered. The way to
    // where they can be made is.
    await expect(
      card(page).getByRole("button", { name: "Accept all" }),
    ).toHaveCount(0);
    await expect(
      card(page).getByRole("button", { name: "Open in Markdown source" }),
    ).toHaveAttribute("data-variant", "default");
    // The current one's Accept says it can't be used here, and does nothing.
    const accept = card(page).getByRole("button", { name: /^Accept:/ });
    await expect(accept).toHaveAttribute("aria-disabled", "true");
    await accept.focus();
    await page.keyboard.press("Enter");
    await expect(card(page)).toContainText("1 of 2 suggestions");
    await expect(editor(page)).toHaveText(
      "Please read teh old wierd note. It is a good day.",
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
  await decideRow(entry(page, "teh"), "Accept");
  await decideRow(entry(page, "recieve"), "Reject");
  await expect(card(page)).toContainText("1 of 1 suggestions");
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
  await expect(card(page)).toContainText("1 of 2 suggestions");
  const bar = await page.locator(".formatbar").boundingBox();
  await expect
    .poll(async () => {
      const box = await card(page).boundingBox();
      return box!.y + box!.height;
    })
    .toBeLessThanOrEqual(bar!.y);
});

test("on a phone with nothing set up, Proofread opens Settings with its AI tab in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fakeModel(page);
  await start(page, { key: false });
  await editor(page).fill("I recieve teh letter.");
  await pageButton(page).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const tab = dialog.getByRole("tab", { name: "AI", exact: true });
  await expect(tab).toHaveAttribute("aria-selected", "true");
  const list = dialog.getByRole("tablist", { name: "Settings sections" });
  await expect
    .poll(async () => {
      const t = (await tab.boundingBox())!;
      const l = (await list.boundingBox())!;
      return t.x >= l.x - 0.5 && t.x + t.width <= l.x + l.width + 0.5;
    })
    .toBe(true);
});

test("on a narrow phone the review card leaves the whole paragraph being judged readable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await fakeModel(page);
  await start(page);
  // Two lines at this width; the slip on the first.
  await editor(page).fill("I recieve the letter today. They was late again.");
  await select(page, "I recieve the letter today. They was late again.");
  await selectionButton(page).click();
  await expect(card(page)).toContainText("1 of 1 suggestions");
  const paragraph = (await editor(page).locator("p").first().boundingBox())!;
  expect(paragraph.height).toBeGreaterThan(40);
  await expect
    .poll(async () => (await card(page).boundingBox())!.y)
    .toBeGreaterThanOrEqual(paragraph.y + paragraph.height);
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
  await switchSource(page);
  await pageButton(page).click();
  await expect(card(page)).toContainText(
    "The suggestions can’t be shown in the text here.",
  );
  await page.unroute(blocked, block);
  // The next change of the review (pointing at a row, here) tries again;
  // the note goes once the diff is drawn.
  await entry(page, "teh").hover();
  await expect.poll(() => drawn(page, ".cm-content")).toHaveLength(3);
  await expect(card(page)).not.toContainText("can’t be shown");
  await decideRow(entry(page, "recieve"), "Reject");
  await expect.poll(() => drawn(page, ".cm-content")).toHaveLength(2);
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
  await expect(card(page)).toContainText("1 of 3 suggestions");
  await expect(card(page)).not.toContainText("Not shown in the text");
  for (const word of ["recieve", "teh", "wierd"])
    await expect(going(page, word)).toBeVisible();
  await expect.poll(() => drawn(page)).toEqual(["receive", "the", "weird"]);

  await going(page, "teh").hover();
  await popover(page).getByRole("button", { name: "Accept" }).click();
  await expect.poll(() => written(page)).toContain("I recieve the letter.");
  await going(page, "recieve").hover();
  await popover(page).getByRole("button", { name: "Reject" }).click();
  await expect(card(page)).toContainText("1 of 1 suggestions");
  await expect(going(page, "wierd")).toBeVisible();

  // The source view draws the last one at the same words.
  await switchSource(page);
  const source = page.locator(".cm-content");
  await expect.poll(() => drawn(page, ".cm-content")).toEqual(["weird"]);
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
  await switchSource(page);
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(`${lines}\n`);
  await switchSource(page);
  await pageButton(page).click();
  await expect(card(page)).toContainText("1 of 25 suggestions");
  // Every one is drawn in the text at once.
  await expect.poll(() => drawn(page)).toHaveLength(25);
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
    return page
      .locator(`.tiptap .proofread-mark[data-suggestion="${id}"]`)
      .first();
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
  await items.nth(19).locator(".proofread-row-main").click();
  await expect(card(page)).toContainText("20 of 25 suggestions");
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
  await decideRow(items.nth(20), "Accept");
  await decideRow(items.nth(0), "Reject");
  await expect(card(page)).toContainText("of 23");
  await expect(items).toHaveCount(23);
  await expect.poll(() => drawn(page)).toHaveLength(23);
  await expect(editor(page)).toContainText("Line 21 has the slip.");
});

test("a change of spaces only shows a sign for each space, in the card and in the text of both views", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await writeMarkdown(page, "All is  fine here.\n");
  await pageButton(page).click();
  await expect(card(page)).toContainText("1 of 1 suggestions");
  const only = card(page).locator("li").first();
  // Only the space that goes, as a drawn sign, struck out; nothing comes in.
  await expect(only.locator("del .proofread-sp")).toHaveCount(1);
  await expect(only.locator("ins")).toHaveCount(0);
  await expect(only.locator(".proofread-review-why").first()).toHaveText(
    "Only spaces change.",
  );
  // In the text, only the space that goes is marked, with a sign.
  const gone = page.locator(".tiptap .proofread-del.space");
  await expect(gone).toHaveCount(1);
  await expect(page.locator(".tiptap .proofread-ins")).toHaveCount(0);
  await switchSource(page);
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
  await switchSource(page);
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+Home");
  await pageButton(page).click();
  await expect(card(page)).toContainText("1 of 30 suggestions");
  const items = card(page).locator("li");
  const markOf = async (n: number) => {
    const id = await items.nth(n).getAttribute("data-id");
    return page
      .locator(`.cm-content .proofread-mark[data-suggestion="${id}"]`)
      .first();
  };
  const b = (await items.nth(2).boundingBox())!;
  await page.mouse.move(b.x + b.width / 3, b.y + b.height / 2);
  await expect(await markOf(2)).toHaveClass(/pointed/);
  await items.nth(27).locator(".proofread-row-main").click();
  await expect(card(page)).toContainText("28 of 30 suggestions");
  const far = await markOf(27);
  await expect(far).toBeInViewport();
  await expect(far).toHaveClass(/current/);
});

test("in pasted text the review draws what Accept makes: hover, click and accept work there", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 700 });
  await fakeModel(page);
  await start(page);
  await pasteFromWeb(page);
  await pageButton(page).click();
  await expect(card(page)).toContainText("1 of 24 suggestions");
  await expect(card(page)).not.toContainText("Not shown in the text");
  await expect.poll(() => drawn(page)).toHaveLength(24);
  const items = card(page).locator("li");
  // The last «1984. The year…» paragraph's slip: far down the page.
  const last = items.filter({ hasText: "cwo" }).last();
  const id = await last.getAttribute("data-id");
  const mark = page
    .locator(`.tiptap .proofread-mark[data-suggestion="${id}"]`)
    .first();
  await expect(mark).toHaveAttribute("data-original", "cwo");
  await last.scrollIntoViewIfNeeded();
  const b = (await last.boundingBox())!;
  await page.mouse.move(b.x + b.width / 3, b.y + b.height / 2);
  await expect(mark).toHaveClass(/pointed/);
  await last.locator(".proofread-row-main").click();
  await expect(mark).toBeInViewport();
  await expect(mark).toHaveClass(/current/);
  await decideRow(last, "Accept");
  await expect(card(page)).toContainText("of 23");
  await expect(editor(page)).toContainText("1984. The year the cow went away.");
  // Only that one: the other copies are as written.
  expect(
    ((await written(page)) ?? "").split("1984. The year the cwo went away.")
      .length,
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
  await expect(card(page)).toContainText("1 of 3 suggestions");
  const items = card(page).locator("li");
  // Plain spaces as a drawn sign each; a non-breaking space and a tab as
  // signs of their own.
  await expect(items.nth(0).locator("del .proofread-sp")).toHaveCount(2);
  await expect(items.nth(0).locator("ins")).toHaveCount(0);
  await expect(items.nth(1).locator("del")).toHaveText("°");
  await expect(items.nth(1).locator("ins .proofread-sp")).toHaveCount(1);
  await expect(items.nth(2).locator("del")).toHaveText("⇥");
  await expect(items.nth(2).locator("ins .proofread-sp")).toHaveCount(1);
  // In words for a screen reader, and in the buttons' names.
  await expect(items.nth(0).locator(".sr-only")).toHaveText(
    "two spaces to nothing",
  );
  await expect(
    items.nth(0).getByRole("button", { name: "Accept: two spaces to nothing" }),
  ).toHaveCount(1);
  await expect(
    items.nth(1).getByRole("button", {
      name: "Punctuation: one non-breaking space to one space",
    }),
  ).toHaveCount(1);
  await expect(
    items.nth(2).getByRole("button", {
      name: "Punctuation: one tab to one space",
    }),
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
  await expect(card(page)).toContainText("1 of 25 suggestions");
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
  await card(page).locator("li").nth(14).locator(".proofread-row-main").click();
  await expect(card(page)).toContainText("15 of 25 suggestions");
  await expect.poll(inList).toBe(true);
  for (let i = 15; i > 5; i--) {
    await previous.click();
    await expect(card(page)).toContainText(`${i - 1} of 25 suggestions`);
    await expect.poll(inList).toBe(true);
  }
  // Pointing at an earlier one in the text brings its item into view.
  const items = card(page).locator("li");
  await items.nth(22).locator(".proofread-row-main").click();
  await expect(card(page)).toContainText("23 of 25 suggestions");
  const id = await items.nth(1).getAttribute("data-id");
  await page
    .locator(`.tiptap .proofread-mark[data-suggestion="${id}"]`)
    .first()
    .hover();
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

test("in the owner's writing, hover and click work on a line in the middle of a paragraph", async ({
  page,
}) => {
  test.slow();
  await fakeModel(page);
  await start(page);
  await typeOwnersText(page);
  await pageButton(page).click();
  await expect(card(page)).toContainText("1 of 5 suggestions");
  // "Idea" is on the middle line of a paragraph of three lines.
  const items = card(page).locator("li");
  const middle = items.filter({ hasText: "Idea" });
  const id = await middle.getAttribute("data-id");
  const mark = page
    .locator(`.tiptap .proofread-mark[data-suggestion="${id}"]`)
    .first();
  await expect(mark).toHaveAttribute("data-original", "Idea");
  const b = (await middle.boundingBox())!;
  await page.mouse.move(b.x + b.width / 3, b.y + b.height / 2);
  await expect(mark).toHaveClass(/pointed/);
  await middle.locator(".proofread-row-main").click();
  await expect(mark).toHaveClass(/current/);
  await expect(mark).toBeInViewport();
  await mark.hover();
  await popover(page).getByRole("button", { name: "Accept" }).click();
  await expect(editor(page)).toContainText("job unrelated idea,");
  await expect(card(page)).toContainText("of 4");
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
  await expect(card(page)).toContainText("1 of 5 suggestions");
  const items = card(page).locator("li");
  // A grammar slip is labelled so.
  await expect(
    items
      .filter({ hasText: "CEO" })
      .getByRole("button", { name: /^Grammar: / }),
  ).toHaveCount(1);
  for (const [wrong, right] of [
    ["toxic", "toxic."],
    ["wief", "wife"],
  ]) {
    const mark = going(page, wrong);
    const id = await mark.getAttribute("data-suggestion");
    // Its pieces in the text are its own word, nothing of the spaces.
    await expect
      .poll(async () =>
        (
          await page
            .locator(`.tiptap .proofread-mark[data-suggestion="${id}"]`)
            .allTextContents()
        ).join(""),
      )
      .toBe(wrong);
    await expect(mark).toHaveAttribute("data-reads", right);
  }
  // Pointing and clicking.
  const wief = items.filter({ hasText: "wief" });
  const b = (await wief.boundingBox())!;
  await page.mouse.move(b.x + b.width / 3, b.y + b.height / 2);
  await expect(going(page, "wief")).toHaveClass(/pointed/);
  await wief.locator(".proofread-row-main").click();
  await expect(going(page, "wief")).toHaveClass(/current/);
  // Accept one from the text, one from the card.
  await going(page, "toxic").hover();
  await popover(page).getByRole("button", { name: "Accept" }).click();
  await decideRow(wief, "Accept");
  await expect(card(page)).toContainText("of 3");
  await switchSource(page);
  const source = page.locator(".cm-content");
  await expect(source).toContainText("Is my boss toxic.  ");
  await expect(source).not.toContainText("toxic .");
  await expect(source).toContainText("talk about my wife");
  await expect(source).not.toContainText("wife .");
});

test("a plain fix is drawn and made in the visual editor though its paragraph reads differently elsewhere", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  // An entity and a doubled space make the editor hold this paragraph
  // a little differently from how the Markdown reads it, away from "teh".
  await writeMarkdown(page, "Tom &amp; Ann saw teh plan, and the  end came.\n");
  await pageButton(page).click();
  await expect(card(page)).toContainText("1 of 1 suggestions");
  const item = card(page).locator("li", { hasText: "teh" });
  await expect(item).not.toContainText("Can’t be made");
  await expect(going(page, "teh")).toBeVisible();
  const b = (await item.boundingBox())!;
  await page.mouse.move(b.x + b.width / 3, b.y + b.height / 2);
  await expect(going(page, "teh")).toHaveClass(/pointed/);
  await item.locator(".proofread-row-main").click();
  await expect(going(page, "teh")).toHaveClass(/current/);
  await decideRow(item, "Accept");
  await expect(editor(page)).toContainText("Tom & Ann saw the plan, and");
});

test("the current row opens with its kind and icons to accept and reject at its top right, and no reason; others are one line with a dot", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  const rows = card(page).locator("li");
  const first = rows.nth(0);
  await expect(first).toHaveClass(/current/);
  await expect(first.locator(".proofread-kindline")).toHaveText("Spelling");
  // No reason: a proofread doesn't ask why, so nothing is said below.
  await expect(first.locator(".proofread-review-why")).toHaveCount(0);
  // Icons with no words, named for screen readers, short on hover.
  const accept = first.getByRole("button", { name: /^Accept:/ });
  const reject = first.getByRole("button", { name: /^Reject:/ });
  await expect(accept).toHaveText("");
  await expect(accept).toHaveAttribute("title", "Accept");
  await expect(reject).toHaveText("");
  await expect(reject).toHaveAttribute("title", "Reject");
  // Side by side at the row's top right, Accept first, clear of the
  // kind's line beside them. Measured in one frame: the card slides in.
  const at = await first.evaluate((li) => {
    const box = (el: Element) => el.getBoundingClientRect();
    const row = box(li);
    const [a, r] = [...li.querySelectorAll(".proofread-decide-icon")].map(box);
    const kind = box(li.querySelector(".proofread-kindline")!);
    return {
      top: a.top - row.top,
      right: row.right - r.right,
      apart: r.left - a.right,
      clear: a.left - kind.right,
    };
  });
  expect(at.top).toBeLessThan(8);
  expect(at.right).toBeLessThan(8);
  expect(at.apart).toBeGreaterThanOrEqual(0);
  expect(at.clear).toBeGreaterThanOrEqual(0);
  // Only the changed letters, with the whole change for screen readers.
  await expect(first.locator(".proofread-word del")).toHaveText("ie");
  await expect(first.locator(".proofread-word ins")).toHaveText("ei");
  await expect(first.locator(".sr-only").first()).toHaveText(
    "recieve → receive",
  );
  // The others: a dot whose kind is in its name, no buttons to decide.
  const second = rows.nth(1);
  await expect(second.locator(".proofread-dot")).toHaveAttribute(
    "title",
    "Spelling",
  );
  await expect(
    second.getByRole("button", { name: "Spelling: teh → the" }),
  ).toHaveCount(1);
  await expect(second.getByRole("button", { name: /^Accept:/ })).toHaveCount(0);
  // Clicking it opens it.
  await second.locator(".proofread-row-main").click();
  await expect(second).toHaveClass(/current/);
  await expect(second.getByRole("button", { name: /^Accept:/ })).toHaveCount(1);
  await expect(card(page)).toContainText("2 of 3 suggestions");
});

test("Hide folds the card to a tab that says how many wait; the marks stay, and it opens again by click or key", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await card(page).getByRole("button", { name: "Hide for now" }).click();
  await expect(card(page)).toHaveCount(0);
  const tab = page.getByRole("button", { name: "Show the 3 suggestions" });
  await expect(tab).toBeVisible();
  await expect(tab).toHaveText("3 suggestions");
  await expect.poll(() => drawn(page)).toHaveLength(3);
  // Accepting in the text still counts in the tab.
  await going(page, "teh").hover();
  await popover(page).getByRole("button", { name: "Accept" }).click();
  await expect(
    page.getByRole("button", { name: "Show the 2 suggestions" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Show the 2 suggestions" }).click();
  await expect(card(page)).toContainText("1 of 2 suggestions");
  // From the keyboard: the focus follows to the tab and back.
  await card(page).getByRole("button", { name: "Hide for now" }).focus();
  await page.keyboard.press("Enter");
  const again = page.getByRole("button", { name: "Show the 2 suggestions" });
  await expect(again).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    card(page).locator(".current .proofread-row-main"),
  ).toBeFocused();
});

for (const width of [1300, 1400, 1900])
  test(`the review card sits centred in the room right of the text, inside the view (${width}px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await fakeModel(page);
    await start(page);
    await threeSlips(page);
    await expect(card(page)).toBeVisible();
    // Once it has slid in.
    await expect
      .poll(() =>
        card(page).evaluate((el) => {
          const article = el.closest(".proofread-layer")!.parentElement!;
          const scroller = el.closest(".document-scroll")!;
          const box = el.getBoundingClientRect();
          const text =
            article.getBoundingClientRect().right -
            parseFloat(getComputedStyle(article).paddingRight);
          const edge =
            scroller.getBoundingClientRect().left + scroller.clientWidth;
          // As far from the text as from the edge, and clear of the
          // selection buttons beside the text.
          const left = box.left - text;
          const right = edge - box.right;
          return left >= 46 && Math.abs(left - right) < 8;
        }),
      )
      .toBe(true);
  });

test("in a file opened after another file's proofread has ended, the review card stays beside the text as the file panel is hidden and shown", async ({
  page,
}) => {
  // With the file panel open the writing moves left to make room for the
  // card; with it hidden there is room without that.
  await page.setViewportSize({ width: 1440, height: 860 });
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await card(page).getByRole("button", { name: "Accept all" }).click();
  await item(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(item(page)).toHaveCount(0);
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page
    .getByRole("textbox", { name: "File name", exact: true })
    .fill("Research log");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await editor(page).fill("I recieve teh letter.");
  await pageButton(page).click();
  await expect(card(page)).toContainText("1 of 2 suggestions");
  const beside = () =>
    card(page).evaluate(
      (el) =>
        el.getBoundingClientRect().left >
        document.querySelector(".tiptap")!.getBoundingClientRect().right,
    );
  await expect.poll(beside).toBe(true);
  await page.getByRole("button", { name: "Hide files" }).click();
  await expect.poll(beside).toBe(true);
  await page.getByRole("button", { name: "Show files" }).click();
  await expect(page.getByRole("button", { name: "Hide files" })).toBeVisible();
  // Measured again after the change of size.
  await expect(page.locator(".document-scroll")).toHaveAttribute(
    "data-proofread-room",
    "",
  );
  await expect.poll(beside).toBe(true);
});

test("the review card stays in view while a long page scrolls, its list scrolling inside it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 700 });
  await fakeModel(page);
  await start(page);
  const lines = Array.from(
    { length: 40 },
    (_, i) => `Line ${i + 1} has teh slip in it.`,
  ).join("\n\n");
  await writeMarkdown(page, `${lines}\n`);
  await pageButton(page).click();
  await expect(card(page)).toContainText("1 of 40 suggestions");
  const scroller = page.locator(".document-scroll");
  const inView = async () => {
    const box = (await card(page).boundingBox())!;
    const view = (await scroller.boundingBox())!;
    return (
      box.y >= view.y - 1 && box.y + box.height <= view.y + view.height + 1
    );
  };
  await expect.poll(inView).toBe(true);
  for (const to of [1500, 3000, 600]) {
    await scroller.evaluate((el, to) => el.scrollTo(0, to), to);
    await expect.poll(inView).toBe(true);
  }
  // The list scrolls inside the card; the foot stays.
  const list = card(page).locator(".proofread-review-list");
  expect(
    await list.evaluate((ul) => ul.scrollHeight > ul.clientHeight + 20),
  ).toBe(true);
  await expect(
    card(page).getByRole("button", { name: "Accept all" }),
  ).toBeInViewport();
});

test("only the changed letters are drawn, in the visual editor and the source view", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  const letters = async (root: string) => {
    const id = await page
      .locator(`${root} .proofread-mark[data-original="recieve"]`)
      .first()
      .getAttribute("data-suggestion");
    return {
      gone: page.locator(`${root} .proofread-del[data-suggestion="${id}"]`),
      come: page.locator(`${root} .proofread-ins[data-suggestion="${id}"]`),
    };
  };
  const visual = await letters(".tiptap");
  await expect(visual.gone).toHaveText("ie");
  await expect(visual.come).toHaveText("ei");
  await switchSource(page);
  const source = await letters(".cm-content");
  await expect(source.gone).toHaveText("ie");
  await expect(source.come).toHaveText("ei");
});

test("from the keyboard, the rows are one stop, the arrows go between them, and opening one keeps the focus", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  const current = card(page).locator(".current .proofread-row-main");
  await current.focus();
  await page.keyboard.press("ArrowDown");
  const second = card(page).locator("li").nth(1).locator(".proofread-row-main");
  await expect(second).toBeFocused();
  // Tab comes back to the row the arrows are on.
  await expect(second).toHaveAttribute("tabindex", "0");
  await expect(current).toHaveAttribute("tabindex", "-1");
  await page.keyboard.press("Enter");
  await expect(card(page).locator("li").nth(1)).toHaveClass(/current/);
  await expect(card(page)).toContainText("2 of 3 suggestions");
  await expect(second).toBeFocused();
  // Escape leaves the card for the writing.
  await page.keyboard.press("Escape");
  await expect(editor(page)).toBeFocused();
  await expect(card(page)).toBeVisible();
});

test.describe("with a comment open beside it", () => {
  test.use({ flags: "comments" });

  const lines = (n: number) =>
    Array.from(
      { length: n },
      (_, i) => `Line ${i + 1} has teh slip in it.`,
    ).join("\n\n");
  const tab = (page: Page) =>
    page.getByRole("button", { name: /^Show the \d+ suggestions$/ });
  const opened = (page: Page) =>
    page.locator(".comment-margin > .comment-card:not(.leaving)");
  const anchor = (page: Page, words: string) =>
    page.locator(".tiptap .comment-anchor", { hasText: words });
  /** The review is out of the way: no card and no tab; its marks stay. */
  async function aside(page: Page) {
    await expect(opened(page)).toHaveCount(1);
    await expect(card(page)).toHaveCount(0);
    await expect(tab(page)).toHaveCount(0);
    await expect.poll(() => drawn(page)).not.toHaveLength(0);
  }

  for (const height of [900, 420])
    test(`a comment opened by shortcut, by click, or straight after another keeps the review away until it closes (${height}px)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1400, height });
      await fakeModel(page);
      await start(page);
      await writeMarkdown(page, `${lines(12)}\n`);
      await pageButton(page).click();
      await expect(card(page)).toContainText("1 of 12 suggestions");
      // A new comment, by its shortcut; in the short window, a long one.
      const field = await newComment(page, "Line 1 has");
      await expect(field).toBeFocused();
      await aside(page);
      await field.fill(
        height > 500
          ? "First."
          : Array.from({ length: 30 }, () => "A long thought.").join(" "),
      );
      await field.press("ControlOrMeta+Enter");
      await expect(field).toHaveCount(0);
      // Sent, its card stays open until the writer goes on elsewhere.
      await aside(page);
      await editor(page).locator("p", { hasText: "Line 2 has" }).click();
      await expect(opened(page)).toHaveCount(0);
      await expect(card(page)).toContainText("of 12 suggestions");
      await addComment(page, "Line 3 has", "Third.");
      // An existing one by a click, then straight to another.
      await anchor(page, "Line 1 has").click();
      await aside(page);
      await anchor(page, "Line 3 has").click();
      await expect(
        page.getByRole("article", { name: "Comment: Third." }),
      ).toBeVisible();
      await aside(page);
      await page.keyboard.press("Escape");
      await expect(opened(page)).toHaveCount(0);
      await expect(card(page)).toContainText("of 12 suggestions");
    });

  test("while a comment is open, the popover in the text still accepts and rejects, and the result waits for the comment to close", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1400, height: 700 });
    await fakeModel(page);
    await start(page);
    await writeMarkdown(
      page,
      "I recieve teh letter.\n\nA quiet line to remark on.\n",
    );
    await addComment(page, "quiet line", "Noted.");
    await pageButton(page).click();
    await expect(card(page)).toContainText("1 of 2 suggestions");
    await anchor(page, "quiet line").click();
    await aside(page);
    await going(page, "teh").hover();
    await popover(page).getByRole("button", { name: "Accept" }).click();
    await expect(going(page, "teh")).toHaveCount(0);
    expect(await written(page)).toContain("I recieve the letter.");
    await expect(opened(page)).toHaveCount(1);
    await expect(card(page)).toHaveCount(0);
    await going(page, "recieve").hover();
    await popover(page).getByRole("button", { name: "Reject" }).click();
    await expect(going(page, "recieve")).toHaveCount(0);
    // The review is over; its result doesn't lie over the open comment.
    await expect(opened(page)).toHaveCount(1);
    await expect(item(page)).toHaveCount(0);
    await editor(page).locator("p").first().click();
    await expect(opened(page)).toHaveCount(0);
    await expect(item(page)).toContainText("1 accepted, 1 rejected.");
  });

  test("a review the writer hid comes back hidden once a comment closes", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1400, height: 700 });
    await fakeModel(page);
    await start(page);
    await writeMarkdown(page, `${lines(6)}\n`);
    await pageButton(page).click();
    await expect(card(page)).toContainText("1 of 6 suggestions");
    await card(page).getByRole("button", { name: "Hide for now" }).click();
    await expect(tab(page)).toBeVisible();
    await addComment(page, "Line 1 has", "Noted.");
    await anchor(page, "Line 1 has").click();
    await aside(page);
    await page.keyboard.press("Escape");
    await expect(opened(page)).toHaveCount(0);
    await expect(tab(page)).toBeVisible();
    await expect(card(page)).toHaveCount(0);
  });
});

// Suggestions the visual editor can't make: a formatting fix in a passage
// that holds a comment is left out there (it would pull the comment out of
// the text), and can be made in the Markdown source.
test.describe("with suggestions the visual editor can't make", () => {
  test.use({ flags: "comments" });

  // Two slips, with a comment over part of each one's word (PART): the
  // visual editor can make neither.
  const STUCK =
    "Please read teh old wierd note, and a long stretch of plain words follows before a good day.";
  const comment = (page: Page, words: string) =>
    addComment(page, words, "Noted.");
  /** Writes `markdown` and puts a comment on the stuck paragraph. */
  async function write(page: Page, markdown: string) {
    await writeMarkdown(page, markdown);
    await comment(page, PART);
  }

  test("Open in Markdown source keeps the suggestions of a file typed in the source view with a final line break", async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page);
    // Written in the source view, ending with a line break the visual
    // editor doesn't write.
    await write(page, `${STUCK}\n`);
    await pageButton(page).click();
    await expect(card(page)).toContainText("1 of 2 suggestions");
    await card(page)
      .getByRole("button", { name: "Open in Markdown source" })
      .click();
    const source = page.locator(".cm-content");
    await expect(source).toBeVisible();
    await expect(card(page)).toContainText("1 of 2 suggestions");
    await expect(page.getByText(ENDED)).toHaveCount(0);
    await expect
      .poll(() => drawn(page, ".cm-content"))
      .toEqual(["the", "weird"]);
    await card(page).getByRole("button", { name: "Accept all" }).click();
    await expect(source).toContainText("Please read the old weird note,");
    await expect(item(page)).toContainText("2 accepted.");
  });

  test("when none can be made here, it is said once, the source view is the main action, and Reject all still works", async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page);
    await write(page, `${STUCK}\n`);
    await pageButton(page).click();
    await expect(card(page)).toContainText("1 of 2 suggestions");
    await expect(card(page)).toContainText(
      "None of these can be made in this view.",
    );
    await expect(
      card(page).getByRole("button", { name: "Open in Markdown source" }),
    ).toHaveAttribute("data-variant", "default");
    const items = card(page).locator("li");
    for (const n of [0, 1]) await expect(items.nth(n)).toHaveClass(/blk/);
    await expect(items.nth(0)).toContainText("Only in the Markdown source");
    await expect.poll(() => drawn(page, ".tiptap")).toHaveLength(0);
    // Accept all would only close the review: it isn't offered.
    await expect(
      card(page).getByRole("button", { name: "Accept all" }),
    ).toHaveCount(0);
    // The current one's Accept says it can't be used here, plainly.
    await expect(
      card(page).getByRole("button", { name: /^Accept:/ }),
    ).toHaveCSS("opacity", "0.45");
    await card(page).getByRole("button", { name: "Reject all" }).click();
    await expect(item(page)).toContainText(
      "2 rejected. Your text wasn’t changed.",
    );
  });

  test("when some can't be made here, the foot says so, their dots are hollow, and the source view opens with the review", async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page);
    // Ending with a line break, which the visual editor doesn't write: the
    // source view goes on with the same proofread all the same.
    await write(page, `${STUCK}\n\nThe teh day.\n\nA wierd day.\n`);
    await pageButton(page).click();
    await expect(card(page)).toContainText("1 of 4 suggestions");
    await expect(card(page)).toContainText(
      "2 can only be made in the Markdown source.",
    );
    const items = card(page).locator("li");
    for (const n of [0, 1]) await expect(items.nth(n)).toHaveClass(/blk/);
    for (const n of [2, 3]) await expect(items.nth(n)).not.toHaveClass(/blk/);
    await expect.poll(() => drawn(page, ".tiptap")).toHaveLength(2);
    await expect(
      card(page).getByRole("button", { name: "Accept all" }),
    ).toHaveCount(1);
    await card(page).getByRole("button", { name: "Open", exact: true }).click();
    const source = page.locator(".cm-content");
    await expect(source).toBeVisible();
    // The review is there, with its marks, and every one can be made.
    await expect(card(page)).toContainText("1 of 4 suggestions");
    await expect(card(page).locator("li.blk")).toHaveCount(0);
    await expect
      .poll(() => drawn(page, ".cm-content"))
      .toEqual(["the", "weird", "the", "weird"]);
    await card(page).getByRole("button", { name: "Accept all" }).click();
    await expect(source).toContainText("Please read the old weird note,");
    await expect(source).toContainText("A weird day.");
  });

  test("Accept all with some that can't be made here makes the others and counts the rest", async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page);
    await write(page, `${STUCK}\n\nThe teh day.\n\nA wierd day.\n`);
    await pageButton(page).click();
    await expect(card(page)).toContainText("1 of 4 suggestions");
    await card(page).getByRole("button", { name: "Accept all" }).click();
    await expect(item(page)).toContainText(
      "2 accepted. 2 suggestions couldn’t be placed exactly in your text, so they weren’t made.",
    );
    await expect(editor(page)).toContainText("Please read teh old wierd note,");
    await expect(editor(page)).toContainText("The the day.");
    await expect(editor(page)).toContainText("A weird day.");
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
    await write(page, `${filler}\n\n${STUCK}\n`);
    await pageButton(page).click();
    await expect(card(page)).toContainText(
      "None of these can be made in this view.",
    );
    // From the top of the page, far from that paragraph.
    await page.locator(".document-scroll").evaluate((el) => el.scrollTo(0, 0));
    const paragraph = editor(page).locator("p", { hasText: "good day" });
    await expect(paragraph).not.toBeInViewport();
    await card(page).locator(".proofread-row-main").first().click();
    await expect(paragraph).toBeInViewport();
    await expect(paragraph).toHaveClass(/proofread-flash/);
  });

  test("the note about what can't be made follows the text as the writer edits", async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page);
    await writeMarkdown(page, `${STUCK}\n\nA last line.\n`);
    await pageButton(page).click();
    await expect(card(page)).toContainText("1 of 2 suggestions");
    await expect(card(page)).not.toContainText("can’t be made");
    // A comment comes onto the passage, and the writer goes on typing
    // elsewhere: once they pause, the card says what can't be made now.
    await comment(page, PART);
    await editor(page).locator("p", { hasText: "A last line." }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" More.");
    await expect(card(page)).toContainText(
      "None of these can be made in this view.",
    );
    // Each says so to a screen reader, on the row and on its Accept.
    const first = card(page).locator("li").first();
    await expect(first.locator(".sr-only").last()).toHaveText(
      ": Can’t be made in the visual editor here. Accept it in the Markdown source view.",
    );
    await expect(
      first.getByRole("button", {
        name: /^Accept: .*\(can’t be made in this view\)$/,
      }),
    ).toHaveCount(1);
  });

  test("a suggestion that can't be made here says why, in text to read or copy that stays on the device", async ({
    page,
    browserName,
    context,
  }) => {
    await fakeModel(page);
    await start(page);
    await write(page, `${STUCK}\n`);
    await pageButton(page).click();
    await expect(card(page)).toContainText(
      "None of these can be made in this view.",
    );
    const why = card(page).locator("li").getByRole("button", { name: "Why?" });
    await why.click();
    await expect(why).toHaveAttribute("aria-expanded", "true");
    const box = card(page).locator(".proofread-review-explain pre");
    await expect(box).toContainText("teh → the");
    await expect(box).toContainText(
      "Its words don't all have the same formatting, link or comment.",
    );
    await expect(card(page)).toContainText("This stays on your device.");
    // Copying needs the clipboard, which only Chromium lets a test grant.
    if (browserName === "chromium") {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await card(page).getByRole("button", { name: "Copy" }).click();
      await expect(
        card(page).getByRole("button", { name: "Copied" }),
      ).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        await box.innerText(),
      );
    }
    // The foot's own "Why?" gives every one, in place of the row's. With
    // the mouse, the focus stays where it was.
    const footWhy = card(page)
      .locator(".proofread-review-foot")
      .getByRole("button", { name: "Why?" });
    await footWhy.click();
    await expect(why).toHaveAttribute("aria-expanded", "false");
    await expect(card(page).locator(".proofread-review-explain")).toHaveCount(
      1,
    );
    await expect(
      card(page).locator(".proofread-review-explain pre"),
    ).toContainText("wierd → weird");
    await expect(
      card(page).locator(".proofread-review-explain pre"),
    ).not.toBeFocused();
    // From the keyboard it opens with its text focused; Escape closes it and
    // goes back to the "Why?" that opened it.
    await footWhy.click();
    await expect(card(page).locator(".proofread-review-explain")).toHaveCount(
      0,
    );
    await footWhy.focus();
    await page.keyboard.press("Enter");
    await expect(
      card(page).locator(".proofread-review-explain pre"),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(card(page).locator(".proofread-review-explain")).toHaveCount(
      0,
    );
    await expect(
      card(page)
        .locator(".proofread-review-foot")
        .getByRole("button", { name: "Why?" }),
    ).toBeFocused();
  });

  test("the note goes again once the comment that kept the fixes out is deleted", async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page);
    await write(page, `${STUCK}\n\nA last line.\n`);
    await pageButton(page).click();
    await expect(card(page)).toContainText(
      "None of these can be made in this view.",
    );
    // Opened, it keeps the review away while the writer deletes it.
    await page.locator(".tiptap .comment-anchor").click();
    const note = page.getByRole("article", { name: "Comment: Noted." });
    await note
      .getByRole("button", { name: "More actions", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await note.getByRole("button", { name: "Delete" }).click();
    await expect(note).toHaveCount(0);
    // The writer goes on typing elsewhere; once they pause, the card sees it.
    await editor(page).locator("p", { hasText: "A last line." }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" More.");
    await expect(card(page)).not.toContainText(
      "None of these can be made in this view.",
    );
    await expect(card(page)).not.toContainText("can’t be made");
    await expect.poll(() => drawn(page, ".tiptap")).toHaveLength(2);
  });

  test("Accept all with one that can't be made here says so in the singular", async ({
    page,
  }) => {
    await fakeModel(page);
    await start(page);
    await write(
      page,
      // Only "teh" has a slip; the comment covers part of "wise" too.
      "Please read teh old wise note, and a long stretch of plain words follows before a good day.\n\nThe teh day.\n",
    );
    await pageButton(page).click();
    await expect(card(page)).toContainText("1 of 2 suggestions");
    await card(page).getByRole("button", { name: "Accept all" }).click();
    await expect(item(page)).toContainText(
      "1 accepted. 1 suggestion couldn’t be placed exactly in your text, so it wasn’t made.",
    );
  });
});

test("a plain fix in a paragraph with a stray `*` is drawn and made in the visual editor", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  // The editor shows the `*` as a character and writes it escaped.
  await writeMarkdown(page, "Our plan*s are set and teh plan holds.\n");
  await pageButton(page).click();
  await expect(card(page)).toContainText("1 of 1 suggestions");
  await expect(card(page).locator("li.blk")).toHaveCount(0);
  await expect(going(page, "teh")).toBeVisible();
  await decideRow(entry(page, "teh"), "Accept");
  await expect(editor(page)).toHaveText(
    "Our plan*s are set and the plan holds.",
  );
});

/** How many suggestions are drawn in `root`, each counted once however
 *  many pieces it is drawn in. */
const shown = (page: Page, root = ".tiptap, .cm-content") =>
  page.evaluate(
    (root) =>
      new Set(
        [
          ...document.querySelectorAll<HTMLElement>(
            `:is(${root}) [data-suggestion]`,
          ),
        ].map((el) => el.dataset.suggestion),
      ).size,
    root,
  );

/** The text of the open file, once it is saved. */
async function saved(page: Page, markdown: string) {
  await expect
    .poll(async () =>
      (await savedWorkspace(page))?.docs.map((d: any) => d.markdown),
    )
    .toContain(markdown);
}

// Waiting suggestions are kept on the device and come back after a
// reload, each only onto its very line. Nothing is sent again.

/** What is kept for the one file with suggestions: their count. */
const keptCount = async (page: Page) =>
  (await kept(page)).map((r) => r.suggestions?.length);

test("waiting suggestions come back after a reload and a resize, and nothing is sent again", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await decideRow(entry(page, "recieve"), "Reject");
  await expect(card(page)).toContainText("2 suggestions");
  await saved(page, "I recieve teh letter.\n\nA wierd day.");
  await expect.poll(() => keptCount(page)).toEqual([2]);
  // The key is never kept with them, nor the text beyond their lines.
  expect(JSON.stringify(await kept(page))).not.toContain(KEY);

  await page.reload();
  await expect(card(page)).toContainText("2 suggestions");
  await expect(going(page, "teh")).toBeVisible();
  await expect(going(page, "wierd")).toBeVisible();
  await expect(going(page, "recieve")).toHaveCount(0);
  expect(await written(page)).toBe(ORIGINAL);

  // A resize draws the same suggestions again.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(going(page, "teh")).toBeVisible();
  await page.setViewportSize(size);
  await expect(card(page)).toContainText("2 suggestions");

  await card(page).getByRole("button", { name: "Accept all" }).click();
  await expect(editor(page)).toHaveText("I recieve the letter.A weird day.");
  // The last one decided: nothing is kept any more.
  await expect.poll(() => kept(page)).toEqual([]);
  await page.reload();
  await expect(editor(page)).toHaveText("I recieve the letter.A weird day.");
  await expect(card(page)).toHaveCount(0);
  expect(model.asked).toHaveLength(1);
});

test("a switch of view, leaving the file and a reload keep the suggestions of a file in another form", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  // "=====" under a title, which the visual editor writes as "# Title":
  // another text, the same paragraph.
  await openFile(page, SETEXT);
  await pageButton(page).click();
  await expect(item(page)).toContainText("1 suggestion");
  await toSource(page);
  await expect.poll(() => drawn(page, ".cm-content")).toEqual(["the"]);
  await expect(page.getByText(ENDED)).toHaveCount(0);
  await toVisual(page);
  await expect.poll(() => drawn(page)).toEqual(["the"]);
  // Another file, and back.
  await page.getByRole("button", { name: "Untitled", exact: true }).click();
  await expect(going(page, "teh")).toHaveCount(0);
  await page.getByRole("button", { name: "Letter", exact: true }).click();
  await expect.poll(() => drawn(page)).toEqual(["the"]);
  await expect.poll(() => keptCount(page)).toEqual([1]);
  await page.reload();
  await expect.poll(() => drawn(page)).toEqual(["the"]);
  await expect(page.getByText(ENDED)).toHaveCount(0);
  await item(page).getByRole("button", { name: "Accept all" }).click();
  await expect(editor(page).locator("p")).toHaveText(
    "Some text with the typo.",
  );
});

test("text changed between reloads: a suggestion whose line changed is dropped, and a line says so", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await saved(page, "I recieve teh letter.\n\nA wierd day.");
  await expect.poll(() => keptCount(page)).toEqual([3]);
  // The second paragraph changed while Faden wasn't looking (another tab,
  // the file changed elsewhere): its line in the record no longer is.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("faden-proofreads");
        open.onsuccess = () => {
          const tx = open.result.transaction("proofreads", "readwrite");
          const store = tx.objectStore("proofreads");
          const all = store.openCursor();
          all.onsuccess = () => {
            const cursor = all.result!;
            const record = cursor.value;
            record.lines = record.lines.map((l: string) =>
              l === "A wierd day." ? "A wierd day, once." : l,
            );
            cursor.update(record);
          };
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
  await expect(card(page)).toContainText("2 suggestions");
  await expect(card(page)).toContainText(
    "1 suggestion was dropped because its text changed.",
  );
  await expect(going(page, "wierd")).toHaveCount(0);
  await expect(going(page, "teh")).toBeVisible();
  await expect.poll(() => keptCount(page)).toEqual([2]);
  expect(model.asked).toHaveLength(1);
});

test("a proofread running at a reload is gone, and nothing is sent again", async ({
  page,
}) => {
  const model = await fakeModel(page);
  await start(page);
  await editor(page).fill("I recieve teh letter.");
  model.never(() => true);
  await pageButton(page).click();
  await expect(item(page)).toHaveText("Proofreading");
  await page.reload();
  await expect(editor(page)).toHaveText("I recieve teh letter.");
  await expect(item(page)).toHaveCount(0);
  await expect(card(page)).toHaveCount(0);
  expect(await kept(page)).toEqual([]);
  expect(model.asked).toHaveLength(1);
});

test("deleting a file deletes its kept suggestions", async ({ page }) => {
  await fakeModel(page);
  await start(page);
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.getByRole("textbox", { name: "File name" }).fill("Second");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Second");
  await threeSlips(page);
  await expect.poll(() => keptCount(page)).toEqual([3]);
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

// --- Notes that go by themselves, and an accept that waits ---

test("a note that only reports an outcome goes by itself, one with Undo a little later, not while pointed at; a failure stays", async ({
  page,
}) => {
  await page.clock.install();
  const model = await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await expect(card(page)).toContainText("1 of 3 suggestions");
  await card(page).getByRole("button", { name: "Reject all" }).click();
  await expect(item(page)).toContainText("3 rejected.");
  // While the pointer is over it, it stays.
  await item(page).hover();
  await page.clock.fastForward(10_000);
  await expect(item(page)).toContainText("3 rejected.");
  // Away from it, it goes after a few seconds.
  await page.mouse.move(0, 0);
  await page.clock.fastForward(4_000);
  await expect(item(page)).toContainText("3 rejected.");
  await page.clock.fastForward(4_000);
  await expect(item(page)).toHaveCount(0);

  // After Accept all, the note with Undo stays longer, then goes; the
  // editor's Undo still takes the edits back.
  await pageButton(page).click();
  await expect(card(page)).toContainText("1 of 3 suggestions");
  await card(page).getByRole("button", { name: "Accept all" }).click();
  await expect(item(page)).toHaveText("3 accepted. Undo");
  await page.clock.fastForward(7_000);
  await expect(item(page)).toHaveText("3 accepted. Undo");
  await page.clock.fastForward(4_000);
  await expect(item(page)).toHaveCount(0);
  await expect(editor(page)).toHaveText("I receive the letter.A weird day.");
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor(page)).toHaveText("I recieve teh letter.A wierd day.");

  // A failure stays until closed.
  model.fail(402);
  await pageButton(page).click();
  await expect(item(page)).toContainText(
    "The OpenRouter account is out of credit.",
  );
  await page.clock.fastForward(30_000);
  await expect(item(page)).toContainText(
    "The OpenRouter account is out of credit.",
  );
});

test("an accept that waits for the editor says it is applying, then makes the edits", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await expect(card(page)).toContainText("1 of 3 suggestions");
  // The editor in the middle of composing a character: no edit can go in.
  await page.evaluate(() => {
    const view = (document.querySelector(".tiptap") as any).editor.view;
    (window as any).composing = true;
    Object.defineProperty(view, "composing", {
      configurable: true,
      get: () => (window as any).composing,
    });
  });
  const acceptAll = card(page).getByRole("button", { name: "Accept all" });
  await acceptAll.click();
  await expect(card(page)).toContainText("Applying…");
  await expect(acceptAll).toHaveAttribute("aria-disabled", "true");
  expect(await written(page)).toBe("I recieve teh letter.A wierd day.");
  // Composing ends: the edits are made.
  await page.evaluate(() => ((window as any).composing = false));
  await expect(item(page)).toContainText("3 accepted.");
  await expect(editor(page)).toContainText("I receive the letter.");
});

test("a note closed by hand goes with a short transition, and with reduced motion at once", async ({
  page,
}) => {
  await fakeModel(page);
  await start(page);
  await threeSlips(page);
  await card(page).getByRole("button", { name: "Reject all" }).click();
  await expect(item(page)).toContainText("3 rejected.");
  await item(page).getByRole("button", { name: "Dismiss" }).click();
  // A copy leaves the way notes come in, hidden from screen readers, then
  // it is gone too.
  const leaving = page.locator(".proofread-item.leaving");
  await expect(leaving).toHaveCount(1);
  await expect(leaving).toHaveAttribute("aria-hidden", "true");
  await expect(item(page)).toHaveCount(0);
  await expect(leaving).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await pageButton(page).click();
  await card(page).getByRole("button", { name: "Reject all" }).click();
  await expect(item(page)).toContainText("3 rejected.");
  await item(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(item(page)).toHaveCount(0);
  expect(await leaving.count()).toBe(0);
});

// --- Failures whose way out is another model ---

for (const [what, content, finish, said] of [
  [
    "a reply that can't be read",
    "Sure! Here are the fixes:",
    "stop",
    "The reply couldn’t be read.",
  ],
  [
    "a reply still cut off",
    '{"fixes":[{"n":1,"text":"I rec',
    "length",
    "Part of this text is too long to proofread in one go.",
  ],
] as const)
  test(`${what} offers Settings → AI, not Try again`, async ({ page }) => {
    await fakeModel(page);
    await start(page);
    // Every answer from now on, whatever is asked.
    await page.route(
      "https://openrouter.ai/api/v1/chat/completions",
      (route) =>
        route.request().method() === "OPTIONS"
          ? route.fallback()
          : route.fulfill({
              status: 200,
              headers: { "Access-Control-Allow-Origin": "*" },
              contentType: "application/json",
              body: JSON.stringify({
                model: "fake",
                choices: [{ message: { content }, finish_reason: finish }],
              }),
            }),
    );
    await editor(page).fill("I recieve teh letter.");
    await pageButton(page).click();
    await expect(item(page)).toContainText(said);
    await expect(
      item(page).getByRole("button", { name: "Settings → AI" }),
    ).toBeVisible();
    await expect(
      item(page).getByRole("button", { name: "Try again" }),
    ).toHaveCount(0);
    await item(page).getByRole("button", { name: "Settings → AI" }).click();
    await expect(
      page
        .getByRole("dialog", { name: "Settings" })
        .getByRole("heading", { name: "AI functionality" }),
    ).toBeVisible();
  });

test.describe("proofreading in a Scroll", () => {
  const scroll = (page: Page) => page.locator(".scroll-editor .tiptap");

  /** Imports a folder "Novel" of three files, all with a slip or two, and
   *  opens it as a Scroll. */
  async function openNovel(page: Page) {
    const root = await mkdtemp(path.join(os.tmpdir(), "faden-proofread-"));
    const folder = path.join(root, "Novel");
    await mkdir(folder, { recursive: true });
    const files: Record<string, string> = {
      "Beginning.md": "I recieve teh letter.\n",
      "Middle.md": "# Storm\n\nA wierd day for teh rain.\n",
      "Ending.md": "Dawn came to teh adress.\n",
    };
    for (const [name, text] of Object.entries(files))
      await writeFile(path.join(folder, name), text);
    await page.locator("input[webkitdirectory]").setInputFiles(folder);
    // Read before the folder goes.
    await expect(
      page.getByRole("button", { name: "Ending", exact: true }),
    ).toBeVisible();
    await rm(root, { recursive: true, force: true });
    await page.getByRole("button", { name: "Folder actions: Novel" }).click();
    await page.getByRole("menuitemcheckbox", { name: /^Scroll/ }).click();
    await page.keyboard.press("Escape");
    await page
      .locator(".folder-name", {
        has: page.locator("span", { hasText: /^Novel$/ }),
      })
      .click();
    await expect(page.locator(".scroll-editor .scroll-title")).toHaveCount(3);
  }
  /** Each Novel file's Markdown as stored. */
  async function storedNovel(page: Page) {
    const w = await savedWorkspace(page);
    return Object.fromEntries(
      w.docs
        .filter((d: any) => d.folder === "Novel")
        .map((d: any) => [d.title, d.markdown]),
    );
  }
  /** Puts the caret in the Scroll's text, at the start of `words`, or
   *  selects from there (less `back` positions) to the end of `to`. */
  async function caretAt(page: Page, words: string, to?: string, back = 0) {
    await page.evaluate(
      ([words, to, back]) => {
        const ed = (document.querySelector(".scroll-editor .tiptap") as any)
          .editor;
        const find = (text: string) => {
          let at = -1;
          ed.state.doc.descendants((node: any, pos: number) => {
            if (at >= 0 || !node.isText) return;
            const i = node.text.indexOf(text);
            if (i >= 0) at = pos + i;
          });
          if (at < 0) throw new Error(`“${text}” is not in the Scroll`);
          return at;
        };
        ed.commands.focus();
        ed.commands.setTextSelection(
          to
            ? { from: find(words) - back, to: find(to) + to.length }
            : find(words),
        );
      },
      [words, to ?? null, back] as const,
    );
  }

  test("a selection in one file is proofread there, and its edits stay in that file; the whole page isn't offered", async ({
    page,
  }) => {
    const model = await fakeModel(page);
    await start(page, { edits: "auto" });
    await openNovel(page);
    // No proofread of the whole Scroll.
    await caretAt(page, "A wierd");
    await expect(page.getByRole("button", { name: /^Proofread/ })).toHaveCount(
      0,
    );

    await caretAt(page, "A wierd day", "rain.");
    const button = selectionButton(page);
    await expect(button).toBeVisible();
    await expect(button).not.toHaveAttribute("aria-disabled");
    await button.click();
    // Only the selection was sent.
    await expect
      .poll(() => model.asked)
      .toEqual([["A wierd day for teh rain."]]);
    await expect(item(page)).toContainText("2 edits made");
    await expect(scroll(page)).toContainText("A weird day for the rain.");
    // The same slip in the other files stays, on the page and stored
    // (the Scroll writes the file it saves without a last line break).
    await expect(scroll(page)).toContainText("I recieve teh letter.");
    await expect(scroll(page)).toContainText("Dawn came to teh adress.");
    await expect
      .poll(() => storedNovel(page))
      .toEqual({
        Beginning: "I recieve teh letter.\n",
        Middle: "# Storm\n\nA weird day for the rain.",
        Ending: "Dawn came to teh adress.\n",
      });
    // Undo takes it back, in that file only.
    await item(page).getByRole("button", { name: "Undo" }).click();
    await expect(scroll(page)).toContainText("A wierd day for teh rain.");
    await expect
      .poll(async () => (await storedNovel(page)).Middle)
      .toBe("# Storm\n\nA wierd day for teh rain.");
  });

  test("a selection's suggestions show in place in its file, and Accept all makes them there", async ({
    page,
  }) => {
    const model = await fakeModel(page);
    await start(page);
    await openNovel(page);
    await caretAt(page, "Dawn came", "adress.");
    await selectionButton(page).click();
    await expect(item(page)).toContainText("1 of 2 suggestions");
    expect(model.asked).toEqual([["Dawn came to teh adress."]]);
    // The one under review is drawn in Ending's text, and nothing
    // elsewhere.
    const ending = scroll(page).locator("p", { hasText: "Dawn came" });
    await expect(ending.locator(".proofread-del")).toHaveAttribute(
      "data-original",
      "teh",
    );
    await expect(scroll(page).locator(".proofread-del")).toHaveCount(1);
    await item(page).getByRole("button", { name: "Accept all" }).click();
    await expect(item(page)).toContainText("2 accepted.");
    await expect(scroll(page)).toContainText("Dawn came to the address.");
    await expect(scroll(page)).toContainText("I recieve teh letter.");
    await expect(scroll(page)).toContainText("A wierd day for teh rain.");
    await expect
      .poll(async () => (await storedNovel(page)).Ending)
      .toBe("Dawn came to the address.");
  });

  test("a selection across files, or into a file's name, is refused with a note, as comments refuse it", async ({
    page,
  }) => {
    const model = await fakeModel(page);
    await start(page, { edits: "auto" });
    await openNovel(page);
    const button = selectionButton(page);
    const refused = async () => {
      await expect(button).toBeVisible();
      await expect(button).toHaveAttribute("aria-disabled", "true");
      await expect(button).toHaveAttribute("title", "Across files");
      await expect(button).toHaveAttribute(
        "aria-description",
        "That reaches across files. Select within one file to proofread.",
      );
      // A press does nothing.
      await button.click({ force: true });
    };
    // From one file into the next.
    await caretAt(page, "teh letter", "Dawn");
    await refused();
    // From a file's name into its text.
    await caretAt(page, "Storm", "Storm", 2);
    await refused();
    expect(model.asked).toEqual([]);
    await expect(item(page)).toHaveCount(0);
  });

  test("the Scroll's Markdown view has no proofreading", async ({ page }) => {
    await fakeModel(page);
    await start(page);
    await openNovel(page);
    await page.getByRole("button", { name: "File menu", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Markdown" }).click();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("textbox", { name: "Markdown source editor" }),
    ).toBeVisible();
    await select(page, "A wierd day");
    await expect(page.locator(".cm-content")).toBeFocused();
    await expect(page.getByRole("button", { name: /^Proofread/ })).toHaveCount(
      0,
    );
  });
});

test.describe("with the stone flag and comments on", () => {
  test.use({ flags: "stone,comments" });

  test("the comments list and proofreading's panel take turns, both switched from the views card", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await fakeModel(page);
    await start(page);
    await editor(page).fill("I recieve teh letter. A quiet morning.");
    await addComment(page, "quiet morning", "Noted.");
    const views = page.getByRole("complementary", { name: "Views" });
    // Comments and Proofreading, in that order, after Focus mode.
    const names = await views
      .getByRole("button")
      .evaluateAll((all) => all.map((b) => b.getAttribute("aria-label")));
    expect(names.slice(-3).map((n) => n?.replace(/ \(.*\)$/, ""))).toEqual([
      "Focus mode",
      "Comments, 1 open",
      "Proofreading",
    ]);
    // The header no longer has the comments button.
    await expect(
      page.locator(".topbar").getByRole("button", { name: /^Comments/ }),
    ).toHaveCount(0);
    await pageButton(page).click();
    await expect(card(page)).toContainText("1 of 2 suggestions");
    const panel = page.getByRole("dialog", { name: "Comments" });
    const proofreading = page.getByRole("region", { name: "Proofreading" });
    await views.getByRole("button", { name: "Comments, 1 open" }).click();
    await expect(panel).toBeVisible();
    await expect(proofreading).toHaveCount(0);
    await views.getByRole("button", { name: "Proofreading" }).click();
    await expect(proofreading).toBeVisible();
    await expect(panel).toHaveCount(0);
  });

  test("at 1440px with a comment's card beside the sheet, proofreading takes the panel's place: the card steps aside while its passage stays marked, the sheet makes room, and no shaded box covers the text", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const model = await fakeModel(page);
    await start(page);
    await editor(page).fill("I recieve teh letter. A quiet morning.");
    await addComment(page, "quiet morning", "Noted.");
    await page.locator(".tiptap .comment-anchor").click();
    const cards = page.getByRole("complementary", { name: "Comments" });
    await expect(cards).toBeVisible();
    const release = model.hold();
    await pageButton(page).click();
    const proofreading = page.getByRole("region", { name: "Proofreading" });
    await expect(proofreading).toBeVisible();
    await expect(cards).toBeHidden();
    await expect
      .poll(() => layout(page))
      .toEqual({ aligned: 0, panelTop: 0, panelClear: true });
    // While it runs, the text lies on the sheet as it is, with no box.
    await expect(page.locator(".proofread-overlay")).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    await expect(page.locator(".proofread-overlay")).toHaveCSS(
      "background-image",
      "none",
    );
    release();
    await expect(card(page)).toContainText("1 of 2 suggestions");
    await expect
      .poll(() => layout(page))
      .toEqual({ aligned: 0, panelTop: 0, panelClear: true });
    await expect(cards).toBeHidden();
    await expect(page.locator(".tiptap .comment-anchor")).toHaveCount(1);
    // Put away, the card comes back.
    await page
      .getByRole("complementary", { name: "Views" })
      .getByRole("button", { name: "Proofreading" })
      .click();
    await expect(proofreading).toHaveCount(0);
    await expect(cards).toBeVisible();
  });
});

for (const width of [390, 320])
  test.describe(`on a phone in the new look, ${width}px wide`, () => {
    test.use({
      viewport: { width, height: 800 },
      hasTouch: true,
      flags: "stone",
    });

    test("the running note, the disabled button, the review card, its suggestions and No slips found are calm, square and 44px to tap", async ({
      page,
    }) => {
      const model = await fakeModel(page);
      await start(page);
      await editor(page).fill("I recieve teh letter.");
      const square = async (button: Locator) => {
        const box = (await button.boundingBox())!;
        expect(Math.round(box.width)).toBe(44);
        expect(Math.round(box.height)).toBe(44);
        await expect(button).toHaveCSS("border-radius", "2px");
      };
      /** Text buttons: 44px to tap, 15px text. */
      const touch = async (button: Locator) => {
        await expect(button).toHaveCSS("height", "44px");
        await expect(button).toHaveCSS("font-size", "15px");
      };

      // While it runs: the selection's button stays, square and dimmed,
      // and the note at the text's edge is its icon until tapped.
      const release = model.hold();
      await select(page, "I recieve teh letter.");
      const add = selectionButton(page);
      await square(add);
      await add.click();
      await expect(add).toHaveAttribute("aria-disabled", "true");
      await expect(add).toHaveCSS("opacity", "0.5");
      await square(add);
      const round = item(page).getByRole("button", { name: "Proofreading" });
      const tile = (await round.boundingBox())!;
      expect([Math.round(tile.width), Math.round(tile.height)]).toEqual([
        44, 44,
      ]);
      await expect(item(page)).toHaveCSS("border-radius", "2px");
      await round.click();
      await expect(item(page)).toHaveText(/Proofreading/);
      await expect(item(page)).toHaveCSS("font-size", "15px");
      await expect(item(page)).toHaveCSS("border-radius", "2px");
      release();

      // The review card: square, its rows and icons 44px to tap, Accept
      // all in ink and Reject all a quiet text button.
      await expect(card(page)).toContainText("1 of 2 suggestions");
      await expect(card(page)).toHaveCSS("border-radius", "2px");
      for (const name of [/^Accept:/, /^Reject:/])
        await square(card(page).getByRole("button", { name }).first());
      const all = card(page).getByRole("button", { name: "Accept all" });
      const none = card(page).getByRole("button", { name: "Reject all" });
      await touch(all);
      await touch(none);
      await expect(none).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      expect(
        await all.evaluate((el) => getComputedStyle(el).backgroundColor),
      ).not.toBe("rgba(0, 0, 0, 0)");
      for (const row of await card(page)
        .locator(".proofread-row:not(.current) .proofread-row-main")
        .all())
        expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await animationsDone(page);
      const inside = (await card(page).boundingBox())!;
      expect(inside.x).toBeGreaterThanOrEqual(0);
      expect(inside.x + inside.width).toBeLessThanOrEqual(width);

      // At a suggestion in the text: Accept in ink, Reject quiet, both
      // 44px to tap.
      await going(page, "teh").click();
      const pop = popover(page);
      await expect(pop).toBeVisible();
      await expect(pop).toHaveCSS("border-radius", "2px");
      for (const name of ["Accept", "Reject"])
        await touch(pop.getByRole("button", { name }));
      await pop.getByRole("button", { name: "Accept" }).click();
      await all.click();
      await expect(card(page)).toHaveCount(0);

      // No slips found: a note in 15px text with its × 44px to tap.
      await pageButton(page).click();
      const note = item(page);
      await expect(note).toHaveText("No slips found.");
      await expect(note).toHaveCSS("font-size", "15px");
      const close = note.getByRole("button");
      const box = (await close.boundingBox())!;
      expect(Math.round(box.width)).toBe(44);
      expect(Math.round(box.height)).toBe(44);
    });

    test("Undo and Try again in a note are 44px tall to tap and stay links to look at", async ({
      page,
    }) => {
      const model = await fakeModel(page);
      await start(page, { edits: "auto" });
      await editor(page).fill("I recieve teh letter.");
      /** The link's look, and where a tap 20px above or below its middle
       *  lands: still on it. */
      const reachable = async (link: Locator) => {
        await expect(link).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await animationsDone(page);
        const box = (await link.boundingBox())!;
        expect(box.height).toBeLessThan(30);
        const hits = await link.evaluate((el, at) => {
          const x = at.x + at.width / 2;
          const y = at.y + at.height / 2;
          return [y - 20, y + 20].map((top) =>
            el.contains(document.elementFromPoint(x, top)),
          );
        }, box);
        expect(hits).toEqual([true, true]);
      };

      await pageButton(page).click();
      await expect(item(page)).toContainText("2 edits made");
      await reachable(item(page).getByRole("button", { name: "Undo" }));

      model.fail(402);
      await item(page).getByRole("button", { name: "Dismiss" }).click();
      await pageButton(page).click();
      await expect(item(page)).toContainText("out of credit");
      await reachable(item(page).getByRole("button", { name: "Try again" }));
    });
  });
