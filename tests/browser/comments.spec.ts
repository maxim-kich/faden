import { test, expect, type Locator, type Page, type Download } from "./test";
import {
  animationsDone,
  backUp,
  holdFrames,
  keys,
  openImport,
  replaceKeys,
  settle,
  switchSource,
  waitForSave,
  inViewsCard,
  viewButton,
} from "./helpers";

// Comments are behind a flag; "with comments turned off", at the end, is
// what writers get.
test.use({ flags: "comments" });

const writing = (page: Page) =>
  page.getByRole("textbox", { name: "Document text" });
const panel = (page: Page) => page.getByRole("dialog", { name: "Comments" });
const margin = (page: Page) =>
  page.getByRole("complementary", { name: "Comments" });
const highlight = (page: Page) => page.locator(".tiptap .comment-anchor");
const mod = process.platform === "darwin" ? "Meta" : "Control";

async function start(page: Page, text: string, address = "/") {
  await page.goto(address);
  await expect(writing(page)).toBeVisible();
  // One paragraph per line (fill would make line breaks in Firefox).
  const [first, ...rest] = text.split("\n");
  await writing(page).fill(first);
  for (const line of rest) {
    await writing(page).press(keys.documentEnd);
    await writing(page).press("Enter");
    await page.keyboard.insertText(line);
  }
}
/** Selects the first occurrence of `words` in the text. */
async function select(page: Page, words: string) {
  await writing(page).click();
  await page.evaluate((words) => {
    // Highlights split the text into several nodes within a paragraph.
    for (const block of document.querySelectorAll(".tiptap p, .tiptap h1")) {
      const nodes: Text[] = [];
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode())
        nodes.push(n as Text);
      const at = nodes
        .map((n) => n.data)
        .join("")
        .indexOf(words);
      if (at < 0) continue;
      const point = (offset: number, end: boolean) => {
        for (const n of nodes) {
          if (offset < n.data.length || (end && offset === n.data.length))
            return [n, offset] as const;
          offset -= n.data.length;
        }
        throw new Error("out of range");
      };
      const range = document.createRange();
      range.setStart(...point(at, false));
      range.setEnd(...point(at + words.length, true));
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    throw new Error(`“${words}” is not in the text`);
  }, words);
  await expect
    .poll(() => page.evaluate(() => getSelection()?.toString()))
    .toBe(words);
  // The editor takes up a page selection a moment later; a shortcut pressed
  // before then would act on the old one.
  await expect.poll(() => editorSelection(page)).toBe(words);
}
/** The text the editor itself has selected. */
function editorSelection(page: Page) {
  return page.evaluate(() => {
    const dom = document.querySelector(".tiptap") as HTMLElement & {
      editor?: {
        state: {
          selection: { from: number; to: number };
          doc: { textBetween(a: number, b: number, s: string): string };
        };
      };
    };
    const state = dom.editor!.state;
    const { from, to } = state.selection;
    return state.doc.textBetween(from, to, "\n");
  });
}
/** Puts the caret at the start or end of the text. The editor takes it up a
 *  moment later; a paste before then would go to the old place. */
async function caretAt(page: Page, end: "documentStart" | "documentEnd") {
  await writing(page).press(keys[end]);
  await expect
    .poll(() =>
      page.evaluate((end) => {
        const dom = document.querySelector(".tiptap") as HTMLElement & {
          editor?: {
            state: {
              selection: { from: number; to: number };
              doc: { content: { size: number } };
            };
          };
        };
        const { selection, doc } = dom.editor!.state;
        const at = end === "documentStart" ? 1 : doc.content.size - 1;
        return selection.from === at && selection.to === at;
      }, end),
    )
    .toBe(true);
}
/** Puts the caret just before `words`. */
async function caretBefore(page: Page, words: string) {
  await select(page, words);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => editorSelection(page)).toBe("");
}
async function comment(page: Page, words: string, note: string) {
  await select(page, words);
  await page.keyboard.press(`${mod}+Alt+KeyM`);
  const field = page.getByRole("textbox", { name: "Comment", exact: true });
  await expect(field).toBeFocused();
  await field.fill(note);
  await field.press(`${mod}+Enter`);
  await expect(field).toHaveCount(0);
}
/** Chooses `item` from a message's ⋯ menu. */
async function fromMenu(
  page: Page,
  scope: Locator,
  item: string,
  label = "More actions",
) {
  await scope.getByRole("button", { name: label, exact: true }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}
/** Presses a confirm button with only the second click of a double-click,
 *  then the second tap of a double-tap (two single clicks in one place on
 *  some phones). Neither may press it (confirmGuard.ts). */
async function pressTwiceIgnored(page: Page, button: Locator) {
  await expect(button).toHaveAttribute("data-confirm");
  await animationsDone(page);
  await button.hover();
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await settle(page);
  await expect(button).toBeVisible();
  await button.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    for (const target of [el.closest(".comment-message")!, el]) {
      target.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerType: "touch",
        }),
      );
      target.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          detail: 1,
          clientX: x + width / 2,
          clientY: y + height / 2,
        }),
      );
    }
  });
  await settle(page);
  await expect(button).toBeVisible();
}
async function downloaded(download: Download) {
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString();
}
async function fileMenu(page: Page, item: string) {
  if (inViewsCard(page, item)) return viewButton(page, item);
  const menu = page.locator(
    '[data-slot="dropdown-menu-content"][data-state="open"]',
  );
  await expect(async () => {
    if (!(await menu.isVisible()))
      await page
        .getByRole("button", { name: "File menu", exact: true })
        .click();
    await menu
      .getByRole("menuitem", { name: new RegExp(`^${item}`) })
      .press("Enter", { timeout: 2000 });
    await expect(menu).toHaveCount(0, { timeout: 2000 });
  }).toPass({ timeout: 15000 });
}

test("a comment on a passage shows beside it, follows edits and reloads, and stays out of the Markdown", async ({
  page,
}) => {
  test.slow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(
    page,
    "The rain came in sideways that night.\nMara counted the boats twice.",
  );
  // No comments: the views card's button says none are open.
  await expect(
    page.getByRole("button", { name: /^Comments/ }),
  ).toHaveAccessibleName("Comments");
  await comment(page, "counted the boats", "Check this — three or four?");
  await expect(highlight(page)).toHaveText("counted the boats");
  await expect(
    margin(page).getByText("Check this — three or four?"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Comments, 1 open" }),
  ).toBeVisible();
  // The card sits level with its passage.
  // Measured once the card has slid into place.
  await animationsDone(page);
  const card = await margin(page).locator(".comment-card").boundingBox();
  const passage = await highlight(page).boundingBox();
  expect(Math.abs(card!.y - passage!.y)).toBeLessThan(12);
  expect(card!.x).toBeGreaterThan(passage!.x + passage!.width);

  // Typing before and inside the passage.
  await caretBefore(page, "The rain");
  await page.keyboard.type("Prologue. ");
  await caretBefore(page, "the boats");
  await page.keyboard.type("all ");
  await expect(highlight(page)).toHaveText("counted all the boats");

  // A card shows only for the passage clicked; clicking elsewhere closes it.
  await expect(margin(page)).toHaveCount(0);
  await highlight(page).click();
  await expect(margin(page).locator(".comment-card.active")).toHaveCount(1);
  await caretBefore(page, "The rain");
  await expect(margin(page)).toHaveCount(0);

  await waitForSave(page);
  await page.reload();
  await expect(highlight(page)).toHaveText("counted all the boats");
  await expect(margin(page)).toHaveCount(0);
  await highlight(page).click();
  await expect(
    margin(page).getByText("Check this — three or four?"),
  ).toBeVisible();

  await fileMenu(page, "Export");
  const dialog = page.getByRole("dialog", { name: "Export" });
  await dialog.getByText("Markdown", { exact: true }).click();
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const markdown = await downloaded(await pending);
  expect(markdown).toBe(
    "Prologue. The rain came in sideways that night.\n\nMara counted all the boats twice.",
  );
});

test("edit, resolve, reopen and delete; resolved comments hide until shown", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page, "First line of the story.\nSecond line, slower.");
  await comment(page, "Second line", "Too slow");
  await comment(page, "First line", "Good start");
  // The panel lists them in text order.
  await page.getByRole("button", { name: "Comments, 2 open" }).click();
  await expect(panel(page).locator(".comment-text")).toHaveText([
    "Good start",
    "Too slow",
  ]);
  await expect(panel(page).locator(".comment-quote")).toHaveText([
    "First line",
    "Second line",
  ]);
  const slow = panel(page).getByRole("article", { name: "Comment: Too slow" });
  await fromMenu(page, slow, "Edit");
  await page.getByRole("textbox", { name: "Edit comment" }).fill("Cut?");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const cut = panel(page).getByRole("article", { name: "Comment: Cut?" });
  await cut.getByRole("button", { name: "Resolve" }).click();
  await expect(cut).toHaveCount(0);
  await expect(panel(page).getByText("1 open")).toBeVisible();
  // A resolved passage loses its highlight.
  const resolvedMark = highlight(page).filter({ hasText: "Second line" });
  // Fully transparent, however the browser writes the color.
  await expect(resolvedMark).toHaveCSS("background-color", /[,/] 0\)$/);
  await panel(page).getByLabel("Show resolved (1)").click();
  await expect(cut).toBeVisible();
  await expect(cut.getByText("Resolved")).toBeVisible();
  await cut.getByRole("button", { name: "Reopen" }).click();
  await expect(panel(page).getByText("2 open")).toBeVisible();
  await fromMenu(page, cut, "Delete");
  await pressTwiceIgnored(page, cut.getByRole("button", { name: "Delete" }));
  await cut.getByRole("button", { name: "Delete" }).click();
  await expect(cut).toHaveCount(0);
  await expect(highlight(page)).toHaveText(["First line"]);
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Comments, 1 open" }),
  ).toBeVisible();

  // Focus mode shows only the writing: the panel goes, the passage loses
  // its mark, and clicking it opens nothing.
  await page.getByRole("button", { name: "Comments, 1 open" }).click();
  await expect(panel(page)).toBeVisible();
  await writing(page).click();
  await page.keyboard.press(`${mod}+Shift+KeyF`);
  const exit = page.getByRole("button", { name: /^Exit focus/ });
  await expect(exit).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  const mark = highlight(page).filter({ hasText: "First line" });
  await expect(mark).toHaveCSS("background-color", /[,/] 0\)$/);
  await mark.click();
  await expect(margin(page)).toHaveCount(0);
  await expect(panel(page)).toHaveCount(0);
  // Leaving it, the panel comes back, and the typing stays in the text.
  await page.keyboard.press("Escape");
  await expect(exit).toHaveCount(0);
  await expect(mark).not.toHaveCSS("background-color", /[,/] 0\)$/);
  await expect(panel(page)).toBeVisible();
  await expect(writing(page)).toBeFocused();
});

test("a panel opened right after focus mode brought version history back keeps its focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page, "First line of the story.");
  await comment(page, "First line", "Good start");
  await viewButton(page, "Version history");
  await expect(page.locator(".history-panel")).toBeVisible();
  await writing(page).click();
  await page.keyboard.press(`${mod}+Shift+KeyF`);
  await expect(page.locator(".history-panel")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".history-panel")).toBeVisible();
  // At once, while the writing may still take back a heading's focus.
  await page.getByRole("button", { name: "Comments, 1 open" }).click();
  await expect(page.locator("#comments-panel-title")).toBeFocused();
  await page.waitForTimeout(1100);
  await expect(page.locator("#comments-panel-title")).toBeFocused();
});

test("a deleted passage leaves its comment orphaned with the quote; undo brings it back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page, "Keep this.\nDelete this sentence entirely.\nKeep that.");
  await comment(page, "this sentence", "Is this needed?");
  await select(page, "Delete this sentence entirely.");
  await page.keyboard.press("Backspace");
  await expect(highlight(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Comments, 1 open" }).click();
  const card = panel(page).getByRole("article", {
    name: "Comment: Is this needed?",
  });
  await expect(card.getByText("Text deleted")).toBeVisible();
  await expect(card.locator(".comment-quote")).toHaveText("this sentence");
  await writing(page).press(`${mod}+z`);
  await expect(highlight(page)).toHaveText("this sentence");
  await expect(card.getByText("Text deleted")).toHaveCount(0);
});

test("comments follow a file through rename and the source view, and go with backups", async ({
  page,
}) => {
  test.slow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page, "A line to discuss later.\nAnother line.");
  await comment(page, "discuss", "Ask an editor");
  const title = page.getByRole("textbox", { name: "Document title" });
  await title.fill("Renamed");
  await title.press("Enter");
  await expect(title).toHaveAttribute("title", "Renamed.md");
  await expect(highlight(page)).toHaveText("discuss");

  // Edited in the Markdown source: text added before the passage.
  await switchSource(page);
  const source = page.locator(".cm-content");
  await expect(source).toBeVisible();
  await source.click();
  await page.keyboard.press(keys.documentStart);
  await page.keyboard.type("# Heading\n\n");
  await switchSource(page);
  await expect(highlight(page)).toHaveText("discuss");

  const backup = JSON.parse(await backUp(page));
  const doc = backup.docs.find((d: { title: string }) => d.title === "Renamed");
  expect(doc.markdown).not.toContain("Ask an editor");
  expect(doc.comments).toEqual([
    expect.objectContaining({
      quote: "discuss",
      text: "Ask an editor",
      anchor: expect.objectContaining({ text: "discuss" }),
    }),
  ]);

  // Deleted, then brought back by restoring the backup.
  await page.getByRole("button", { name: "Comments, 1 open" }).click();
  const card = panel(page).getByRole("article", {
    name: "Comment: Ask an editor",
  });
  await fromMenu(page, card, "Delete");
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(highlight(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Close comments" }).click();
  await page
    .locator("input[type=file]")
    .nth(2)
    .setInputFiles({
      name: "backup.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(backup)),
    });
  await expect(title).toHaveValue("Renamed");
  await expect(highlight(page)).toHaveText("discuss");
  await highlight(page).click();
  await expect(margin(page).getByText("Ask an editor")).toBeVisible();
});

/** "One passage to discuss." with a note on it, typed and then left. */
async function startWithNote(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page, "One passage to discuss.\nAnother line below.");
  await select(page, "passage to discuss");
  await page.getByRole("button", { name: /^Add comment/ }).click();
  const field = page.getByRole("textbox", { name: "Comment", exact: true });
  await field.fill("Is this the right word?");
  await caretBefore(page, "Another");
  await expect(field).toHaveCount(0);
  await expect(highlight(page)).toHaveText("passage to discuss");
}

test("the comment button beside a selection, an empty note that goes when left, and a typed one that stays", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page, "One passage to discuss.\nAnother line below.");
  // No formatting-bar button: the button sits right of the selection.
  await expect(
    page.locator(".formatbar").getByRole("button", { name: /comment/i }),
  ).toHaveCount(0);
  const add = page.getByRole("button", { name: /^Add comment/ });
  await expect(add).toHaveCount(0);
  await select(page, "passage to discuss");
  await expect(add).toBeVisible();
  await animationsDone(page);
  const button = await add.boundingBox();
  const line = await page.locator(".tiptap p").first().boundingBox();
  expect(button!.x).toBeGreaterThan(line!.x + line!.width - 40);
  expect(Math.abs(button!.y - line!.y)).toBeLessThan(24);

  // Opened and left empty: clicking elsewhere drops it, nothing is kept.
  await add.click();
  const field = page.getByRole("textbox", { name: "Comment", exact: true });
  await expect(field).toBeFocused();
  await caretBefore(page, "Another");
  await expect(field).toHaveCount(0);
  await expect(highlight(page)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^Comments/ }),
  ).toHaveAccessibleName("Comments");

  // A note typed and then left is kept.
  await select(page, "passage to discuss");
  await add.click();
  await field.fill("Is this the right word?");
  await caretBefore(page, "Another");
  await expect(field).toHaveCount(0);
  await expect(highlight(page)).toHaveText("passage to discuss");
});

test("a comment's thread: replies, deleted one by one, resolved and reopened", async ({
  page,
}) => {
  await startWithNote(page);
  await highlight(page).click();
  const card = margin(page).getByRole("article", {
    name: "Comment: Is this the right word?",
  });
  // Its actions sit by the time, shown only while the note is hovered (or
  // reached from the keyboard).
  const firstActions = card.locator(
    ".comment-message.first > .comment-toolbar",
  );
  await page.mouse.move(2, 2);
  await expect(firstActions).toHaveCSS("opacity", "0");
  await card.locator(".comment-message.first .comment-text").hover();
  await expect(firstActions).toHaveCSS("opacity", "1");
  await expect(card.locator(".comment-message.first time")).toHaveText(/\d/);
  const reply = card.getByRole("textbox", { name: "Reply", exact: true });
  await reply.fill("Maybe “topic” instead.");
  await reply.press(`${mod}+Enter`);
  await reply.fill("Or leave it.");
  await card.getByRole("button", { name: "Reply", exact: true }).click();
  const replies = card.getByRole("list", { name: "Replies" }).locator("li");
  // A reply left by clicking an empty part of the page is sent, and the
  // box lets go of the focus; a click inside the card is not leaving it.
  await reply.fill("Leaving this here.");
  await card.locator(".comment-text").first().click();
  await expect(reply).toHaveValue("Leaving this here.");
  await page.locator(".document-scroll").click({ position: { x: 8, y: 600 } });
  await expect(replies.locator(".comment-text")).toHaveText([
    "Maybe “topic” instead.",
    "Or leave it.",
    "Leaving this here.",
  ]);
  await expect(reply).not.toBeFocused();
  await expect(reply).toHaveValue("");
  // Replies by the same author don't repeat the name; their time shows in
  // the left column on hover.
  await expect(replies.locator(".comment-byline")).toHaveCount(0);
  const railTime = replies.nth(0).locator(".comment-rail-time");
  await page.mouse.move(2, 2);
  await expect(railTime).toHaveCSS("opacity", "0");
  await replies.nth(0).locator(".comment-text").hover();
  await expect(railTime).toHaveCSS("opacity", "1");
  await fromMenu(
    page,
    replies.nth(2),
    "Delete reply",
    "More actions for this reply",
  );
  await fromMenu(
    page,
    replies.nth(1),
    "Delete reply",
    "More actions for this reply",
  );
  await expect(replies).toHaveCount(1);

  // The margin's room is made by sliding the writing, as version history
  // does, so opening the list is one glide, not a re-wrap.
  const scroller = page.locator(".document-scroll");
  await expect(scroller).toHaveCSS("padding-right", "0px");
  await expect(page.locator("article.document")).not.toHaveCSS(
    "transform",
    "none",
  );

  // Resolving takes the whole thread; replying reopens it.
  await card.getByRole("button", { name: "Resolve" }).click();
  await expect(margin(page)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Comments, all resolved" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Comments, all resolved" }).click();
  await panel(page).getByLabel("Show resolved (1)").click();
  const listed = panel(page).getByRole("article", {
    name: "Comment: Is this the right word?",
  });
  await listed.locator(".comment-text").first().click();
  await listed
    .getByRole("textbox", { name: "Reply", exact: true })
    .fill("Reopening.");
  await listed
    .getByRole("textbox", { name: "Reply", exact: true })
    .press(`${mod}+Enter`);
  await expect(
    page.getByRole("button", { name: "Comments, 1 open" }),
  ).toBeVisible();
  await expect(listed.locator(".comment-reply")).toHaveCount(2);
  await panel(page).getByRole("button", { name: "Close comments" }).click();
  await expect(panel(page)).toHaveCount(0);
});

test("Esc closes an open card, and focus mode shows no comment button and no card", async ({
  page,
}) => {
  await startWithNote(page);
  const add = page.getByRole("button", { name: /^Add comment/ });

  // It slides out, then is gone.
  await highlight(page).click();
  await expect(margin(page)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(margin(page).locator(".comment-card")).toHaveCount(0);
  await expect(margin(page)).toHaveCount(0);

  // Focus mode has no comment button beside a selection, and no card.
  await page.keyboard.press(`${mod}+Shift+KeyF`);
  await expect(page.getByRole("button", { name: /^Exit focus/ })).toBeVisible();
  await select(page, "Another line");
  await expect(add).toHaveCount(0);
  await highlight(page).click();
  await expect(margin(page)).toHaveCount(0);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true });

  const thread = (page: Page) =>
    page.getByRole("dialog", { name: "Comment", exact: true });
  const list = (page: Page) => page.getByRole("dialog", { name: "Comments" });
  const icon = (page: Page) =>
    page.getByRole("button", { name: /^Open comment/ });
  const bar = (page: Page) =>
    thread(page).getByRole("textbox", { name: "Reply", exact: true });
  /** Taps where touch is emulated; clicks where it isn't (there the
   *  fallback applies: the caret lands and the icon still shows). */
  async function tap(
    page: Page,
    target: Locator,
    position?: { x: number; y: number },
  ) {
    const touch = await page.evaluate(
      () => matchMedia("(pointer: coarse)").matches,
    );
    if (touch) await target.tap({ position });
    else await target.click({ position });
    return touch;
  }
  /** A note on a passage, from the comment button below the selection. */
  async function phoneComment(page: Page, words: string, note: string) {
    await select(page, words);
    const add = page.getByRole("button", { name: /^Add comment/ });
    await expect(add).toBeVisible();
    await add.click();
    const dialog = page.getByRole("dialog", { name: "New comment" });
    await expect(dialog).toBeVisible();
    const field = dialog.getByRole("textbox", { name: "Comment" });
    await expect(field).toBeFocused();
    await field.fill(note);
    await dialog.getByRole("button", { name: "Comment" }).click();
    await expect(dialog).toHaveCount(0);
  }
  /** A text box's scroll state: whether it can scroll, and its height. */
  const scrolling = (field: Locator) =>
    field.evaluate((el: HTMLTextAreaElement) => ({
      scrolls: el.scrollHeight > el.clientHeight,
      overflow: getComputedStyle(el).overflowY,
      height: el.offsetHeight,
    }));
  /** No scroll bar while the text fits: the box grows with it, up to its
   *  maximum, and only then scrolls. */
  async function growsWithoutScrolling(field: Locator) {
    await field.fill("");
    const empty = await scrolling(field);
    expect(empty).toMatchObject({ scrolls: false, overflow: "hidden" });
    await field.fill("One line.");
    expect(await scrolling(field)).toEqual(empty);
    await field.fill("One\nTwo\nThree");
    const three = await scrolling(field);
    expect(three).toMatchObject({ scrolls: false, overflow: "hidden" });
    expect(three.height).toBeGreaterThan(empty.height);
    await field.fill(
      Array.from({ length: 40 }, (_, i) => `Line ${i}`).join("\n"),
    );
    expect(await scrolling(field)).toMatchObject({
      scrolls: true,
      overflow: "auto",
    });
    await field.fill("");
  }
  const notTyping = (page: Page) =>
    page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  const writingFocused = (page: Page) =>
    page.evaluate(() => !!document.activeElement?.closest(".tiptap"));

  test("a tap on a passage shows its icon, the icon opens that one thread full screen, and back keeps a draft", async ({
    page,
  }) => {
    await start(
      page,
      "The first sentence. A short paragraph for a small screen, read on the bus.\nAnother line with a second passage in it.",
    );
    // The comment button sits below the selection, away from the system's
    // selection menu, and is a full touch target.
    await select(page, "small screen");
    const add = page.getByRole("button", { name: /^Add comment/ });
    const addBox = (await add.boundingBox())!;
    const line = (await page.locator(".tiptap p").first().boundingBox())!;
    expect(addBox.width).toBeGreaterThanOrEqual(40);
    expect(addBox.y).toBeGreaterThan(line.y + 10);
    expect(addBox.x + addBox.width).toBeGreaterThan(350);

    await phoneComment(page, "small screen", "Fine on phones?");
    // Posting goes back to the text, where you were writing.
    await expect.poll(() => writingFocused(page)).toBe(true);
    await expect(margin(page)).toHaveCount(0);
    await phoneComment(page, "second passage", "And this one?");

    // A tap on the passage, not typing: no panel, no caret, just the icon,
    // level with the passage at the right edge.
    await notTyping(page);
    const passage = highlight(page).filter({ hasText: "small screen" });
    const touch = await tap(page, passage);
    await expect(icon(page)).toBeVisible();
    await expect(icon(page)).toHaveAccessibleName("Open comment (1 message)");
    await expect(panel(page)).toHaveCount(0);
    await expect(thread(page)).toHaveCount(0);
    if (touch) expect(await writingFocused(page)).toBe(false);
    const iconBox = (await icon(page).boundingBox())!;
    const mark = (await passage.boundingBox())!;
    expect(iconBox.width).toBeGreaterThanOrEqual(40);
    expect(iconBox.x + iconBox.width).toBeGreaterThan(370);
    expect(
      Math.abs(iconBox.y + iconBox.height / 2 - (mark.y + mark.height / 2)),
    ).toBeLessThan(14);
    // A tap elsewhere takes it away; another tap brings it back.
    // (An empty part of the page, below the text.)
    await tap(page, page.locator(".document-scroll"), { x: 8, y: 600 });
    await expect(icon(page)).toHaveCount(0);
    await notTyping(page);
    await tap(page, passage);
    await expect(icon(page)).toBeVisible();

    // The icon opens just that thread, over the whole screen.
    await tap(page, icon(page));
    await expect(thread(page)).toBeVisible();
    await animationsDone(page);
    const sheet = (await thread(page).boundingBox())!;
    expect(sheet).toEqual({ x: 0, y: 0, width: 390, height: 800 });
    await expect(thread(page)).toBeFocused();
    await expect(page.locator("#root")).toHaveAttribute("inert", "");
    await expect(thread(page).locator(".comment-sheet-position")).toHaveText(
      "1 of 2",
    );
    await expect(
      thread(page).getByRole("button", { name: "Back to the text" }),
    ).toHaveText("Text");
    // The passage is quoted inside its sentence.
    await expect(thread(page).locator(".comment-context-text")).toHaveText(
      "A short paragraph for a small screen, read on the bus.",
    );
    await expect(thread(page).locator(".comment-context mark")).toHaveText(
      "small screen",
    );
    await expect(thread(page).locator(".comment-text")).toHaveText([
      "Fine on phones?",
    ]);
    // Touch targets: ✓ and ⋯ are 40 px.
    for (const name of ["Resolve", "More actions"]) {
      const box = (await thread(page)
        .getByRole("button", { name, exact: true })
        .boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(40);
      expect(box.height).toBeGreaterThanOrEqual(40);
    }

    // A half-written reply isn't sent by a stray tap, nor by going back:
    // it stays as a draft.
    await bar(page).fill("Half written");
    await tap(page, thread(page).locator(".comment-context-text"));
    await tap(page, thread(page).locator(".comment-text"));
    await expect(thread(page).locator(".comment-reply")).toHaveCount(0);
    await thread(page)
      .getByRole("button", { name: "Back to the text" })
      .click();
    await expect(thread(page)).toHaveCount(0);
    await expect(page.locator("#root")).not.toHaveAttribute("inert");
    // Back in the text, the passage flashes once.
    await expect
      .poll(() => passage.evaluate((el) => getComputedStyle(el).animationName))
      .toBe("comment-flash");
    await expect(icon(page)).toHaveCount(0);
    await notTyping(page);
    await tap(page, passage);
    await tap(page, icon(page));
    await expect(bar(page)).toHaveValue("Half written");
    await bar(page).fill("Sent on purpose.");
    await thread(page).getByRole("button", { name: "Send reply" }).click();
    await expect(
      thread(page).locator(".comment-reply .comment-text"),
    ).toHaveText(["Sent on purpose."]);
    await expect(bar(page)).toHaveValue("");
    await expect(bar(page)).toBeFocused();

    // ↑ ↓ step through the threads in text order.
    await thread(page).getByRole("button", { name: "Next comment" }).click();
    await expect(thread(page).locator(".comment-sheet-position")).toHaveText(
      "2 of 2",
    );
    await expect(
      thread(page).getByRole("button", { name: "Next comment" }),
    ).toBeDisabled();
    await expect(
      thread(page).locator(".comment-message.first .comment-text"),
    ).toHaveText("And this one?");
    await bar(page).fill("A draft on the second");

    // The list, full screen; a thread from it goes back to it.
    await thread(page).getByRole("button", { name: "All comments" }).click();
    await expect(thread(page)).toHaveCount(0);
    await expect(list(page)).toBeVisible();
    const rows = list(page).locator(".comment-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("1 reply");
    await expect(rows.nth(1).locator(".comment-row-draft")).toHaveText("Draft");
    await rows.nth(0).click();
    await expect(thread(page)).toBeVisible();
    await expect(
      thread(page).getByRole("button", { name: "Back to all comments" }),
    ).toHaveText("All");
    // The browser's back goes to the list, then to the text, never away.
    await page.goBack();
    await expect(thread(page)).toHaveCount(0);
    await expect(list(page)).toBeVisible();
    await expect(rows.nth(0)).toBeFocused();
    await page.goBack();
    await expect(list(page)).toHaveCount(0);
    await expect(writing(page)).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/");

    // The same from a thread opened in the text, and Esc steps back too.
    await notTyping(page);
    await tap(page, passage);
    await tap(page, icon(page));
    await expect(thread(page)).toBeVisible();
    await page.goBack();
    await expect(thread(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Comments, 2 open" }).click();
    await expect(list(page)).toBeVisible();
    await rows.nth(1).click();
    await expect(bar(page)).toHaveValue("A draft on the second");
    await page.keyboard.press("Escape");
    await expect(thread(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(list(page)).toHaveCount(0);
    await expect(writing(page)).toBeVisible();

    // "Show in text" goes all the way back to the passage.
    await page.getByRole("button", { name: "Comments, 2 open" }).click();
    await rows.nth(1).click();
    await thread(page).getByRole("button", { name: "Show in text" }).click();
    await expect(thread(page)).toHaveCount(0);
    await expect(list(page)).toHaveCount(0);
    await expect(page.locator("#root")).not.toHaveAttribute("inert");

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow).toBe(false);
  });

  test("sideways, the reply bar stays above the keyboard", async ({ page }) => {
    await start(page, "A passage to answer on a phone.");
    await phoneComment(page, "passage to answer", "Is there room?");
    await notTyping(page);
    await tap(page, highlight(page));
    await tap(page, icon(page));
    await expect(thread(page)).toBeVisible();
    await page.setViewportSize({ width: 750, height: 340 });
    await bar(page).click();
    await page.evaluate(() => {
      const vv = window.visualViewport!;
      Object.defineProperty(vv, "height", {
        configurable: true,
        get: () => 140,
      });
      vv.dispatchEvent(new Event("resize"));
    });
    await expect(thread(page)).toHaveAttribute("data-keyboard", "");
    await expect
      .poll(async () => {
        const box = (await thread(page).locator(".comment-bar").boundingBox())!;
        return Math.round(box.y + box.height);
      })
      .toBeLessThanOrEqual(140);
  });

  test("the reply bar sits right on top of the keyboard, and resolve, reopen and delete work in the thread", async ({
    page,
  }) => {
    await start(page, "A passage to answer on a phone.");
    await phoneComment(page, "passage to answer", "Reply from the keyboard?");
    await notTyping(page);
    await tap(page, highlight(page));
    await tap(page, icon(page));
    await expect(thread(page)).toBeVisible();
    await bar(page).click();
    await expect(bar(page)).toBeFocused();
    await growsWithoutScrolling(bar(page));
    const barBottom = async () => {
      const box = (await thread(page).locator(".comment-bar").boundingBox())!;
      return Math.round(box.y + box.height);
    };
    const sheetTop = async () =>
      Math.round((await thread(page).boundingBox())!.y);
    expect(await barBottom()).toBe(800);
    // The keyboard: the visual viewport shrinks, the layout doesn't, as in
    // phone browsers. (Real keyboards can't be emulated here.)
    const keyboard = (height: number, offsetTop: number) =>
      page.evaluate(
        ([height, offsetTop]) => {
          const vv = window.visualViewport!;
          Object.defineProperty(vv, "height", {
            configurable: true,
            get: () => height,
          });
          Object.defineProperty(vv, "offsetTop", {
            configurable: true,
            get: () => offsetTop,
          });
          vv.dispatchEvent(new Event("resize"));
          vv.dispatchEvent(new Event("scroll"));
        },
        [height, offsetTop],
      );
    await keyboard(460, 0);
    await expect.poll(barBottom).toBe(460);
    expect(await sheetTop()).toBe(0);
    await expect(thread(page)).toHaveAttribute("data-keyboard", "");
    // The browser pans the page to the box: the view follows.
    await keyboard(460, 120);
    await expect.poll(sheetTop).toBe(120);
    await expect.poll(barBottom).toBe(580);
    // The keyboard goes; an offset left behind is ignored.
    await keyboard(800, 40);
    await expect.poll(barBottom).toBe(800);
    expect(await sheetTop()).toBe(0);
    await expect(thread(page)).not.toHaveAttribute("data-keyboard");

    // Resolving keeps the thread open; a reply reopens it.
    await thread(page).getByRole("button", { name: "Resolve" }).click();
    await expect(thread(page).locator(".comment-tag")).toHaveText("Resolved");
    await expect(bar(page)).toHaveAttribute("placeholder", "Reply to reopen…");
    await bar(page).fill("Reopened.");
    await bar(page).press(`${mod}+Enter`);
    await expect(thread(page).locator(".comment-tag")).toHaveCount(0);
    await expect(
      thread(page).getByRole("button", { name: "Resolve" }),
    ).toBeVisible();
    // ⋯ Edit, then Delete thread goes back to the text.
    await fromMenu(
      page,
      thread(page).locator(".comment-message.first"),
      "Edit",
    );
    const edit = thread(page).getByRole("textbox", { name: "Edit comment" });
    await expect(edit).toBeFocused();
    await expect(bar(page)).toHaveCount(0);
    await growsWithoutScrolling(edit);
    await edit.fill("Edited on a phone.");
    await edit.press(`${mod}+Enter`);
    await expect(
      thread(page).locator(".comment-message.first .comment-text"),
    ).toHaveText("Edited on a phone.");
    await fromMenu(
      page,
      thread(page).locator(".comment-message.first"),
      "Delete thread",
    );
    const confirm = thread(page).getByRole("button", {
      name: "Delete",
      exact: true,
    });
    await pressTwiceIgnored(page, confirm);
    await confirm.click();
    await expect(thread(page)).toHaveCount(0);
    await expect(highlight(page)).toHaveCount(0);
    await expect(page.locator("#root")).not.toHaveAttribute("inert");
  });

  test("while a thread is open nothing behind it scrolls, and closing it leaves the text where it was", async ({
    page,
    browserName,
  }) => {
    const lines = Array.from(
      { length: 40 },
      (_, i) => `Line ${i + 1} of a long text to scroll.`,
    );
    lines[20] = "The passage to discuss sits here.";
    await start(page, lines.join("\n"));
    await phoneComment(
      page,
      "passage to discuss",
      "A thread with many replies",
    );
    // The page itself can scroll behind the app, as a phone's page can
    // rubber-band and pan: a drag that reaches it would move it.
    await page.evaluate(() => {
      const tall = document.createElement("div");
      tall.style.height = "3000px";
      document.body.append(tall);
    });
    // Not typing, so nothing scrolls the text to the caret meanwhile.
    await notTyping(page);
    await settle(page);
    const scroller = page.locator(".document-scroll");
    await scroller.evaluate((el) => (el.scrollTop = 400));
    await settle(page);
    const positions = () =>
      page.evaluate(() => ({
        page: Math.round(window.scrollY),
        text: Math.round(document.querySelector(".document-scroll")!.scrollTop),
      }));
    const before = await positions();
    expect(before.page).toBe(0);
    expect(before.text).toBeGreaterThan(300);

    await page.getByRole("button", { name: "Comments, 1 open" }).click();
    await list(page).locator(".comment-row").click();
    await expect(thread(page)).toBeVisible();
    for (let i = 1; i <= 12; i++) {
      await bar(page).fill(
        `Reply number ${i}, long enough to take a few lines on a phone screen.`,
      );
      await bar(page).press(`${mod}+Enter`);
    }
    await expect(thread(page).locator(".comment-reply")).toHaveCount(12);
    await bar(page).blur();
    const body = thread(page).locator(".comment-sheet-body");
    await body.evaluate((el) => (el.scrollTop = el.scrollHeight));

    /** A vertical drag from the middle of `target`, `dy` px down: a touch
     *  move event in every browser (true when it was cancelled), then real
     *  touches where the browser lets a test send them (Chromium). */
    async function drag(target: Locator, dy: number) {
      const box = (await target.boundingBox())!;
      const x = Math.round(box.x + box.width / 2);
      const y = Math.round(box.y + box.height / 2);
      const cancelled = await page.evaluate(
        ({ x, y, dy }) => {
          const el = document.elementFromPoint(x, y)!;
          const at = (clientY: number) =>
            new Touch({ identifier: 7, target: el, clientX: x, clientY });
          const send = (type: string, clientY: number) => {
            let event: Event;
            try {
              event = new TouchEvent(type, {
                touches: type === "touchend" ? [] : [at(clientY)],
                changedTouches: [at(clientY)],
                bubbles: true,
                cancelable: true,
              });
            } catch {
              // No Touch constructor (WebKit on Linux): a plain event
              // carrying the same touch list.
              event = new Event(type, { bubbles: true, cancelable: true });
              const list = type === "touchend" ? [] : [{ clientX: x, clientY }];
              Object.defineProperty(event, "touches", { value: list });
            }
            el.dispatchEvent(event);
            return event.defaultPrevented;
          };
          send("touchstart", y);
          const cancelled = send("touchmove", y + dy);
          send("touchend", y + dy);
          return cancelled;
        },
        { x, y, dy },
      );
      if (browserName === "chromium") {
        const cdp = await page.context().newCDPSession(page);
        const touch = (type: string, at: number) =>
          cdp.send("Input.dispatchTouchEvent", {
            type,
            touchPoints: type === "touchEnd" ? [] : [{ x, y: at }],
          });
        await touch("touchStart", y);
        for (let i = 1; i <= 6; i++) await touch("touchMove", y + (dy * i) / 6);
        await touch("touchEnd", y + dy);
        await cdp.detach();
      }
      return cancelled;
    }
    // The reply box (nothing to scroll in it), the header and the quote:
    // a drag goes nowhere.
    expect(await drag(bar(page), -200)).toBe(true);
    expect(await drag(bar(page), 200)).toBe(true);
    expect(
      await drag(thread(page).locator(".comment-sheet-header"), -200),
    ).toBe(true);
    // The messages at their end: no further, and not the page either; the
    // other way they still scroll.
    const last = thread(page).locator(".comment-reply").last();
    expect(await drag(last, -200)).toBe(true);
    expect(await positions()).toEqual(before);
    expect(await drag(last, 60)).toBe(false);
    if (browserName === "chromium")
      await expect
        .poll(() =>
          body.evaluate(
            (el) => el.scrollTop + el.clientHeight < el.scrollHeight,
          ),
        )
        .toBe(true);
    expect(await positions()).toEqual(before);
    // A long reply scrolls inside its box.
    await bar(page).fill(
      Array.from({ length: 40 }, (_, i) => `L${i}`).join("\n"),
    );
    await bar(page).evaluate((el) => (el.scrollTop = 0));
    expect(await drag(bar(page), -60)).toBe(false);
    await bar(page).fill("");

    // Back to the list, back to the text: the text is where it was.
    await thread(page)
      .getByRole("button", { name: "Back to all comments" })
      .click();
    await list(page).getByRole("button", { name: "Back to the text" }).click();
    await expect(list(page)).toHaveCount(0);
    expect(await positions()).toEqual(before);
    expect(
      await page.evaluate(
        () => document.documentElement.style.overscrollBehavior,
      ),
    ).toBe("");
    // And with nothing open, drags reach the text again.
    expect(await drag(scroller, -100)).toBe(false);
  });

  test("typing takes the icon away; while typing, a tap moves the caret and still shows it", async ({
    page,
  }) => {
    await start(page, "Some words to note and more after them.");
    await phoneComment(page, "words to note", "Typing test");
    // Still typing after posting: a tap on the passage moves the caret.
    await expect.poll(() => writingFocused(page)).toBe(true);
    await tap(page, highlight(page));
    await expect(icon(page)).toBeVisible();
    await expect.poll(() => writingFocused(page)).toBe(true);
    await page.keyboard.press("End");
    await page.keyboard.type(" More.");
    await expect(icon(page)).toHaveCount(0);
    // Without room beside the text, no margin card ever shows.
    await expect(margin(page)).toHaveCount(0);

    // A new note left with the back gesture: kept when something was
    // written, dropped when nothing was.
    const add = page.getByRole("button", { name: /^Add comment/ });
    const fresh = page.getByRole("dialog", { name: "New comment" });
    await select(page, "more after");
    await add.click();
    await growsWithoutScrolling(
      fresh.getByRole("textbox", { name: "Comment" }),
    );
    await fresh.getByRole("textbox", { name: "Comment" }).fill("Kept on back");
    await page.goBack();
    await expect(fresh).toHaveCount(0);
    await expect(highlight(page).filter({ hasText: "more after" })).toHaveCount(
      1,
    );
    await select(page, "them");
    await add.click();
    await expect(fresh).toBeVisible();
    await page.goBack();
    await expect(fresh).toHaveCount(0);
    await expect(highlight(page).filter({ hasText: "them" })).toHaveCount(0);
    await page.getByRole("button", { name: "Comments, 2 open" }).click();
    await expect(
      page
        .getByRole("dialog", { name: "Comments" })
        .locator(".comment-row-text"),
    ).toHaveText(["You Typing test", "You Kept on back"]);
  });
});

test("commenting, resolving and deleting never change the file: no unsaved text, no new version", async ({
  page,
}) => {
  test.slow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(writing(page)).toBeVisible();
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "Edges.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("Half **bold phrase** and *italic run* here."),
    });
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Edges");
  // Each pause below proves nothing follows a moment later: comments note
  // where their passages are 250 ms after a change, and saving is delayed.
  const quiet = () => page.waitForTimeout(800);
  await quiet();
  const backup = async () => {
    const w = JSON.parse(await backUp(page));
    const { markdown, updated, revisions, comments } = w.docs.find(
      (d: { title: string }) => d.title === "Edges",
    );
    return { markdown, updated, revisions: revisions ?? [], comments };
  };
  const before = await backup();
  // Edges inside the bold and the italic text.
  await comment(page, "bold phrase and italic", "Edges inside formatting");
  await quiet();
  const commented = await backup();
  expect(commented.comments).toHaveLength(1);
  await page.getByRole("button", { name: "Comments, 1 open" }).click();
  const card = panel(page).getByRole("article", {
    name: "Comment: Edges inside formatting",
  });
  await card.getByRole("button", { name: "Resolve" }).click();
  await quiet();
  const resolved = await backup();
  await panel(page).getByLabel("Show resolved (1)").click();
  await fromMenu(page, card, "Delete");
  await card.getByRole("button", { name: "Delete" }).click();
  await quiet();
  const deleted = await backup();
  expect(deleted.comments).toEqual([]);
  for (const after of [commented, resolved, deleted]) {
    expect(after.markdown).toBe(before.markdown);
    expect(after.updated).toBe(before.updated);
    expect(after.revisions).toEqual(before.revisions);
  }
  expect(before.markdown).toBe("Half **bold phrase** and *italic run* here.");
});

type Tops = { tops: number[]; leaving: string[] };
/** The vertical positions `selector` takes while `act` runs and for 400 ms
 *  after (an entry or exit is shorter), and its animation at each one while
 *  it is leaving. Read at every frame and whenever the page changes: a busy
 *  page may paint no frame at all between the start and the end of an exit.
 *  `act` waits for what it opens or closes. */
async function topsDuring(
  page: Page,
  selector: string,
  act: () => Promise<void>,
) {
  await page.evaluate((selector) => {
    const tops: number[] = [];
    const leaving: string[] = [];
    let frame = 0;
    const read = () => {
      const el = document.querySelector(selector);
      if (!el) return;
      tops.push(Math.round(el.getBoundingClientRect().top));
      if (el.classList.contains("leaving"))
        leaving.push(getComputedStyle(el).animationName);
    };
    const tick = () => {
      read();
      frame = requestAnimationFrame(tick);
    };
    const changes = new MutationObserver(read);
    changes.observe(document.body, {
      childList: true,
      attributes: true,
      subtree: true,
    });
    tick();
    (window as unknown as { tops(): Tops }).tops = () => {
      cancelAnimationFrame(frame);
      changes.disconnect();
      return { tops, leaving };
    };
  }, selector);
  await act();
  await page.waitForTimeout(400);
  return page.evaluate(() => (window as unknown as { tops(): Tops }).tops());
}

test("the comment card and the comment list come in from the side; find and version history give the writing the focus back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page, "A passage for every panel.");
  const animation = (locator: Locator) =>
    locator.evaluate((el) => getComputedStyle(el).animationName);
  await comment(page, "every panel", "One");
  await expect(margin(page).locator(".comment-card")).toHaveCount(1);
  // The card moves only sideways: from its first frame to its last, in and
  // out, it stays at the height of its passage.
  await writing(page).click();
  await expect(margin(page)).toHaveCount(0);
  const card = margin(page).locator(".comment-card");
  const opening = await topsDuring(
    page,
    ".comment-margin .comment-card",
    async () => {
      await highlight(page).click();
      await expect(card).toBeVisible();
    },
  );
  expect(new Set(opening.tops).size).toBe(1);
  // However few frames a busy machine paints: nothing on the card can
  // move it up or down. It has no transition, and its animations change
  // only its opacity and sideways position.
  expect(
    await card.evaluate((el) => getComputedStyle(el).transitionDuration),
  ).toBe("0s");
  const animated = await card.evaluate((el) =>
    el
      .getAnimations()
      .flatMap((a) =>
        (a.effect as KeyframeEffect)
          .getKeyframes()
          .flatMap((k) => Object.keys(k)),
      ),
  );
  expect(
    animated.filter(
      (p) =>
        ![
          "offset",
          "easing",
          "composite",
          "computedOffset",
          "opacity",
          "translate",
        ].includes(p),
    ),
  ).toEqual([]);
  const closing = await topsDuring(
    page,
    ".comment-margin .comment-card",
    async () => {
      await page.keyboard.press("Escape");
      await expect(margin(page)).toHaveCount(0);
    },
  );
  expect([...new Set(closing.leaving)]).toEqual(["side-out"]);
  expect(new Set(closing.tops).size).toBe(1);
  await expect(margin(page)).toHaveCount(0);
  await highlight(page).click();
  expect(await animation(margin(page).locator(".comment-card"))).toBe(
    "side-in",
  );
  await page.getByRole("button", { name: "Comments, 1 open" }).click();
  expect(await animation(panel(page))).toBe("side-in");
  await page.getByRole("button", { name: "Close comments" }).click();
  await expect(panel(page)).toHaveCount(0);
  await writing(page).click();
  await page.keyboard.press(`${mod}+KeyF`);
  // Find and version history come and go with the sheet beside the views
  // card (panelMotion.ts); closed, the writing has the focus back at once.
  const find = page.locator(".document-find");
  await expect(find).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(writing(page)).toBeFocused();
  await expect(find).toHaveCount(0);
  await page.keyboard.press(`${mod}+Alt+Shift+KeyH`);
  const history = page.getByRole("dialog", { name: "Version history" });
  await expect(history).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".history-panel")).toHaveCount(0);
  await expect(writing(page)).toBeFocused();
  // Esc twice quickly, and reopening while it slides out: the new panel
  // is a working one, with its heading focused.
  await page.keyboard.press(`${mod}+Alt+Shift+KeyH`);
  await expect(history).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press(`${mod}+Alt+Shift+KeyH`);
  await expect(history).toHaveCount(1);
  await expect(page.locator(".history-panel")).toHaveCount(1);
  await expect(
    page.getByRole("heading", { name: "Version history" }),
  ).toBeFocused();
});

test("the comment list keeps the focus when it takes the place of version history", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page, "Someone counted the boats twice.");
  await comment(page, "the boats", "Three or four?");
  await writing(page).click();
  await expect(margin(page)).toHaveCount(0);
  await page.keyboard.press(`${mod}+Alt+Shift+KeyH`);
  await expect(
    page.getByRole("heading", { name: "Version history" }),
  ).toBeFocused();
  // A busy page paints late; the list is open before the next frame.
  const release = await holdFrames(page);
  await page.getByRole("button", { name: "Comments, 1 open" }).click();
  const heading = panel(page).getByRole("heading", { name: "Comments" });
  await expect(heading).toBeFocused();
  await release();
  await settle(page);
  await expect(heading).toBeFocused();
});

test("with the comment list open, selecting other words keeps the focus in the text for the next comment", async ({
  page,
}) => {
  await start(page, "Someone counted the boats twice.");
  await comment(page, "the boats", "Three or four?");
  const list = panel(page);
  await expect(list.locator(".comment-card.active")).toHaveCount(1);
  // A key pressed while the list has the focus, however briefly, never
  // reaches the text.
  const heading = list.getByRole("heading", { name: "Comments" });
  await heading.evaluate((el) =>
    el.addEventListener("focus", () => el.setAttribute("data-took-focus", "")),
  );
  await select(page, "twice");
  await expect(list.locator(".comment-card.active")).toHaveCount(0);
  await settle(page);
  await expect(heading).not.toHaveAttribute("data-took-focus");
  await expect(writing(page)).toBeFocused();
  await comment(page, "Someone", "Who?");
  await expect(list.locator(".comments-list > li")).toHaveCount(2);

  // A comment deleted in the list still leaves the focus there.
  const card = list.locator(".comment-card", { hasText: "Who?" });
  await fromMenu(page, card, "Delete");
  await card
    .getByRole("button", { name: "Delete", exact: true })
    .press("Enter");
  await expect(card).toHaveCount(0);
  await expect(heading).toBeFocused();
});

test("focus mode taken while a note is being written leaves its passage unselected", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page, "Alpha beta gamma.");
  await select(page, "beta");
  await page.keyboard.press(`${mod}+Alt+KeyM`);
  const note = page.getByRole("textbox", { name: "Comment", exact: true });
  await expect(note).toBeFocused();
  await note.pressSequentially("Hm");
  await page.keyboard.press(`${mod}+Shift+KeyF`);
  await expect(note).toHaveCount(0);
  await expect(writing(page)).toBeFocused();
  await page.keyboard.type("Q");
  await expect(writing(page)).toContainText("beta");
});

test("after a note is saved, the text doesn't take the focus back from Reply", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(page, "Mara counted the boats twice.");
  await select(page, "the boats");
  await page.keyboard.press(`${mod}+Alt+KeyM`);
  const note = page.getByRole("textbox", { name: "Comment", exact: true });
  await expect(note).toBeFocused();
  await note.fill("Three or four?");
  // Reply takes the focus the moment it appears, before the next frame.
  const focused = await note.evaluate(async (el: HTMLTextAreaElement) => {
    const find = () =>
      document.querySelector<HTMLTextAreaElement>(
        '.comment-card textarea[aria-label="Reply"]',
      );
    const shown = new Promise<void>((resolve) => {
      const check = () => find() && resolve();
      new MutationObserver(check).observe(document.body, {
        childList: true,
        subtree: true,
      });
      check();
    });
    el.form!.requestSubmit();
    const before = !!document.activeElement?.closest(".tiptap");
    await shown;
    find()!.focus();
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    return { before, after: document.activeElement === find() };
  });
  expect(focused).toEqual({ before: true, after: true });
  await page.keyboard.type("Four.");
  await expect(
    margin(page).getByRole("textbox", { name: "Reply" }),
  ).toHaveValue("Four.");
  await expect(writing(page)).toHaveText("Mara counted the boats twice.");
});

/** The HTML that copying (c) or cutting (x) the selection gives away. */
async function takenHTML(page: Page, key: "c" | "x") {
  await page.evaluate(() => {
    const w = window as unknown as { taken?: string };
    w.taken = undefined;
    for (const type of ["copy", "cut"] as const)
      document.addEventListener(
        type,
        (event) => (w.taken = event.clipboardData!.getData("text/html")),
        { once: true },
      );
  });
  await page.keyboard.press(`ControlOrMeta+${key}`);
  const taken = () =>
    page.evaluate(() => (window as unknown as { taken?: string }).taken);
  await expect.poll(taken).toBeTruthy();
  return (await taken())!;
}

test("copied text carries no comment ids, with comments on or off; a cut passage takes its comment along", async ({
  page,
}) => {
  test.slow();
  await start(page, "Mara counted the boats twice.\nAnother line.");
  await comment(page, "the boats", "Three or four?");
  const marked = page.locator(".tiptap [data-comment-id]");
  for (const flags of ["comments", "-comments"]) {
    // Reloading before the comment is saved leaves without it (the page
    // warns, and Playwright accepts that warning), so wait as a writer would.
    if (flags === "comments")
      await expect(page.locator(".save-indicator")).toHaveText("Saved");
    else await waitForSave(page);
    await page.goto(`/?flags=${flags}`);
    await expect(marked).toHaveText("the boats");
    await expect(highlight(page)).toHaveCount(flags === "comments" ? 1 : 0);

    await select(page, "counted the boats twice");
    const copied = await takenHTML(page, "c");
    expect(copied).toContain("counted the boats twice");
    expect(copied).not.toContain("comment");
    // Pasted, it is a copy without the comment.
    await caretAt(page, "documentEnd");
    await page.keyboard.press("ControlOrMeta+v");
    await expect(page.locator(".tiptap p").last()).toContainText(
      "counted the boats twice",
    );
    await expect(marked).toHaveCount(1);

    // Cut and pasted, the passage keeps its comment.
    await select(page, "the boats");
    expect(await takenHTML(page, "x")).toContain("data-comment-id");
    await expect(marked).toHaveCount(0);
    await caretAt(page, "documentStart");
    await page.keyboard.press("ControlOrMeta+v");
    await expect(marked).toHaveText("the boats");
    // Put back, for the next round.
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(marked).toHaveText("the boats");
  }
});

test("the passage's marker isn't the selection's colour, the card lies beside the sheet with an underlined reply, and the list lies where version history does", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await start(
    page,
    "The morning light fell across the table.",
    "/?flags=comments",
  );
  await comment(page, "morning light", "Too plain?");
  await highlight(page).click();
  const card = margin(page).getByRole("article", {
    name: "Comment: Too plain?",
  });
  await expect(card).toHaveCSS("border-radius", "2px");
  const look = () =>
    page.evaluate(() => {
      const box = (el: Element) => el.getBoundingClientRect();
      const mark = document.querySelector(".tiptap .comment-anchor")!;
      const sheet = document.querySelector("article.document")!;
      const card = document.querySelector(".comment-margin > .comment-card")!;
      return {
        mark: getComputedStyle(mark).backgroundColor,
        selection: getComputedStyle(mark, "::selection").backgroundColor,
        // On the desk, clear of the sheet's edge.
        clear: Math.round(box(card).left - box(sheet).right),
      };
    });
  await expect.poll(async () => (await look()).clear).toBe(16);
  const { mark, selection } = await look();
  expect(mark).not.toBe(selection);
  // The reply field is underlined, not boxed.
  const reply = card.getByRole("textbox", { name: "Reply", exact: true });
  await expect(reply).toHaveCSS("border-top-width", "0px");
  await expect(reply).toHaveCSS("border-bottom-width", "1px");
  await reply.fill("Maybe.");
  await expect(
    card.getByRole("button", { name: "Reply", exact: true }),
  ).toHaveCSS("height", "28px");
  await reply.fill("");

  // The list: level with the sheet's top.
  await page.getByRole("button", { name: "Comments, 1 open" }).click();
  await expect(panel(page)).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const top = (selector: string) =>
          Math.round(
            document.querySelector(selector)!.getBoundingClientRect().top,
          );
        return top(".comments-panel") - top("article.document");
      }),
    )
    .toBe(0);
});

test("the comments button lies in the views card with its count, and in the list the open thread takes the sheet's colour while the others step back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 900 });
  await start(
    page,
    "The morning light fell across the table.\nA cup stood by the window.",
    "/?flags=comments",
  );
  await comment(page, "morning light", "Too plain?");
  await comment(page, "by the window", "Which window?");
  await page.keyboard.press("Escape");
  const views = page.getByRole("complementary", { name: "Views" });
  const button = views.getByRole("button", { name: "Comments, 2 open" });
  await expect(button).toBeVisible();
  await expect(button.locator(".views-count")).toHaveText("2");
  await expect(
    page.locator(".topbar").getByRole("button", { name: /^Comments/ }),
  ).toHaveCount(0);
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  const first = panel(page).getByRole("article", {
    name: "Comment: Too plain?",
  });
  const second = panel(page).getByRole("article", {
    name: "Comment: Which window?",
  });
  await first.locator(".comment-text").first().click();
  await expect(first).toHaveClass(/active/);
  await page.mouse.move(2, 2);
  const colors = () =>
    page.evaluate(() => {
      const color = (selector: string) =>
        getComputedStyle(document.querySelector(selector)!).color;
      return {
        active: color(".comments-list .comment-card.active .comment-text"),
        other: color(".comments-list .comment-card:not(.active) .comment-text"),
        muted: color(".comments-open"),
      };
    });
  // The others in the muted colour, the open one in the text colour.
  await expect
    .poll(async () => {
      const c = await colors();
      return c.other === c.muted && c.active !== c.muted;
    })
    .toBe(true);
  // The open one takes the sheet's colour, with no outline and no coloured
  // line down its edge; the others lie flat.
  const look = await page.evaluate(() => {
    const style = (selector: string) =>
      getComputedStyle(document.querySelector(selector)!);
    const active = style(".comments-list .comment-card.active");
    const other = style(".comments-list .comment-card:not(.active)");
    return {
      background: active.backgroundColor,
      sheet: style("article.document").backgroundColor,
      border: active.borderLeftColor,
      inset: active.boxShadow.includes("inset"),
      otherBackground: other.backgroundColor,
      otherShadow: other.boxShadow,
    };
  });
  expect(look).toEqual({
    background: look.sheet,
    sheet: look.sheet,
    border: "rgba(0, 0, 0, 0)",
    inset: false,
    otherBackground: "rgba(0, 0, 0, 0)",
    otherShadow: "none",
  });
  // Still a click away.
  await second.locator(".comment-text").first().click();
  await expect(second).toHaveClass(/active/);
});

test("at 1440px a new comment is written in its own card beside the sheet, not in the list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await start(
    page,
    "The morning light fell across the table.",
    "/?flags=comments",
  );
  await select(page, "morning light");
  await page.keyboard.press(`${mod}+Alt+KeyM`);
  const field = margin(page).getByRole("textbox", {
    name: "Comment",
    exact: true,
  });
  await expect(field).toBeFocused();
  await expect(panel(page)).toHaveCount(0);
  await field.fill("Too plain?");
  await field.press(`${mod}+Enter`);
  await expect(
    margin(page).getByRole("article", { name: "Comment: Too plain?" }),
  ).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
});

test.describe("with comments turned off", () => {
  // Each test turns them on and off itself, through the address.
  test.use({ flags: "", viewport: { width: 1440, height: 900 } });

  async function open(page: Page, flags: string) {
    await page.goto(flags ? `/?flags=${flags}&remember` : "/?flags=");
    await expect(writing(page)).toBeVisible();
    // The browser remembers it, so it leaves the address.
    await expect(page).toHaveURL(/\/$/);
  }
  const passage = (page: Page) => page.locator(".tiptap [data-comment-id]");
  /** Nothing of the comments interface is on the page or was loaded. */
  async function nothingShows(page: Page) {
    await settle(page);
    await expect(page.locator('[class*="comment"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: /comment/i })).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(/comment/i);
    expect(
      await page.evaluate(() =>
        performance
          .getEntriesByType("resource")
          .map((e) => new URL(e.name).pathname)
          .filter((path) => /\/(Comments|comments|commentHigh)/.test(path)),
      ),
    ).toEqual([]);
  }
  /** Every panel, search and dialog the app opens over the text. */
  async function nothingInPanels(page: Page) {
    for (const [keys, title] of [
      ["o", "Open a file"],
      ["k", "Insert link"],
      ["Shift+h", "Replace in all files"],
    ]) {
      await writing(page).click();
      await page.keyboard.press(`ControlOrMeta+${keys}`);
      const opened = page.getByRole("dialog", { name: title });
      await expect(opened).toBeVisible();
      await expect(
        opened.getByRole("textbox").or(opened.getByRole("combobox")).first(),
      ).toBeVisible();
      await nothingShows(page);
      await page.keyboard.press("Escape");
      await expect(opened).toHaveCount(0);
    }
    const find = page.getByRole("form", { name: "Find and replace" });
    await writing(page).click();
    await page.keyboard.press(await replaceKeys(page));
    await expect(
      find.getByRole("textbox", { name: "Replace with", exact: true }),
    ).toBeVisible();
    await nothingShows(page);
    await page.keyboard.press("Escape");
    await expect(find).toHaveCount(0);

    await fileMenu(page, "Version history");
    const versions = page.getByRole("dialog", { name: "Version history" });
    await expect(versions.getByText("Current version")).toBeVisible();
    await nothingShows(page);
    await versions
      .getByRole("button", { name: "Close version history" })
      .click();
    await expect(versions).toHaveCount(0);

    await expect(await openImport(page)).toBeVisible();
    await nothingShows(page);
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("dialog", { name: "New file", exact: true }),
    ).toHaveCount(0);
  }
  const backedUp = async (page: Page) => JSON.parse(await backUp(page));

  test("a new writer finds nothing about comments, and no shortcut", async ({
    page,
  }) => {
    test.slow();
    await start(page, "The rain came in sideways that night.");
    // With text selected, the comment button would appear beside it.
    await select(page, "came in sideways");
    await nothingShows(page);
    await page.keyboard.press(`${mod}+Alt+KeyM`);
    await nothingShows(page);
    await expect(passage(page)).toHaveCount(0);
    await expect(page.locator(".tiptap")).toHaveText(
      "The rain came in sideways that night.",
    );

    // The menus, the panels and the dialogs.
    await nothingInPanels(page);
    await page.getByRole("button", { name: /^File actions/ }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await nothingShows(page);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.getByRole("button", { name: "File menu", exact: true }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await nothingShows(page);
    await page.getByRole("menuitem", { name: "Export" }).click();
    const exporting = page.getByRole("dialog", { name: "Export" });
    await expect(exporting).toBeVisible();
    await nothingShows(page);
    await page.keyboard.press("Escape");
    await expect(exporting).toHaveCount(0);

    // Settings: no page mentions them, and no shortcut is listed.
    await page.keyboard.press("ControlOrMeta+,");
    const dialog = page.getByRole("dialog", { name: "Settings" });
    for (const tab of await dialog.getByRole("tab").all()) {
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await nothingShows(page);
    }
    await dialog.getByRole("tab", { name: "Keybindings" }).click();
    await expect(dialog.locator('[data-keybinding="link"]')).toBeVisible();
    await expect(dialog.locator('[data-keybinding="comment"]')).toHaveCount(0);
    // Its keys are free: taking them says nothing about another shortcut.
    const link = dialog.locator('[data-keybinding="link"]');
    await link.getByRole("button", { name: /^Change shortcut for/ }).click();
    await page.keyboard.press("ControlOrMeta+Alt+KeyM");
    await expect(link.getByText("is the shortcut for")).toHaveCount(0);
    await link.getByRole("button", { name: /^Save/ }).click();
    await expect(link).toContainText("Custom");
    await nothingShows(page);

    // Turned on, the shortcut is listed, and the two have swapped.
    await waitForSave(page);
    await open(page, "comments");
    await page.keyboard.press("ControlOrMeta+,");
    await dialog.getByRole("tab", { name: "Keybindings" }).click();
    await expect(dialog.locator('[data-keybinding="comment"]')).toContainText(
      /(Ctrl\+|⌘)K/,
    );
  });

  test("a link turns comments on for one visit, unless it asks to be remembered", async ({
    page,
  }) => {
    const add = page.getByRole("button", { name: /^Add comment/ });
    const visit = async (address: string, on: boolean) => {
      await page.goto(address);
      await expect(writing(page)).toBeVisible();
      await select(page, "came in");
      if (on) await expect(add).toBeVisible();
      else await nothingShows(page);
    };
    await start(page, "The rain came in sideways.");
    await waitForSave(page);
    // For this visit: it stays in the address, so a reload keeps it.
    await visit("/?flags=comments", true);
    await expect(page).toHaveURL(/\/\?flags=comments$/);
    await page.reload();
    await select(page, "came in");
    await expect(add).toBeVisible();
    expect(
      await page.evaluate(() => localStorage.getItem("faden.flags")),
    ).toBeNull();
    await visit("/", false);
    // Remembered, and taken out of the address.
    await visit("/?flags=comments&remember", true);
    await expect(page).toHaveURL(/\/$/);
    await visit("/", true);
    // Another list counts for one visit, over the remembered one.
    await visit("/?flags=-comments", false);
    await visit("/", true);
    // Forgotten.
    await visit("/?flags=", false);
    await expect(page).toHaveURL(/\/$/);
    await visit("/", false);
  });

  test("a command without keys that takes the hidden shortcut leaves Add comment with one", async ({
    page,
  }) => {
    test.slow();
    await start(page, "Some words.");
    await waitForSave(page);
    const backup = await backedUp(page);
    backup.settings.keybindings = { link: null };
    await page
      .locator("input[type=file]")
      .nth(2)
      .setInputFiles({
        name: "backup.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(backup)),
      });
    const dialog = page.getByRole("dialog", { name: "Settings" });
    const link = dialog.locator('[data-keybinding="link"]');
    const change = link.getByRole("button", { name: /^Change shortcut for/ });
    const openKeybindings = async () => {
      await page.keyboard.press("ControlOrMeta+,");
      await dialog.getByRole("tab", { name: "Keybindings" }).click();
    };
    await expect(async () => {
      if (!(await dialog.isVisible())) await openKeybindings();
      await expect(change).toHaveText("Unassigned", { timeout: 1000 });
    }).toPass();
    await change.click();
    await page.keyboard.press("ControlOrMeta+Alt+KeyM");
    await link.getByRole("button", { name: /^Save/ }).click();
    await expect(change).toHaveText(/M$/);
    await waitForSave(page);

    await open(page, "comments");
    await openKeybindings();
    await expect(change).toHaveText(/M$/);
    await expect(
      dialog
        .locator('[data-keybinding="comment"]')
        .getByRole("button", { name: /^Change shortcut for/ }),
    ).toHaveText(/K$/);
  });

  test("a file's comments stay hidden through edits, cut and paste, the source view, a backup and a restore, and come back in place", async ({
    page,
  }) => {
    test.slow();
    await start(
      page,
      "A first line.\nMara counted the boats twice.\nThe rain came in sideways.\nA last line to lose.",
      "/?flags=comments",
    );
    await comment(page, "counted the boats", "Three or four?");
    // Saving a note puts the focus back in the text.
    await expect(writing(page)).toBeFocused();
    await margin(page)
      .getByRole("textbox", { name: "Reply" })
      .fill("Four, I think.");
    await margin(page)
      .getByRole("textbox", { name: "Reply" })
      .press(`${mod}+Enter`);
    await expect(margin(page).getByText("Four, I think.")).toBeVisible();
    await comment(page, "sideways", "Too much?");
    await comment(page, "to lose", "Cut this line");
    await page.getByRole("button", { name: "Comments, 3 open" }).click();
    await panel(page)
      .getByRole("article", { name: "Comment: Too much?" })
      .getByRole("button", { name: "Resolve", exact: true })
      .click();
    await page.getByRole("button", { name: "Close comments" }).click();
    await expect(panel(page)).toHaveCount(0);
    await waitForSave(page);
    type Saved = { id: string; anchor: { text: string }; orphaned?: boolean };
    const before: Saved[] = (await backedUp(page)).docs[0].comments;
    expect(before).toHaveLength(3);
    /** Everything but where the passage is now. */
    const content = (comments: Saved[]) =>
      comments.map(({ anchor: _anchor, orphaned: _orphaned, ...c }) => c);

    // Off: the passages are plain text, and clicking one does nothing.
    await open(page, "");
    await expect(passage(page)).toHaveText([
      "counted the boats",
      "sideways",
      "to lose",
    ]);
    const look = await passage(page)
      .first()
      .evaluate((el) => {
        const { backgroundColor, boxShadow } = getComputedStyle(el);
        return { backgroundColor, boxShadow };
      });
    expect(look).toEqual({
      backgroundColor: "rgba(0, 0, 0, 0)",
      boxShadow: "none",
    });
    await passage(page).first().click();
    await nothingShows(page);
    // Opened and closed again, nothing about them has changed.
    expect((await backedUp(page)).docs[0].comments).toEqual(before);

    // Typing inside a passage, cutting one and pasting it at the start, and
    // deleting one.
    await caretBefore(page, "the boats twice");
    await page.keyboard.insertText("all of ");
    await select(page, "sideways");
    await page.keyboard.press("ControlOrMeta+x");
    await expect(passage(page)).toHaveCount(2);
    await caretAt(page, "documentStart");
    await page.keyboard.press("ControlOrMeta+v");
    await expect(page.locator(".tiptap p").first()).toHaveText(
      "sidewaysA first line.",
    );
    await select(page, "to lose");
    await page.keyboard.press("Delete");
    await expect(passage(page)).toHaveText([
      "sideways",
      "counted all of the boats",
    ]);
    // The source view drops the editor's own marks, so now only the
    // anchors, kept up to date, can find the passages.
    await switchSource(page);
    const source = page.locator(".cm-content");
    await source.click();
    await page.keyboard.press(keys.documentStart);
    await page.keyboard.type("# Heading\n\n");
    await nothingShows(page);
    await switchSource(page);
    await expect(passage(page)).toHaveText([
      "sideways",
      "counted all of the boats",
    ]);
    await waitForSave(page);
    await page.reload();
    await expect(passage(page)).toHaveCount(2);
    await nothingShows(page);

    const backup = await backedUp(page);
    const kept: Saved[] = backup.docs[0].comments;
    expect(content(kept)).toEqual(content(before));
    expect(kept.map((c) => [c.anchor.text, !!c.orphaned])).toEqual([
      ["counted all of the boats", false],
      ["sideways", false],
      ["to lose", true],
    ]);
    expect(backup.docs[0].markdown).not.toMatch(/Three or four|comment/);

    // The writing is replaced, then restored from the backup, still off.
    const title = page.getByRole("textbox", { name: "Document title" });
    await title.fill("Changed");
    await title.press("Enter");
    await page
      .locator("input[type=file]")
      .nth(2)
      .setInputFiles({
        name: "backup.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(backup)),
      });
    await expect(title).toHaveValue("Untitled");
    await expect(passage(page)).toHaveCount(2);
    expect((await backedUp(page)).docs[0].comments).toEqual(kept);

    // On again: each comment in its place, with its reply and state.
    await waitForSave(page);
    await open(page, "comments");
    await expect(highlight(page)).toHaveText([
      "sideways",
      "counted all of the boats",
    ]);
    await highlight(page).last().click();
    await expect(margin(page).getByText("Three or four?")).toBeVisible();
    await expect(margin(page).getByText("Four, I think.")).toBeVisible();
    await page.getByRole("button", { name: "Comments, 2 open" }).click();
    await expect(
      panel(page).getByRole("article", { name: "Comment: Cut this line" }),
    ).toContainText("Text deleted");
    expect((await backedUp(page)).docs[0].comments).toEqual(kept);
  });

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 800 }, hasTouch: true });

    test("a selection and a tap on a passage show nothing", async ({
      page,
    }) => {
      test.slow();
      await start(
        page,
        "A short paragraph, read on the bus.",
        "/?flags=comments",
      );
      await select(page, "read on");
      await page.getByRole("button", { name: /^Add comment/ }).click();
      const dialog = page.getByRole("dialog", { name: "New comment" });
      await dialog.getByRole("textbox", { name: "Comment" }).fill("On a tram?");
      await dialog.getByRole("button", { name: "Comment" }).click();
      await expect(dialog).toHaveCount(0);
      await waitForSave(page);

      await open(page, "");
      await expect(passage(page)).toHaveText("read on");
      await nothingShows(page);
      if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches))
        await passage(page).tap();
      else await passage(page).click();
      await nothingShows(page);
      await select(page, "the bus");
      await nothingShows(page);
      await nothingInPanels(page);

      await open(page, "comments");
      await expect(highlight(page)).toHaveText("read on");
    });
  });
});

for (const width of [390, 320])
  test.describe(`on a phone, ${width}px wide`, () => {
    test.use({
      viewport: { width, height: 800 },
      hasTouch: true,
      flags: "comments",
    });

    test("the composer, the open thread, a resolved one and the list are calm, square and 44px to tap", async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await start(
        page,
        "The boats were in and the rope lay drying on the wall.\nThe fishermen were late again.",
      );
      const thread = page.getByRole("dialog", {
        name: "Comment",
        exact: true,
      });
      const square = async (button: Locator) => {
        await expect(button).toHaveCSS("width", "44px");
        await expect(button).toHaveCSS("height", "44px");
        await expect(button).toHaveCSS("border-radius", "2px");
      };
      const underlined = async (field: Locator) => {
        await expect(field).toHaveCSS("border-top-width", "0px");
        await expect(field).toHaveCSS("border-bottom-width", "1px");
        await expect(field).toHaveCSS("border-radius", "0px");
        await expect(field).toHaveCSS("font-size", "16px");
      };

      // The composer: an underlined field and a square send button, flat
      // in the quiet fill until there is something to send.
      for (const [words, note] of [
        ["rope lay drying", "Which wall?"],
        ["fishermen", "Name them?"],
      ]) {
        await select(page, words);
        await page.getByRole("button", { name: /^Add comment/ }).click();
        const composer = page.getByRole("dialog", { name: "New comment" });
        const field = composer.getByRole("textbox", { name: "Comment" });
        await underlined(field);
        const send = composer.getByRole("button", { name: "Comment" });
        await square(send);
        await expect(send).toBeDisabled();
        await expect(send).toHaveCSS("opacity", "1");
        await field.fill(note);
        await send.click();
        await expect(composer).toHaveCount(0);
      }

      // The open thread lies on the sheet's colour, its passage marked as
      // in the text, ✓ and ⋯ 44px square.
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      await page.locator(".tiptap .comment-anchor").first().tap();
      await page.getByRole("button", { name: /^Open comment/ }).tap();
      await expect(thread).toBeVisible();
      await animationsDone(page);
      const colours = await page.evaluate(() => ({
        sheet: getComputedStyle(document.querySelector("article.document")!)
          .backgroundColor,
        thread: getComputedStyle(document.querySelector(".comment-sheet")!)
          .backgroundColor,
        mark: getComputedStyle(document.querySelector(".comment-context mark")!)
          .backgroundColor,
        anchor: getComputedStyle(
          document.querySelector(".tiptap .comment-anchor")!,
        ).backgroundColor,
      }));
      expect(colours.thread).toBe(colours.sheet);
      expect(colours.mark).toBe(colours.anchor);
      await expect(thread.locator(".comment-context")).toHaveCSS(
        "background-color",
        "rgba(0, 0, 0, 0)",
      );
      for (const name of ["Resolve", "More actions"])
        await square(thread.getByRole("button", { name, exact: true }));
      await expect(thread.locator(".comment-avatar")).toHaveCSS(
        "border-radius",
        "2px",
      );
      await underlined(thread.getByRole("textbox", { name: "Reply" }));
      await square(thread.getByRole("button", { name: "Send reply" }));

      // Resolved: plain muted words, not a pill.
      await thread
        .getByRole("button", { name: "Resolve", exact: true })
        .click();
      const tag = thread.locator(".comment-tag");
      await expect(tag).toHaveText("Resolved");
      await expect(tag).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

      // The list: no dots between the pieces of a row's line.
      await thread.getByRole("button", { name: "All comments" }).click();
      const list = page.getByRole("dialog", { name: "Comments" });
      await expect(list).toBeVisible();
      await list.getByRole("switch").click();
      const meta = list.locator(".comment-row-meta");
      await expect(meta).toHaveCount(2);
      await expect(meta.first()).toContainText("Resolved");
      // Each row on its own: Firefox's page crashes when Playwright reads
      // every row's text in one call here, while the page itself is fine.
      for (const row of [meta.first(), meta.last()])
        await expect(row).not.toContainText("·");
      await expect(list.getByRole("switch")).toHaveCSS("border-radius", "2px");
    });
  });
