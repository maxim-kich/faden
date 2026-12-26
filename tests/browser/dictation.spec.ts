// Dictation in the page, behind its flag. The voice says what each test
// tells it to (testVoice in src/platform/demoVoice.ts).
import { test, expect, type Page } from "./test";
import { keys, savedWorkspace } from "./helpers";
import type { TestVoice } from "../../src/platform/demoVoice";

test.use({ flags: "dictation" });
// Turned on in Settings → Dictation (dictation-settings.spec.ts).
test.beforeEach(({ page }) =>
  page.addInitScript(() => localStorage.setItem("faden.dictation.on", "on")),
);

const writing = (page: Page) =>
  page.getByRole("textbox", { name: "Document text" });
const microphone = (page: Page) =>
  page.getByRole("button", { name: "Dictate", exact: true });
const panel = (page: Page) => page.getByRole("group", { name: "Dictation" });
const inPanel = (page: Page, name: string) =>
  panel(page).getByRole("button", { name, exact: true });
const open = (page: Page) => page.locator(".dictation-open");
/** The open words, however many pieces they are drawn in. */
const openText = async (page: Page) =>
  (await open(page).allTextContents()).join("");

type Heard =
  | ["onInterim" | "onFinal", string]
  | ["onEnd", "blocked" | "no-microphone" | "other"];
/** The voice hears this. */
const hear = (page: Page, ...[what, value]: Heard) =>
  page.evaluate(
    ([what, value]) => {
      const { hear } = (window as unknown as { fadenVoice: TestVoice })
        .fadenVoice;
      (hear[what as "onFinal"] as (value: string) => void)(value);
    },
    [what, value],
  );
const voice = (page: Page) =>
  page.evaluate(() => {
    const { language, listening } = (
      window as unknown as { fadenVoice: TestVoice }
    ).fadenVoice;
    return { language, listening };
  });
/** Each paragraph's text, with words only drawn at the voice in ‹›. */
const text = (page: Page) =>
  writing(page).evaluate((root) =>
    [...root.querySelectorAll("p")]
      .map((p) => {
        const copy = p.cloneNode(true) as Element;
        for (const drawn of copy.querySelectorAll(".dictation")) {
          const words = drawn.querySelector(".dictation-words")!.textContent;
          drawn.replaceWith(words ? `‹${words}›` : "");
        }
        return copy.textContent;
      })
      .join("\n"),
  );
const saved = async (page: Page) =>
  (await savedWorkspace(page)).docs.find(
    (doc: { id: string }) => doc.id === "test-untitled",
  ).markdown as string;

/** Opens the app with this text, and starts dictating at its end. */
async function dictate(page: Page, before = "") {
  await page.goto("/?voice=test");
  await writing(page).click();
  if (before) await page.keyboard.insertText(before);
  await microphone(page).click();
  await expect(microphone(page)).toHaveAttribute("aria-pressed", "true");
}
/** Clicks a word twice, as a writer does to select it. `atOnce`: the next key
 *  comes before the browser has told the editor of it. */
const select = async (page: Page, word: string, atOnce = false) => {
  const at = await writing(page).evaluate((root, word) => {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const start = node.textContent!.indexOf(word);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + word.length);
      const box = range.getBoundingClientRect();
      return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
    }
    throw new Error(`No ${word}`);
  }, word);
  await page.mouse.dblclick(at.x, at.y);
  if (atOnce) return;
  await expect
    .poll(() => page.evaluate(() => getSelection()!.toString().trim()))
    .toBe(word);
};

test("words go into the page as they settle, and the check mark keeps them", async ({
  page,
}) => {
  await dictate(page, "It rained.");
  await expect(
    page.getByRole("status").getByText("Listening, English"),
  ).toBeAttached();
  await hear(page, "onInterim", "the mourning");
  await expect.poll(() => text(page)).toBe("It rained.‹The mourning›");
  await hear(page, "onFinal", "The morning was quiet.");
  await expect.poll(() => text(page)).toBe("It rained. The morning was quiet.");
  await expect.poll(() => openText(page)).toBe("The morning was quiet.");
  // Open words are ordinary writing already.
  await expect
    .poll(() => saved(page))
    .toBe("It rained. The morning was quiet.");
  await inPanel(page, "Accept").click();
  await expect(panel(page)).toHaveCount(0);
  await expect(open(page)).toHaveCount(0);
  await expect(microphone(page)).toHaveAttribute("aria-pressed", "false");
  expect((await voice(page)).listening).toBe(false);
  // The caret is behind them.
  await page.keyboard.type(" Then");
  await expect
    .poll(() => text(page))
    .toBe("It rained. The morning was quiet. Then");
});

test("a wrong word is put right by hand while the voice goes on", async ({
  page,
}) => {
  await dictate(page);
  await hear(page, "onFinal", "A loaf of bred under her arm,");
  await hear(page, "onInterim", "and nobody");
  await select(page, "bred", true);
  await page.keyboard.type("bre");
  await hear(page, "onFinal", "And nobody asked.");
  await page.keyboard.type("ad");
  await expect
    .poll(() => text(page))
    .toBe("A loaf of bread under her arm, and nobody asked.");
  // The correction is one of the open words: all of them go together.
  await inPanel(page, "Decline").click();
  await expect.poll(() => text(page)).toBe("");

  // At the voice itself: a key makes the unsettled words text to change.
  await microphone(page).click();
  await hear(page, "onInterim", "The door open");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("en");
  await hear(page, "onFinal", "And closed.");
  await expect.poll(() => text(page)).toBe("The door open and closed.");
});

test("Esc takes the words out and brings back what they replaced, and undo brings them back", async ({
  page,
}) => {
  await page.goto("/?voice=test");
  await writing(page).click();
  await page.keyboard.insertText("The old boat sank.");
  await select(page, "old");
  await microphone(page).click();
  await hear(page, "onInterim", "Little");
  await hear(page, "onFinal", "Little red.");
  await hear(page, "onInterim", "and");
  await expect.poll(() => text(page)).toBe("The little red‹ and› boat sank.");
  await page.keyboard.press("Escape");
  await expect.poll(() => text(page)).toBe("The old boat sank.");
  await expect(panel(page)).toHaveCount(0);
  expect((await voice(page)).listening).toBe(false);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => text(page)).toBe("The little red and boat sank.");
  await expect.poll(() => saved(page)).toBe("The little red and boat sank.");
});

test("Enter accepts and goes on in a new line, and Ctrl or ⌘ with Enter ends it", async ({
  page,
}) => {
  await dictate(page);
  await hear(page, "onInterim", "The first line.");
  await page.keyboard.press("Enter");
  await expect(open(page)).toHaveCount(0);
  await hear(page, "onFinal", "The second.");
  await expect.poll(() => text(page)).toBe("The first line.\nThe second.");
  await expect.poll(() => openText(page)).toBe("The second.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => saved(page)).toBe("The first line.\n\nThe second.");
});

test("stopped, the words wait; writing on accepts them", async ({ page }) => {
  await dictate(page);
  await hear(page, "onInterim", "It was late");
  await microphone(page).click();
  // The last words still land.
  await expect.poll(() => openText(page)).toBe("It was late");
  await expect(inPanel(page, "Go on dictating")).toBeVisible();
  await inPanel(page, "Go on dictating").click();
  await hear(page, "onFinal", "And dark");
  await expect.poll(() => openText(page)).toBe("It was late and dark");
  await inPanel(page, "Stop").click();
  await expect(inPanel(page, "Go on dictating")).toBeEnabled();
  await page.keyboard.type(" when she left.");
  await expect(panel(page)).toHaveCount(0);
  await expect
    .poll(() => text(page))
    .toBe("It was late and dark when she left.");
});

test("another language, by its button and by its shortcut", async ({
  page,
}) => {
  await dictate(page);
  await hear(page, "onInterim", "The sea");
  await inPanel(page, "Deutsch").click();
  await expect(inPanel(page, "Deutsch")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect((await voice(page)).language).toBe("de");
  await hear(page, "onFinal", "Und das Meer.");
  await expect.poll(() => text(page)).toBe("The sea und das Meer.");
  await page.keyboard.press("ControlOrMeta+Shift+l");
  expect((await voice(page)).language).toBe("uk");
});

test("a microphone that can't be used says so, and one that is lost keeps the words", async ({
  page,
}) => {
  await dictate(page);
  await hear(page, "onEnd", "blocked");
  await expect(page.getByRole("alert")).toContainText(
    "may not use the microphone",
  );
  await expect(microphone(page)).toHaveAttribute("aria-pressed", "false");
  await microphone(page).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await hear(page, "onFinal", "One.");
  await hear(page, "onInterim", "Two");
  await hear(page, "onEnd", "other");
  await expect(page.getByRole("alert")).toContainText("Dictation stopped");
  await expect.poll(() => openText(page)).toBe("One. Two");
  await expect.poll(() => saved(page)).toBe("One. Two");
});

test("every word heard is kept when the page or the view goes", async ({
  page,
}) => {
  await dictate(page);
  await hear(page, "onInterim", "Heard before the reload");
  // They aren't saved yet: the browser asks first, and their save starts as
  // it asks. The writer stays.
  const warned = page.waitForEvent("dialog").then((dialog) => dialog.dismiss());
  const reload = page.evaluate(() => location.reload()).catch(() => {});
  await warned;
  await reload;
  await expect.poll(() => saved(page)).toBe("Heard before the reload");
  await page.reload();
  await expect.poll(() => text(page)).toBe("Heard before the reload");

  // Markdown shows the text with them; there is no microphone there.
  await writing(page).click();
  await page.keyboard.press(keys.documentEnd);
  await microphone(page).click();
  await hear(page, "onInterim", "And before Markdown");
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  await expect(page.locator(".cm-content")).toHaveText(
    "Heard before the reload and before Markdown",
  );
  expect((await voice(page)).listening).toBe(false);
  await expect(microphone(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Markdown", exact: true }).click();

  // Another file opens: the words stay in the one they were said in.
  await writing(page).click();
  await page.keyboard.press(keys.documentEnd);
  await microphone(page).click();
  await hear(page, "onInterim", "And before a new file");
  await page.keyboard.press("ControlOrMeta+o");
  // A dialog over the page: it no longer listens.
  await expect.poll(async () => (await voice(page)).listening).toBe(false);
  await page.keyboard.press("Escape");
  await microphone(page).click();
  await hear(page, "onInterim", "or");
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.getByRole("textbox", { name: "File name" }).fill("Second");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Second");
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => text(page)).toBe("");
  await expect
    .poll(() => saved(page))
    .toBe(
      "Heard before the reload and before Markdown and before a new file or",
    );
});

test("a shortcut moves the voice to the caret, or over the selected words", async ({
  page,
}) => {
  const here = () => page.keyboard.press("ControlOrMeta+Shift+Enter");
  await page.goto("/?voice=test");
  await writing(page).click();
  await page.keyboard.insertText("One two three.");
  // It starts there too.
  await here();
  await expect(microphone(page)).toHaveAttribute("aria-pressed", "true");
  await hear(page, "onFinal", "Last");
  await hear(page, "onInterim", "words.");
  await expect.poll(() => text(page)).toBe("One two three. Last‹ words.›");
  // At the voice already: nothing changes.
  await here();
  await expect.poll(() => text(page)).toBe("One two three. Last‹ words.›");
  await page.keyboard.press("Home");
  await here();
  await hear(page, "onFinal", "Zero");
  await expect.poll(() => text(page)).toBe("Zero One two three. Last words.");
  await expect.poll(() => openText(page)).toBe("Zero");
  // Into the open words: those are the writer's then.
  await page.keyboard.press("Home");
  await here();
  await hear(page, "onFinal", "Under");
  await expect.poll(() => openText(page)).toBe("Under");
  await select(page, "two");
  await here();
  await hear(page, "onFinal", "2");
  await expect.poll(() => text(page)).toMatch(/ One 2 three\. Last words\.$/);
  await expect.poll(() => openText(page)).toBe("2");
  expect((await voice(page)).listening).toBe(true);
  // And what was replaced comes back.
  await page.keyboard.press("Escape");
  await expect.poll(() => text(page)).toMatch(/ One two three\. Last words\.$/);
});

test("a double click while listening selects a word, and the voice stays", async ({
  page,
}) => {
  await dictate(page, "One two three.");
  await hear(page, "onFinal", "Last");
  await select(page, "two");
  await hear(page, "onFinal", "words.");
  await expect.poll(() => text(page)).toBe("One two three. Last words.");
  await page.keyboard.type("2");
  await expect.poll(() => text(page)).toBe("One 2 three. Last words.");
});

test.describe("with no voice", () => {
  test("there is no microphone", async ({ page }) => {
    // What a page without a secure address gets.
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "mediaDevices", { value: undefined }),
    );
    await page.goto("/");
    await expect(writing(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Bold" })).toBeVisible();
    await expect(microphone(page)).toHaveCount(0);
  });
});
