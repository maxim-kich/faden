// Dictating in a test: the microphone, the panel, and the voice, which says
// what the test tells it to (testVoice in src/platform/demoVoice.ts).
import { expect, type Page } from "./test";
import type { TestVoice } from "../../src/platform/demoVoice";

export const writing = (page: Page) =>
  page.getByRole("textbox", { name: "Document text" });
export const microphone = (page: Page) =>
  page.getByRole("button", { name: "Dictate", exact: true });
export const panel = (page: Page) =>
  page.getByRole("group", { name: "Dictation" });
export const inPanel = (page: Page, name: string) =>
  panel(page).getByRole("button", { name, exact: true });
export const open = (page: Page) => page.locator(".dictation-open");
/** The open words, however many pieces they are drawn in. */
export const openText = async (page: Page) =>
  (await open(page).allTextContents()).join("");

type Heard =
  | ["onInterim" | "onFinal", string]
  | ["onEnd", "blocked" | "no-microphone" | "other"];
/** The voice hears this. */
export const hear = (page: Page, ...[what, value]: Heard) =>
  page.evaluate(
    ([what, value]) => {
      const { hear } = (window as unknown as { fadenVoice: TestVoice })
        .fadenVoice;
      (hear[what as "onFinal"] as (value: string) => void)(value);
    },
    [what, value],
  );
export const voice = (page: Page) =>
  page.evaluate(() => {
    const { language, listening } = (
      window as unknown as { fadenVoice: TestVoice }
    ).fadenVoice;
    return { language, listening };
  });
/** Clicks a word twice, as a writer does to select it. `atOnce`: the next key
 *  comes before the browser has told the editor of it. */
export const select = async (
  page: Page,
  word: string,
  atOnce = false,
  root = writing(page),
) => {
  const at = await root.evaluate((root, word) => {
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

/** Each paragraph's text, with words only drawn at the voice in ‹›; in a
 *  Scroll with each file's name before its own. */
export const text = (page: Page) =>
  writing(page).evaluate((root) =>
    [...root.querySelectorAll("p, h1, .scroll-title")]
      .map((p) => {
        const copy = p.cloneNode(true) as Element;
        for (const drawn of copy.querySelectorAll(".dictation")) {
          const words = drawn.querySelector(".dictation-words")!.textContent;
          drawn.replaceWith(words ? `‹${words}›` : "");
        }
        return (p.matches(".scroll-title") ? "# " : "") + copy.textContent;
      })
      .join("\n"),
  );
