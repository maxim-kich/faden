// Dictation in the Markdown view of a file and of a Scroll: the same as in
// the usual page (dictation.spec.ts, dictation-scrolls.spec.ts), and the
// Markdown around the words stays as it was.
import { test, expect, type Page } from "./test";
import type { TestVoice } from "../../src/platform/demoVoice";
import { keys, savedWorkspace } from "./helpers";
import {
  hear,
  inPanel,
  microphone,
  open,
  openText,
  panel,
  select,
  voice,
} from "./dictating";
import { button, folderName, importScroll, stored } from "./novel";

test.beforeEach(({ page }) =>
  page.addInitScript(() => localStorage.setItem("faden.dictation.on", "on")),
);

const source = (page: Page) =>
  page.getByRole("textbox", { name: "Markdown source editor" });
/** The Markdown as it shows, with words only drawn at the voice in ‹›; in a
 *  Scroll with each file's name, as in ‹# Middle›, on a line of its own. */
const shown = (page: Page) =>
  source(page).evaluate((root) =>
    [...root.querySelectorAll(".cm-line, .scroll-title")]
      .map((line) => {
        const copy = line.cloneNode(true) as Element;
        for (const drawn of copy.querySelectorAll(".dictation")) {
          const words = drawn.querySelector(".dictation-words")!.textContent;
          drawn.replaceWith(words ? `‹${words}›` : "");
        }
        return (line.matches(".scroll-title") ? "## " : "") + copy.textContent;
      })
      .join("\n"),
  );
const saved = async (page: Page) =>
  (await savedWorkspace(page)).docs.find(
    (doc: { id: string }) => doc.id === "test-untitled",
  ).markdown as string;

/** Opens a file with this Markdown in its Markdown view, the caret at its
 *  end. */
async function openSource(page: Page, markdown = "") {
  await page.goto("/?voice=test");
  await page.getByRole("textbox", { name: "Document text" }).click();
  await button(page, "Markdown").click();
  await source(page).click();
  if (markdown) await page.keyboard.insertText(markdown);
}
async function dictate(page: Page) {
  await microphone(page).click();
  await expect(microphone(page)).toHaveAttribute("aria-pressed", "true");
}
const left = async (page: Page, times: number) => {
  for (let i = 0; i < times; i++) await page.keyboard.press("ArrowLeft");
};

test("words go into the Markdown as they settle, and the check mark keeps them", async ({
  page,
}) => {
  await openSource(page, "It rained.");
  await dictate(page);
  await hear(page, "onInterim", "the mourning was");
  await expect.poll(() => shown(page)).toBe("It rained.‹The mourning was›");
  expect(await open(page).count()).toBe(0);
  await expect(source(page)).toHaveCSS("caret-color", "rgba(0, 0, 0, 0)");
  await hear(page, "onFinal", "The morning was quiet.");
  await expect.poll(() => openText(page)).toBe("The morning was quiet.");
  await expect(page.locator(".source-editor .voice-bars")).toBeVisible();
  // The panel stands above the open words' line.
  const above = await panel(page).boundingBox();
  const words = await open(page).first().boundingBox();
  expect(above!.y + above!.height).toBeLessThanOrEqual(words!.y + 1);
  await inPanel(page, "Accept").click();
  await expect(panel(page)).toHaveCount(0);
  await expect(open(page)).toHaveCount(0);
  await page.keyboard.type(" Then");
  await expect
    .poll(() => saved(page))
    .toBe("It rained. The morning was quiet. Then");
});

test("a wrong word is put right by hand while the voice goes on, and at the voice itself", async ({
  page,
}) => {
  await openSource(page);
  await dictate(page);
  await hear(page, "onFinal", "A loaf of bred under her arm,");
  await hear(page, "onInterim", "and nobody");
  await select(page, "bred", true, source(page));
  await page.keyboard.type("bre");
  await hear(page, "onFinal", "And nobody asked.");
  await page.keyboard.type("ad");
  await expect
    .poll(() => shown(page))
    .toBe("A loaf of bread under her arm, and nobody asked.");
  await inPanel(page, "Decline").click();
  await expect.poll(() => shown(page)).toBe("");

  await dictate(page);
  await hear(page, "onInterim", "The door open");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("en");
  await hear(page, "onFinal", "And closed.");
  await expect.poll(() => shown(page)).toBe("The door open and closed.");
});

test("Esc brings back what the words replaced, and one undo brings the words back", async ({
  page,
}) => {
  await openSource(page, "The old boat sank.");
  await select(page, "old", false, source(page));
  await dictate(page);
  await hear(page, "onInterim", "Little");
  await hear(page, "onFinal", "Little red.");
  await hear(page, "onInterim", "and");
  await expect.poll(() => shown(page)).toBe("The little red‹ and› boat sank.");
  await page.keyboard.press("Escape");
  await expect.poll(() => shown(page)).toBe("The old boat sank.");
  await expect(panel(page)).toHaveCount(0);
  expect((await voice(page)).listening).toBe(false);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => saved(page)).toBe("The little red and boat sank.");
});

/** Selects `words` with the keyboard, in a file whose Markdown is `text`. */
async function selectIn(page: Page, text: string, words: string) {
  const at = text.indexOf(words);
  expect(at).toBeGreaterThanOrEqual(0);
  await source(page).focus();
  await page.keyboard.press(keys.documentStart);
  for (let i = 0; i < at; i++) await page.keyboard.press("ArrowRight");
  for (let i = 0; i < words.length; i++)
    await page.keyboard.press("Shift+ArrowRight");
}
/** Off and on again at once: the next words wait for the last ones. `words`
 *  are heard before the first recording has ended. */
const offAndOn = (page: Page, words = "") =>
  microphone(page).evaluate((button: HTMLElement, words) => {
    button.click();
    button.click();
    const { hear } = (window as unknown as { fadenVoice: TestVoice })
      .fadenVoice;
    if (words) hear.onFinal(words);
  }, words);

const LINK = "See [label](https://example.com) now.";
type Over = [text: string, selected: string, after: string];
const OVER: Record<string, Over[]> = {
  "words spoken over a part of an address or a word replace only that": [
    [LINK, "https", "See [label](boats://example.com) now."],
    [LINK, "exam", "See [label](https://boatsple.com) now."],
    [LINK, "label](https", "See [boats://example.com) now."],
    ["A lighthouse.", "light", "A boatshouse."],
  ],
  "words spoken over a heading or an item leave its marker": [
    ["# Old title", "# Old title", "# Boats"],
    ["# Old title\n\nText", "# Old title\n", "# Boats\n\nText"],
    ["- item", "- item", "- Boats"],
    ["- [ ] task", "- [ ] task", "- [ ] Boats"],
  ],
  "words spoken over a line of another kind leave its marker": [
    ["1. item", "1. item", "1. Boats"],
    ["> quote", "> quote", "> Boats"],
    ["  - item", "  - item", "  - Boats"],
    ["| a | b |", "| a", "| Boats | b |"],
  ],
  "words spoken over a part of a marker, or lines, leave the first marker": [
    ["- [ ] task", "] task", "- [ ] Boats"],
    // From the end of the line above, too.
    ["Text.\n# Old title", "\n# Old title", "Text.\n# Boats"],
    // The lines after the first go as they do when typed over.
    ["- one\n- two\n- three", "- one\n- two", "- Boats\n- three"],
    // Only a marker: nothing is replaced.
    ["# Old title", "# ", "# Boats Old title"],
    ["- [ ] task", "- [", "- [ ] Boats task"],
  ],
};

for (const [name, cases] of Object.entries(OVER))
  test(name, async ({ page }) => {
    // Every key of each selection is pressed.
    test.slow();
    await openSource(page);
    for (const [text, selected, after] of cases)
      await test.step(`${selected} in ${text}`, async () => {
        const start = async () => {
          await source(page).focus();
          await page.keyboard.press("ControlOrMeta+a");
          await page.keyboard.insertText(text);
          await selectIn(page, text, selected);
        };
        await start();
        await dictate(page);
        await hear(page, "onFinal", "Boats");
        await expect.poll(() => shown(page)).toBe(after);
        await page.keyboard.press("Escape");
        await expect(panel(page)).toHaveCount(0);
        await expect.poll(() => shown(page)).toBe(text);
        await expect.poll(() => saved(page)).toBe(text);

        await start();
        await dictate(page);
        await hear(page, "onFinal", "Boats");
        await page.keyboard.press("ControlOrMeta+Enter");
        await expect(panel(page)).toHaveCount(0);
        await expect.poll(() => saved(page)).toBe(after);
        await page.keyboard.press("ControlOrMeta+z");
        await expect.poll(() => shown(page)).toBe(text);
        await expect.poll(() => saved(page)).toBe(text);
      });
  });

test("the same for the voice sent to a selection, and one that waits for the last words", async ({
  page,
}) => {
  const text = `# Old title\n\n${LINK}`;
  await openSource(page, text);
  const cases: [string, string][] = [
    ["https", text.replace("https", "boats")],
    ["# Old title", text.replace("Old title", "Boats")],
  ];
  for (const [selected, after] of cases)
    for (const begin of ["sent", "waiting"])
      await test.step(`${selected}, ${begin}`, async () => {
        await page.keyboard.press(keys.documentEnd);
        await dictate(page);
        await selectIn(page, text, selected);
        if (begin === "sent") {
          await page.keyboard.press("ControlOrMeta+Shift+Enter");
          await hear(page, "onFinal", "Boats");
        } else await offAndOn(page, "Boats");
        await expect.poll(() => shown(page)).toBe(after);
        await page.keyboard.press("Escape");
        await expect(panel(page)).toHaveCount(0);
        await expect.poll(() => shown(page)).toBe(text);
        await expect.poll(() => saved(page)).toBe(text);
      });
});

test("last words that land right behind a selection are not replaced with it", async ({
  page,
}) => {
  await openSource(page, "The old");
  await dictate(page);
  await selectIn(page, "The old", "old");
  await hear(page, "onInterim", "boat");
  await offAndOn(page);
  await expect.poll(() => shown(page)).toBe("The old boat");
  await hear(page, "onFinal", "Red.");
  await expect.poll(() => shown(page)).toBe("The red boat");
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => shown(page)).toBe("The old boat");
  await expect.poll(() => saved(page)).toBe("The old boat");
});

test("words land behind a line's marker, in bold, and never in a link's address", async ({
  page,
}) => {
  await openSource(page, "# \n\nHe saw ****, see [it](https://a.b/c)");
  await page.keyboard.press("ArrowLeft");
  await left(page, 3);
  await dictate(page);
  await hear(page, "onFinal", "And more.");
  const line = "He saw ****, see [it](https://a.b/c) and more.";
  await expect.poll(() => shown(page)).toBe(`# \n\n${line}`);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(panel(page)).toHaveCount(0);

  await page.keyboard.press("Home");
  for (let i = 0; i < 9; i++) await page.keyboard.press("ArrowRight");
  await dictate(page);
  await hear(page, "onInterim", "The sea");
  await expect.poll(() => shown(page)).toContain("He saw **‹the sea›**, see");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(panel(page)).toHaveCount(0);

  await page.keyboard.press(keys.documentStart);
  await dictate(page);
  await hear(page, "onFinal", "the storm");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect
    .poll(() => saved(page))
    .toBe(`# The storm\n\n${line.replace("****", "**the sea**")}`);
});

test("Enter accepts and goes on in the next item of a list", async ({
  page,
}) => {
  await openSource(page, "- one");
  await dictate(page);
  await hear(page, "onInterim", "and a half.");
  await page.keyboard.press("Enter");
  await expect(open(page)).toHaveCount(0);
  await hear(page, "onInterim", "two");
  await expect.poll(() => shown(page)).toBe("- one and a half.\n- ‹Two›");
  await hear(page, "onFinal", "Two.");
  await expect.poll(() => openText(page)).toBe("Two.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => saved(page)).toBe("- one and a half.\n- Two.");
  // Each phrase is a step to undo of its own.
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => saved(page)).toBe("- one and a half.\n- ");
});

test("the voice moves to the caret, stops and goes on, and changes language", async ({
  page,
}) => {
  await openSource(page, "First.\n\nLast.");
  await dictate(page);
  await hear(page, "onFinal", "Said here.");
  // Typing elsewhere leaves it where it is.
  await page.keyboard.press(keys.documentStart);
  await page.keyboard.type("So: ");
  await hear(page, "onInterim", "and");
  await expect
    .poll(() => shown(page))
    .toBe("So: First.\n\nLast. Said here.‹ And›");
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await hear(page, "onFinal", "And there.");
  await expect.poll(() => openText(page)).toBe("and there.");
  await inPanel(page, "Українська").click();
  await expect.poll(async () => (await voice(page)).language).toBe("uk");
  await microphone(page).click();
  await expect(inPanel(page, "Go on dictating")).toBeEnabled();
  expect((await voice(page)).listening).toBe(false);
  // Writing on elsewhere accepts them.
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type("!");
  await expect(panel(page)).toHaveCount(0);
  await expect
    .poll(() => saved(page))
    .toBe("So: and there. First.\n\nLast. Said here. And!");
});

test("the voice goes on far out of view, and every word is kept as the page or the view goes", async ({
  page,
}) => {
  const lines = Array.from({ length: 120 }, (_, i) => `Line ${i}.`);
  await openSource(page, lines.join("\n\n"));
  await dictate(page);
  await hear(page, "onFinal", "Said.");
  await page.keyboard.press(keys.documentStart);
  await expect(source(page).getByText("Line 0.")).toBeInViewport();
  await hear(page, "onFinal", "Unseen.");
  await expect(panel(page)).toHaveAttribute("data-edge", "bottom");
  await expect(panel(page)).toBeInViewport();
  const whole = `${lines.join("\n\n")} Said. Unseen.`;
  await expect.poll(() => saved(page)).toBe(whole);

  await hear(page, "onInterim", "Before the reload");
  const warned = page.waitForEvent("dialog").then((dialog) => dialog.dismiss());
  const reload = page.evaluate(() => location.reload()).catch(() => {});
  await warned;
  await reload;
  await expect.poll(() => saved(page)).toBe(`${whole} Before the reload`);
  await hear(page, "onInterim", "and the view");
  await button(page, "Markdown").click();
  await expect(panel(page)).toHaveCount(0);
  expect((await voice(page)).listening).toBe(false);
  await expect
    .poll(() => saved(page))
    .toBe(`${whole} Before the reload and the view`);
});

test("the microphone in each of its places", async ({ page }) => {
  await openSource(page);
  for (const [place, at] of [
    ["bar", "alone"],
    ["right", "card"],
    ["line", "line"],
  ]) {
    await page.addInitScript(
      (place) =>
        localStorage.setItem("faden.dictation", JSON.stringify({ place })),
      place,
    );
    await page.reload();
    await source(page).click();
    await expect(
      page.locator(`.dictation-mic:is([data-at="${at}"], [data-at="edge"])`),
    ).toBeVisible();
    await dictate(page);
    await hear(page, "onFinal", "Here.");
    await expect.poll(() => shown(page)).toContain("Here.");
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
  }
});

test("the microphone stays across the views, with the formatting bar on and off", async ({
  page,
}) => {
  await openSource(page);
  const at = (place: string) =>
    page.locator(`.dictation-mic[data-at="${place}"]`);
  for (const usual of ["bar", "alone"]) {
    await expect(page.locator(".formatbar")).toHaveCount(0);
    await expect(at("alone")).toBeVisible();
    await dictate(page);
    await hear(page, "onFinal", "Here.");
    await expect.poll(() => shown(page)).toContain("Here.");
    await inPanel(page, "Accept").click();
    await button(page, "Markdown").click();
    await expect(
      page.getByRole("textbox", { name: "Document text" }),
    ).toBeVisible();
    if (usual === "alone") await button(page, "Formatting").click();
    await expect(at(usual)).toBeVisible();
    await expect(microphone(page)).toHaveCount(1);
    await button(page, "Markdown").click();
    await expect(source(page)).toBeVisible();
  }
});

const NOVEL = `## Later / Ending
Dawn came.

## Beginning
It was a dark night.

## Empty

## Middle
# Storm

Rain fell.
`;
/** "Novel" as a Scroll, in its Markdown view. */
async function openNovel(page: Page) {
  await page.goto("/?voice=test");
  await expect(
    page.getByRole("textbox", { name: "Document text" }),
  ).toBeVisible();
  await importScroll(page, { "Empty.md": "" });
  await folderName(page, "Novel").click();
  await button(page, "Markdown").click();
  await expect.poll(() => shown(page)).toBe(NOVEL);
}
/** The caret goes to the end of the line with this text. */
async function caretBehind(page: Page, text: string) {
  await source(page).locator(".cm-line", { hasText: text }).click();
  await page.keyboard.press("End");
}
/** The line of the empty file. */
const emptyFile = (page: Page) =>
  source(page).locator(".scroll-boundary:has-text('Empty') + .cm-line");
const markdown = async (page: Page) =>
  Object.fromEntries(
    Object.entries(await stored(page)).map(([name, { markdown }]) => [
      name,
      markdown as string,
    ]),
  );
/** Once these files hold this, no other has changed since `before`. */
async function onlyChanged(
  page: Page,
  before: Awaited<ReturnType<typeof stored>>,
  changed: Record<string, string>,
) {
  for (const [name, holds] of Object.entries(changed))
    await expect.poll(async () => (await markdown(page))[name]).toBe(holds);
  const after = await stored(page);
  for (const name of Object.keys(before))
    if (!(name in changed)) expect(after[name]).toEqual(before[name]);
}

test("in a Scroll, words are saved in the caret's file alone, and are there after a reload", async ({
  page,
}) => {
  await openNovel(page);
  const before = await stored(page);
  await caretBehind(page, "Dawn came.");
  await dictate(page);
  await hear(page, "onFinal", "Birds sang.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(panel(page)).toHaveCount(0);
  await onlyChanged(page, before, { Ending: "Dawn came. Birds sang.\n" });

  // An empty file, right between two others, over two lines.
  await emptyFile(page).click();
  await dictate(page);
  await hear(page, "onInterim", "the first line.");
  await page.keyboard.press("Enter");
  await hear(page, "onFinal", "The second.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(panel(page)).toHaveCount(0);

  // The start of a file, before its heading's marker.
  await caretBehind(page, "# Storm");
  await page.keyboard.press("Home");
  await dictate(page);
  await hear(page, "onFinal", "The great");
  await page.keyboard.press("ControlOrMeta+Enter");
  const changed = {
    Ending: "Dawn came. Birds sang.\n",
    Empty: "The first line.\nThe second.",
    Middle: "# The great Storm\n\nRain fell.\n",
  };
  await onlyChanged(page, before, changed);
  await page.reload();
  await expect.poll(() => shown(page)).toContain("The second.");
  await onlyChanged(page, before, changed);
});

/** Selects from one place to another, each a file's first line of text and
 *  its start or end. */
type Edge = [name: string, edge: "start" | "end"];
async function selectAcross(page: Page, from: Edge, to: Edge) {
  await source(page).focus();
  await source(page).evaluate(
    (root, edges) => {
      const [from, to] = edges.map(([name, edge]) => {
        const line = [...root.querySelectorAll(".scroll-boundary")].find(
          (one) => one.textContent!.includes(name),
        )!.nextElementSibling!;
        const text = edge === "end" ? line.lastChild : line.firstChild;
        const node = text instanceof Text ? text : line;
        const end = node instanceof Text ? node.length : 0;
        return { node, at: edge === "end" ? end : 0 };
      });
      getSelection()!.setBaseAndExtent(from.node, from.at, to.node, to.at);
    },
    [from, to],
  );
  // The editor hears of it a moment later.
  await page.waitForTimeout(100);
}

test("words over a selection across files replace nothing, wherever it ends", async ({
  page,
}) => {
  await openNovel(page);
  const before = await markdown(page);
  const first = NOVEL.replace("It was", "And cold. It was");
  const last = NOVEL.replace("night.", "night. And cold.");
  const empty = NOVEL.replace("Empty\n", "Empty\nAnd cold.");
  const lands = async (after: string) => {
    await hear(page, "onFinal", "And cold.");
    await expect.poll(() => shown(page)).toBe(after);
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect.poll(() => shown(page)).toBe(NOVEL);
  };
  await test.step("inside one file it does", async () => {
    await select(page, "dark", false, source(page));
    await dictate(page);
    await hear(page, "onFinal", "Bright.");
    await expect.poll(() => shown(page)).toBe(NOVEL.replace("dark", "bright"));
    await page.keyboard.press("Escape");
    await expect.poll(() => shown(page)).toBe(NOVEL);
  });
  const cases: [string, Edge, Edge, string][] = [
    ["to the next start", ["Ending", "start"], ["Beginning", "start"], first],
    ["the same, backwards", ["Beginning", "start"], ["Ending", "start"], first],
    ["into an empty one", ["Beginning", "start"], ["Empty", "start"], empty],
    ["from the last end", ["Ending", "end"], ["Beginning", "end"], last],
    ["the same, backwards", ["Beginning", "end"], ["Ending", "end"], last],
    ["from an empty one", ["Empty", "start"], ["Beginning", "start"], empty],
  ];
  for (const [name, from, to, after] of cases)
    await test.step(name, async () => {
      await selectAcross(page, from, to);
      await dictate(page);
      await lands(after);
    });
  await test.step("everything", async () => {
    await caretBehind(page, "Dawn came.");
    await page.keyboard.press("ControlOrMeta+a");
    await dictate(page);
    await lands(`${NOVEL}And cold.`);
  });
  await test.step("the voice sent there", async () => {
    await caretBehind(page, "Rain fell.");
    await dictate(page);
    await selectAcross(page, ["Ending", "start"], ["Beginning", "start"]);
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await lands(first);
  });
  await test.step("begun before the last words are in", async () => {
    await caretBehind(page, "Rain fell.");
    await dictate(page);
    await selectAcross(page, ["Ending", "start"], ["Beginning", "start"]);
    // Off and on again at once.
    await microphone(page).evaluate((button: HTMLElement) => {
      button.click();
      button.click();
    });
    await expect.poll(async () => (await voice(page)).listening).toBe(true);
    await lands(first);
  });
  await expect.poll(() => markdown(page)).toEqual(before);
});

test("in a Scroll, a change in the panel keeps the words heard so far", async ({
  page,
}) => {
  await openNovel(page);
  const before = await stored(page);
  await caretBehind(page, "dark night.");
  await dictate(page);
  await hear(page, "onFinal", "Said here.");
  // The view is drawn again in the new order while a word is unsettled.
  await button(page, "Empty").focus();
  await hear(page, "onInterim", "and still");
  await page.keyboard.press("Alt+ArrowUp");
  await expect(page.locator(".scroll-title").nth(1)).toHaveText("Empty");
  await expect(panel(page)).toHaveCount(0);
  expect((await voice(page)).listening).toBe(false);
  const said = "It was a dark night. Said here. And still\n";
  await onlyChanged(page, before, { Beginning: said });
  await expect.poll(() => shown(page)).toContain(said);

  // And as another file opens.
  await caretBehind(page, "Rain fell.");
  await dictate(page);
  await hear(page, "onInterim", "hard");
  await button(page, "Empty").click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Empty");
  await onlyChanged(page, before, {
    Beginning: said,
    Middle: "# Storm\n\nRain fell. Hard\n",
  });
});
