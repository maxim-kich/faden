// Dictation in a Scroll: the same as in one file (dictation.spec.ts), with
// every word in the file it was said in, and no other file written.
import { test, expect, type Page } from "./test";

import {
  hear,
  inPanel,
  microphone,
  open,
  openText,
  panel,
  select,
  text,
  voice,
  writing,
} from "./dictating";
import { button, folderName, importScroll, stored } from "./novel";

test.beforeEach(({ page }) =>
  page.addInitScript(() => localStorage.setItem("faden.dictation.on", "on")),
);

/** Opens "Novel" as a Scroll: Ending, Beginning, Empty and Middle, which
 *  starts with a heading. */
async function openNovel(page: Page, extra: Record<string, string> = {}) {
  await page.goto("/?voice=test");
  await expect(writing(page)).toBeVisible();
  await importScroll(page, { "Empty.md": "", ...extra });
  await folderName(page, "Novel").click();
  await expect(page.locator(".scroll-file")).not.toHaveCount(0);
}
const NOVEL = `# Later / Ending
Dawn came.
# Beginning
It was a dark night.
# Empty

# Middle
Storm
Rain fell.`;
const file = (page: Page, name: string) =>
  page.locator(".scroll-file", {
    has: page.locator(".scroll-title", { hasText: name }),
  });
/** The caret goes to the end of this file's last paragraph. */
async function caretIn(page: Page, name: string) {
  await file(page, name).locator("p").last().click();
  await page.keyboard.press("End");
}
const speak = async (page: Page, name: string) => {
  await caretIn(page, name);
  await microphone(page).click();
  await expect(microphone(page)).toHaveAttribute("aria-pressed", "true");
};
/** The stored Markdown of each file, by name. */
const markdown = async (page: Page) =>
  Object.fromEntries(
    Object.entries(await stored(page)).map(([name, { markdown }]) => [
      name,
      (markdown as string).trimEnd(),
    ]),
  );
/** Once this file holds this, no other has changed since `before`. */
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

test("words go into the caret's file and are saved to it alone, corrected, accepted and with a new line", async ({
  page,
}) => {
  await openNovel(page);
  const before = await stored(page);
  await speak(page, "Beginning");
  await hear(page, "onInterim", "a loaf of bred");
  await expect
    .poll(() => text(page))
    .toBe(NOVEL.replace("night.", "night.‹A loaf of bred›"));
  await hear(page, "onFinal", "A loaf of bred.");
  await expect.poll(() => openText(page)).toBe("A loaf of bred.");
  // Put right by hand while the voice goes on.
  await select(page, "bred", true);
  await page.keyboard.type("bread");
  await hear(page, "onFinal", "And cheese.");
  await expect.poll(() => text(page)).toContain("bread. And cheese.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(panel(page)).toHaveCount(0);
  const said = "It was a dark night. A loaf of bread. And cheese.";
  await onlyChanged(page, before, { Beginning: said });
  // The caret is behind them.
  await page.keyboard.type(" So");

  // An empty file, over two lines.
  await speak(page, "Empty");
  await hear(page, "onInterim", "The first line.");
  await page.keyboard.press("Enter");
  await expect(open(page)).toHaveCount(0);
  await hear(page, "onFinal", "The second.");
  await inPanel(page, "Accept").click();
  await expect(panel(page)).toHaveCount(0);
  await onlyChanged(page, before, {
    Beginning: `${said} So`,
    Empty: "The first line.\n\nThe second.",
  });

  await page.reload();
  await expect
    .poll(() => text(page))
    .toBe(
      NOVEL.replace("It was a dark night.", `${said} So`).replace(
        "Empty\n",
        "Empty\nThe first line.\nThe second.",
      ),
    );
});

test("words replace those selected in one file, but none of a selection across files", async ({
  page,
}) => {
  await openNovel(page);
  const before = await stored(page);
  await select(page, "dark");
  await microphone(page).click();
  await hear(page, "onFinal", "Bright.");
  await expect.poll(() => text(page)).toBe(NOVEL.replace("dark", "bright"));
  // Declined, it is as it was, and one Undo brings the words back.
  await page.keyboard.press("Escape");
  await expect.poll(() => text(page)).toBe(NOVEL);
  await expect(panel(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => text(page)).toBe(NOVEL.replace("dark", "bright"));
  await onlyChanged(page, before, { Beginning: "It was a bright night." });

  // From one file into the next: all of it stays, and the words come at its
  // end.
  await caretIn(page, "Ending");
  await page.keyboard.press("Home");
  await file(page, "Beginning")
    .locator("p")
    .click({ modifiers: ["Shift"] });
  await page.keyboard.press("Shift+End");
  await expect
    .poll(() => page.evaluate(() => getSelection()!.toString()))
    .toContain("night.");
  await microphone(page).click();
  await hear(page, "onFinal", "And cold.");
  const after = NOVEL.replace("dark night.", "bright night. And cold.");
  await expect.poll(() => text(page)).toBe(after);
  await page.keyboard.press("Escape");
  await expect.poll(() => text(page)).toBe(NOVEL.replace("dark", "bright"));
  await page.keyboard.press("ControlOrMeta+z");
  await onlyChanged(page, before, {
    Beginning: "It was a bright night. And cold.",
  });
});

/** Selects from one place to another, each a file's last paragraph and its
 *  start or end. */
async function selectAcross(page: Page, from: Edge, to: Edge) {
  await writing(page).focus();
  await writing(page).evaluate(
    (root, edges) => {
      const [from, to] = edges.map(([name, edge]) => {
        const p = [...root.querySelectorAll(".scroll-file")]
          .find((one) =>
            one.querySelector(".scroll-title")!.textContent!.includes(name),
          )!
          .querySelector("p:last-of-type")!;
        const node = p.firstChild instanceof Text ? p.firstChild : p;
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
type Edge = [name: string, edge: "start" | "end"];

test("a selection that only touches another file replaces nothing either, whichever way it was made", async ({
  page,
}) => {
  await openNovel(page);
  const before = await markdown(page);
  const first = NOVEL.replace("It was", "And cold. It was");
  const last = NOVEL.replace("night.", "night. And cold.");
  const empty = NOVEL.replace("Empty\n", "Empty\nAnd cold.");
  const cases: [string, Edge, Edge, string][] = [
    ["to the next start", ["Ending", "start"], ["Beginning", "start"], first],
    ["the same, backwards", ["Beginning", "start"], ["Ending", "start"], first],
    ["into an empty one", ["Beginning", "start"], ["Empty", "start"], empty],
    ["from the last end", ["Ending", "end"], ["Beginning", "end"], last],
    ["the same, backwards", ["Beginning", "end"], ["Ending", "end"], last],
    ["from an empty one", ["Empty", "start"], ["Beginning", "start"], empty],
  ];
  const lands = async (after: string) => {
    await hear(page, "onFinal", "And cold.");
    await expect.poll(() => text(page)).toBe(after);
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect.poll(() => text(page)).toBe(NOVEL);
  };
  for (const [name, from, to, after] of cases)
    await test.step(name, async () => {
      await selectAcross(page, from, to);
      await microphone(page).click();
      await lands(after);
    });

  await test.step("everything", async () => {
    await caretIn(page, "Ending");
    await page.keyboard.press("ControlOrMeta+a");
    await microphone(page).click();
    await lands(`${NOVEL} And cold.`);
  });
  await test.step("the voice sent there", async () => {
    await speak(page, "Middle");
    await selectAcross(page, ["Ending", "start"], ["Beginning", "start"]);
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await lands(first);
  });
  await test.step("begun before the last words are in", async () => {
    await speak(page, "Middle");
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

test("the voice moves to a caret in another file, each keeping its own words", async ({
  page,
}) => {
  await openNovel(page);
  const before = await stored(page);
  await speak(page, "Ending");
  await hear(page, "onFinal", "Birds sang.");
  // Correcting elsewhere leaves the voice where it is.
  await caretIn(page, "Middle");
  await page.keyboard.type(" Hard.");
  await hear(page, "onInterim", "Loud");
  await expect.poll(() => text(page)).toContain("Birds sang.‹ Loud›\n");
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await hear(page, "onFinal", "And long.");
  await expect.poll(() => openText(page)).toBe("And long.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await onlyChanged(page, before, {
    Ending: "Dawn came. Birds sang. Loud",
    Middle: "# Storm\n\nRain fell. Hard. And long.",
  });
});

test("the panel's changes move the files, never the words", async ({
  page,
}) => {
  await openNovel(page, { "Links.md": "See [the storm](Middle.md).\n" });
  const titles = page.locator(".scroll-title");
  await speak(page, "Empty");
  await hear(page, "onFinal", "Said here.");
  await hear(page, "onInterim", "and still");
  // Its file moves while it listens.
  await button(page, "Empty").press("Alt+ArrowUp");
  await expect(titles).toHaveText([
    "Later / Ending",
    "Empty",
    "Beginning",
    "Links",
    "Middle",
  ]);
  await hear(page, "onFinal", "And still said.");
  await expect
    .poll(() => file(page, "Empty").locator("p").textContent())
    .toContain("Said here. And still said.");
  await expect.poll(() => openText(page)).toBe("Said here. And still said.");
  expect((await voice(page)).listening).toBe(true);

  // Stopped, they wait while another file is renamed: only its line changes.
  const rename = async (from: string, to: string) => {
    await button(page, `File actions: ${from}`).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.getByRole("textbox", { name: "File name" }).fill(to);
    await page.keyboard.press("Enter");
  };
  await rename("Beginning", "Opening");
  await expect(titles.nth(2)).toHaveText("Opening");
  await expect(inPanel(page, "Go on dictating")).toBeEnabled();
  await expect.poll(() => openText(page)).toBe("Said here. And still said.");
  await inPanel(page, "Decline").click();
  await expect.poll(async () => (await markdown(page)).Empty).toBe("");

  // A link in the voice's file follows a renamed file: read again, it has
  // the new link and all that was heard.
  await speak(page, "Links");
  await hear(page, "onInterim", "It is near");
  await rename("Middle", "Storm");
  await expect(panel(page)).toHaveCount(0);
  await expect
    .poll(async () => (await markdown(page)).Links)
    .toBe("See [the storm](Storm.md). It is near");
  await expect(file(page, "Links").locator("p")).toHaveText(
    "See the storm. It is near",
  );

  // The voice's own file goes, and with it only its words.
  const before = await stored(page);
  await speak(page, "Opening");
  await hear(page, "onInterim", "Gone");
  await button(page, "File actions: Opening").click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(titles).toHaveText([
    "Later / Ending",
    "Empty",
    "Links",
    "Storm",
  ]);
  await expect(panel(page)).toHaveCount(0);
  expect((await voice(page)).listening).toBe(false);
  await expect.poll(async () => "Opening" in (await stored(page))).toBe(false);
  const { Opening: _, ...others } = before;
  expect(await stored(page)).toEqual(others);
});

test("every word heard is kept when the page, the view or the Scroll goes", async ({
  page,
}) => {
  await openNovel(page);
  const before = await stored(page);
  await speak(page, "Beginning");
  await hear(page, "onInterim", "Before the reload");
  const warned = page.waitForEvent("dialog").then((dialog) => dialog.dismiss());
  const reload = page.evaluate(() => location.reload()).catch(() => {});
  await warned;
  await reload;
  const one = "It was a dark night. Before the reload";
  await onlyChanged(page, before, { Beginning: one });

  // Markdown, where the voice is off.
  await hear(page, "onInterim", "and Markdown");
  await button(page, "Markdown").click();
  await expect(page.locator(".cm-content")).toContainText(
    `${one} and Markdown`,
  );
  expect((await voice(page)).listening).toBe(false);
  await expect(microphone(page)).toHaveAttribute("aria-pressed", "false");
  await button(page, "Markdown").click();

  // A file of the Scroll, opened alone.
  await speak(page, "Beginning");
  await hear(page, "onInterim", "and a file");
  await button(page, "Middle").click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Middle");
  await expect(panel(page)).toHaveCount(0);
  await onlyChanged(page, before, {
    Beginning: `${one} and Markdown and a file`,
  });
});

test("words stay in a file that has only a rule, and a Scroll without files has nowhere for them", async ({
  page,
}) => {
  await openNovel(page, { "Break.md": "---\n" });
  const before = await stored(page);
  await file(page, "Break").locator("hr").click();
  await microphone(page).click();
  await hear(page, "onFinal", "In the break.");
  await hear(page, "onFinal", "And on.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await onlyChanged(page, before, { Break: "---\n\nIn the break. And on." });

  await button(page, "Scroll actions: Novel").click();
  await page.getByRole("menuitem", { name: "New Scroll" }).click();
  await page.getByRole("textbox", { name: "Scroll name" }).fill("Blank");
  await page.keyboard.press("Enter");
  await folderName(page, "Blank").click();
  await expect(page.locator(".scroll-notice")).toBeVisible();
  await expect(microphone(page)).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(panel(page)).toHaveCount(0);
});
