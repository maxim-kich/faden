import { test, expect, type Locator, type Page } from "./test";
import {
  animationsDone,
  appOnMac,
  focusWithoutFullScreen,
  holdFrames,
  holdRequests,
  keys,
  savedWorkspace,
  switchSource,
  viewsCard,
  waitForSave,
} from "./helpers";

async function openWriter(page: Page) {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
}
async function importFiles(page: Page, files: Record<string, string>) {
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles(
      Object.entries(files).map(([name, markdown]) => ({
        name,
        mimeType: "text/markdown",
        buffer: Buffer.from(markdown),
      })),
    );
  await expect(
    page.getByRole("textbox", { name: "Document title", exact: true }),
  ).toHaveValue(Object.keys(files)[0].replace(/\.md$/, ""));
}
const px = (value: string) => Number.parseFloat(value);

test("the writing column keeps its gutters, typography, bullets and quotes above Tailwind's reset", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWriter(page);
  await importFiles(page, {
    "Styled.md":
      "# A heading\n\nBody text with [a link](Notes.md).\n\n- first\n- second\n\n1. one\n\n> A quotation.",
  });
  const styles = await page.evaluate(() => {
    const get = (selector: string) =>
      getComputedStyle(document.querySelector(selector)!);
    const documentBox = document
      .querySelector(".document")!
      .getBoundingClientRect();
    const main = document.querySelector(".main")!.getBoundingClientRect();
    return {
      paddingLeft: get(".document").paddingLeft,
      documentLeft: documentBox.left - main.left,
      documentRight: main.right - documentBox.right,
      h1Size: get(".tiptap h1").fontSize,
      h1Weight: get(".tiptap h1").fontWeight,
      pSize: get(".tiptap p").fontSize,
      pFamily: get(".tiptap p").fontFamily,
      ul: get(".tiptap ul").listStyleType,
      ulPadding: get(".tiptap ul").paddingLeft,
      ol: get(".tiptap ol").listStyleType,
      quoteBorder: get(".tiptap blockquote").borderLeftWidth,
      linkColor: get(".tiptap a").color,
      linkLine: get(".tiptap a").textDecorationLine,
      bodyColor: get(".tiptap p").color,
      treeAlign: get(".tree-name").justifyContent,
    };
  });
  expect(px(styles.paddingLeft)).toBeGreaterThanOrEqual(40);
  // The text column is centered in the writing area.
  expect(
    Math.abs(styles.documentLeft - styles.documentRight),
  ).toBeLessThanOrEqual(2);
  expect(px(styles.h1Size)).toBeGreaterThan(px(styles.pSize) * 1.5);
  expect(Number(styles.h1Weight)).toBeGreaterThanOrEqual(600);
  expect(styles.pFamily).toMatch(/Literata|Georgia/);
  expect(styles.ul).toBe("disc");
  expect(px(styles.ulPadding)).toBeGreaterThan(0);
  expect(styles.ol).toBe("decimal");
  expect(px(styles.quoteBorder)).toBeGreaterThan(0);
  // A link stands out by its color or its underline.
  expect(
    styles.linkColor !== styles.bodyColor || styles.linkLine === "underline",
  ).toBe(true);
  expect(styles.treeAlign).not.toBe("center");
});

test("the caret at the end of a long page clears the floating format panel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await openWriter(page);
  await importFiles(page, {
    "Long.md": Array.from(
      { length: 30 },
      (_, i) => `Paragraph ${i + 1} of a long draft.`,
    ).join("\n\n"),
  });
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type(" The last words.");
  const { caretBottom, toolbarTop } = await page.evaluate(() => {
    const range = getSelection()!.getRangeAt(0);
    return {
      caretBottom: range.getBoundingClientRect().bottom,
      toolbarTop: document.querySelector(".formatbar")!.getBoundingClientRect()
        .top,
    };
  });
  expect(caretBottom).toBeLessThan(toolbarTop);
});

test("editing an existing link changes its address, keeps its words, and can remove it", async ({
  page,
}) => {
  await openWriter(page);
  await importFiles(page, {
    "Draft.md": "See [Notes](Notes.md) here.",
    "Notes.md": "Supporting notes.",
  });
  const link = page.locator(".tiptap a");
  // Click inside the word, with no selection.
  const box = (await link.boundingBox())!;
  const actions = page.getByRole("toolbar", { name: "Link actions" });
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(actions).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog", { name: "Edit link" });
  // After each edit the caret is back in the text, just after the link; one
  // step left puts it inside again. Not another click on the link: clicks on
  // the same spot less than half a second apart count as a double and then a
  // triple click, which selects the whole paragraph, even with a click on the
  // dialog in between. A writer's clicks are further apart.
  const backIntoLink = async () => {
    await expect(page.locator(".tiptap")).toBeFocused();
    // The actions that hid when the dialog opened fade out for a moment.
    // Until they are gone, "visible" below could mean them, and Ctrl+K could
    // come before the editor has the caret's move.
    await expect(actions).toHaveCount(0);
    await page.keyboard.press("ArrowLeft");
    await expect(actions).toBeVisible();
  };
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Link text" })).toHaveValue(
    "Notes",
  );
  const address = dialog.getByRole("textbox", { name: "Link address" });
  await expect(address).toHaveValue("Notes.md");
  // It opens on the address, where Enter keeps the link; in the file search
  // it would link to the first file instead.
  await expect(address).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(link).toHaveAttribute("href", "Notes.md");
  await backIntoLink();
  await page.keyboard.press("ControlOrMeta+k");
  await address.fill("https://example.com/");
  await dialog.getByRole("button", { name: "Update link" }).click();
  await expect(page.locator(".tiptap p")).toHaveText("See Notes here.");
  await expect(link).toHaveCount(1);
  await expect(link).toHaveAttribute("href", "https://example.com/");

  // Changing the label replaces the linked words in place.
  await backIntoLink();
  await page.keyboard.press("ControlOrMeta+k");
  await dialog.getByRole("textbox", { name: "Link text" }).fill("the notes");
  await dialog.getByRole("button", { name: "Update link" }).click();
  await expect(page.locator(".tiptap p")).toHaveText("See the notes here.");
  await expect(link).toHaveText("the notes");

  await backIntoLink();
  await actions.getByRole("button", { name: "Edit", exact: true }).click();
  await dialog.getByRole("button", { name: "Remove link" }).click();
  await expect(link).toHaveCount(0);
  await expect(page.locator(".tiptap p")).toHaveText("See the notes here.");
  await expect(page.locator(".tiptap")).toBeFocused();
});

test("links open from the keyboard and from a touch-friendly action, and typing after a link stays plain", async ({
  page,
}) => {
  await openWriter(page);
  await importFiles(page, {
    "Draft.md": "Read [the notes](Notes.md)",
    "Notes.md": "Supporting notes.",
  });
  const title = page.getByRole("textbox", { name: "Document title" });
  await page.locator(".tiptap a").click();
  const actions = page.getByRole("toolbar", { name: "Link actions" });
  await expect(actions).toBeVisible();
  await expect(actions).toContainText("Notes.md");
  // The actions never take focus away from the text.
  await expect(page.locator(".tiptap")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(actions).toHaveCount(0);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  await expect(actions).toHaveCount(0);
  await page.keyboard.press(keys.documentEnd);
  await page.locator(".tiptap a").click();
  await expect(actions).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(title).toHaveValue("Notes");
  await page
    .getByRole("navigation", { name: "Documents" })
    .getByRole("button", { name: "Draft", exact: true })
    .click();
  await expect(title).toHaveValue("Draft");

  // The actions shown before opening Notes may still be fading out; Open
  // must be clicked on the ones this click brings up.
  await expect(actions).toHaveCount(0);
  await page.locator(".tiptap a").click();
  await actions.getByRole("button", { name: /^Open/ }).click();
  await expect(title).toHaveValue("Notes");
  await page
    .getByRole("navigation", { name: "Documents" })
    .getByRole("button", { name: "Draft", exact: true })
    .click();

  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  await expect(actions).toHaveCount(0);
  await page.keyboard.type(" and more.");
  await expect(page.locator(".tiptap a")).toHaveText("the notes");
});

test("each file keeps its own view, switched in the File menu", async ({
  page,
}) => {
  await openWriter(page);
  await importFiles(page, { "Draft.md": "Draft text.", "Notes.md": "Notes." });
  const title = page.getByRole("textbox", { name: "Document title" });
  const files = page.getByRole("navigation", { name: "Documents" });
  const source = page.getByRole("textbox", { name: "Markdown source editor" });
  const openFile = async (name: string) => {
    await files.getByRole("button", { name, exact: true }).click();
    await expect(title).toHaveValue(name);
  };
  // The Md button is gone from the formatting bar.
  await expect(page.locator(".formatbar")).not.toContainText("Md");
  await switchSource(page);
  await expect(source).toContainText("Draft text.");
  await openFile("Notes");
  await expect(page.locator(".tiptap")).toHaveText("Notes.");
  await openFile("Draft");
  await expect(source).toContainText("Draft text.");
  await waitForSave(page);
  await page.reload();
  await expect(title).toHaveValue("Draft");
  await expect(source).toContainText("Draft text.");
  await expect(
    viewsCard(page).getByRole("button", { name: /^Markdown/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await switchSource(page);
  await expect(page.locator(".tiptap")).toHaveText("Draft text.");
});

test("after a switch to Markdown and back the text has the focus", async ({
  page,
}) => {
  await openWriter(page);
  await importFiles(page, { "Draft.md": "Draft text." });
  const source = page.getByRole("textbox", { name: "Markdown source editor" });
  await switchSource(page);
  await expect(source).toBeFocused();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type(" Typed in Markdown.");
  await expect(source).toContainText("Draft text. Typed in Markdown.");
  await switchSource(page);
  const visual = page.locator(".tiptap");
  await expect(visual).toBeFocused();
  // Enter goes into the text, not to the switch.
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Typed after.");
  await expect(visual.locator("p")).toHaveText([
    "Draft text. Typed in Markdown.",
    "Typed after.",
  ]);
});

test("keys typed at once after a switch to Markdown or back go into the text", async ({
  page,
}) => {
  await openWriter(page);
  await importFiles(page, { "Draft.md": "Draft text." });
  const source = page.getByRole("textbox", { name: "Markdown source editor" });
  const visual = page.locator(".tiptap");
  await visual.click();
  await page.keyboard.press(keys.documentEnd);
  // The first switch waits for what it needs to load: typing goes on in
  // the text, and is there after the switch.
  const load = await holdRequests(page, /proofreadPlaces/);
  await switchSource(page);
  await page.keyboard.type(" One");
  await expect(visual).toHaveText("Draft text. One");
  load();
  await expect(source).toBeFocused();
  await page.keyboard.type(" two");
  await expect(source).toContainText("Draft text. One two");
  // Later ones take the focus as they are made, not a frame later.
  const release = await holdFrames(page);
  await switchSource(page);
  await page.keyboard.type(" three");
  await release();
  await expect(visual).toHaveText("Draft text. One two three");
});

test("the caret stays at the same words across a switch to Markdown and back", async ({
  page,
}) => {
  await openWriter(page);
  await importFiles(page, {
    "Draft.md": "First paragraph.\n\nOne **two** three.",
  });
  const source = page.getByRole("textbox", { name: "Markdown source editor" });
  const visual = page.locator(".tiptap");
  await visual.click();
  await page.keyboard.press(keys.documentEnd);
  // Just after "two", in the second paragraph.
  for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowLeft");
  await switchSource(page);
  await expect(source).toBeFocused();
  await page.keyboard.type("X");
  await expect(source).toContainText("One **two**X three.");
  await switchSource(page);
  await expect(visual).toBeFocused();
  await page.keyboard.type("Y");
  await expect(visual.locator("p")).toHaveText([
    "First paragraph.",
    "One twoXY three.",
  ]);
});

test("the caret at a paragraph's end stays there across a switch to Markdown and back", async ({
  page,
}) => {
  await openWriter(page);
  await importFiles(page, {
    "Draft.md": "First paragraph.\n\nSecond paragraph.",
  });
  const source = page.getByRole("textbox", { name: "Markdown source editor" });
  const visual = page.locator(".tiptap");
  // The end of the last paragraph.
  await visual.click();
  await page.keyboard.press(keys.documentEnd);
  await switchSource(page);
  await expect(source).toBeFocused();
  await page.keyboard.type("X");
  await expect(source).toContainText("Second paragraph.X");
  await switchSource(page);
  await expect(visual).toBeFocused();
  await page.keyboard.type("Y");
  await expect(visual.locator("p").last()).toHaveText("Second paragraph.XY");
  // The end of an earlier one.
  // Once the typing is told: the editor's redraw then can't put back the
  // caret it had over the move by keys.
  await waitForSave(page);
  await page.keyboard.press(keys.documentStart);
  await page.keyboard.press("End");
  await switchSource(page);
  await expect(source).toBeFocused();
  await page.keyboard.type("A");
  await expect(source).toContainText("First paragraph.A");
  await switchSource(page);
  await expect(visual).toBeFocused();
  await page.keyboard.type("B");
  await expect(visual.locator("p")).toHaveText([
    "First paragraph.AB",
    "Second paragraph.XY",
  ]);
});

test("a switch to Markdown still loading is dropped when another file opens", async ({
  page,
}) => {
  // The part that keeps the caret's place loads on the first switch: held
  // back here, as on a slow connection.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/src\/ui\/proofreadPlaces\.ts/, async (route) => {
    await held;
    await route.continue();
  });
  await openWriter(page);
  await importFiles(page, { "Draft.md": "Draft text.", "Notes.md": "Notes." });
  const title = page.getByRole("textbox", { name: "Document title" });
  const files = page.getByRole("navigation", { name: "Documents" });
  const source = page.getByRole("textbox", { name: "Markdown source editor" });
  await switchSource(page);
  await files.getByRole("button", { name: "Notes", exact: true }).click();
  await expect(title).toHaveValue("Notes");
  release();
  // Notes switches once, by its own press, and Draft not at all.
  await switchSource(page);
  await expect(source).toContainText("Notes.");
  await files.getByRole("button", { name: "Draft", exact: true }).click();
  await expect(title).toHaveValue("Draft");
  await expect(page.locator(".tiptap")).toHaveText("Draft text.");
});

test("a selection made as the view opens after a switch stays", async ({
  page,
}) => {
  await openWriter(page);
  await importFiles(page, { "Draft.md": "Draft text here." });
  await switchSource(page);
  const source = page.getByRole("textbox", { name: "Markdown source editor" });
  await expect(source).toBeFocused();
  // Frames are held back until the selection is made: nothing the switch
  // still does in one may move it.
  await page.evaluate(() => {
    const held: FrameRequestCallback[] = ((window as any).held = []);
    (window as any).frame = window.requestAnimationFrame;
    window.requestAnimationFrame = (callback) => held.push(callback);
  });
  await switchSource(page);
  const visual = page.locator(".tiptap");
  await expect(visual).toHaveText("Draft text here.");
  await page.evaluate(() => {
    const root = document.querySelector(".tiptap") as HTMLElement;
    root.focus();
    const text = root.querySelector("p")!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 6);
    range.setEnd(text, 10);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    window.requestAnimationFrame = (window as any).frame;
    for (const callback of (window as any).held) callback(performance.now());
  });
  await expect
    .poll(() => page.evaluate(() => getSelection()!.toString()))
    .toBe("text");
});

test("prices stay in the visual editor and Source-only files say why", async ({
  page,
}) => {
  await openWriter(page);
  await importFiles(page, { "Budget.md": "It cost $20, or $5-$10." });
  await expect(page.locator(".tiptap")).toHaveText("It cost $20, or $5-$10.");
  await switchSource(page);
  const source = page.getByRole("textbox", { name: "Markdown source editor" });
  await source.click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type(" Still $3.");
  const toggle = viewsCard(page).getByRole("button", { name: /^Markdown/ });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(toggle).toBeEnabled();
  await source.click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type(" Then $x$ math.");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(toggle).toBeDisabled();
  await expect(page.getByRole("note")).toContainText("Math needs");
});

// Not at the page's next frame, which a busy page paints late: a backup
// restored in between took the new name too.
test("Enter in the title saves the name at once, Esc drops it", async ({
  page,
}) => {
  await openWriter(page);
  const title = page.getByRole("textbox", { name: "Document title" });
  const release = await holdFrames(page);
  await title.fill("Renamed");
  await title.press("Enter");
  await expect(title).toHaveAttribute("title", "Renamed.md");
  await title.fill("Not this");
  await title.press("Escape");
  await expect(page.locator(".tiptap")).toBeFocused();
  await expect(title).toHaveValue("Renamed");
  await release();
  await page.keyboard.type("Text.");
  await expect(page.locator(".tiptap")).toHaveText("Text.");
  await expect(title).toHaveAttribute("title", "Renamed.md");
});

test("each list button applies its kind or removes it, and turns a list of the other kind into its own", async ({
  page,
}) => {
  await openWriter(page);
  await importFiles(page, {
    "Lists.md": "# Title\n\nFirst line\n\nSecond line\n\n## Gap\n\nThird line",
  });
  const button = (name: string) => page.getByRole("button", { name });
  const first = page.locator(".tiptap p", { hasText: "First line" });
  await first.click();
  // A bullet list, applied and then removed.
  await expect(button("Bullet list")).toHaveAttribute("aria-pressed", "false");
  await button("Bullet list").click();
  await expect(page.locator(".tiptap ul li")).toHaveText("First line");
  await expect(button("Bullet list")).toHaveAttribute("aria-pressed", "true");
  await button("Bullet list").click();
  await expect(page.locator(".tiptap ul")).toHaveCount(0);
  // The other kind turns the list into its own, and the writing keeps the
  // focus.
  await button("Bullet list").click();
  await button("Numbered list").click();
  await expect(page.locator(".tiptap ul")).toHaveCount(0);
  await expect(page.locator(".tiptap ol li")).toHaveText("First line");
  await expect(page.locator(".tiptap")).toBeFocused();
  await expect(button("Numbered list")).toHaveAttribute("aria-pressed", "true");
  await expect(button("Bullet list")).toHaveAttribute("aria-pressed", "false");
  // On the next line, it joins the list above.
  await page.locator(".tiptap p", { hasText: "Second line" }).click();
  await expect(button("Numbered list")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await button("Numbered list").click();
  await expect(page.locator(".tiptap ol li")).toHaveText([
    "First line",
    "Second line",
  ]);
  // In a bullet list made by its shortcut, the button shows a bullet list,
  // and the numbered list shortcut turns it into a numbered one.
  await page.locator(".tiptap p", { hasText: "Third line" }).click();
  // The caret has left the numbered list before the shortcut is pressed.
  await expect(button("Numbered list")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  const mod = (await appOnMac(page)) ? "Meta" : "Control";
  await page.keyboard.press(`${mod}+Shift+Digit8`);
  await expect(page.locator(".tiptap ul li")).toHaveText("Third line");
  await expect(button("Bullet list")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press(`${mod}+Shift+Digit7`);
  await expect(page.locator(".tiptap ul")).toHaveCount(0);
  await expect(button("Numbered list")).toHaveAttribute("aria-pressed", "true");
});

test("in a list inside a list of the other kind, the list button follows the inner list", async ({
  page,
}) => {
  await openWriter(page);
  await importFiles(page, {
    "Nested.md": "1. Outer one\n   - Inner\n2. Outer two\n",
  });
  await page.locator(".tiptap ul p", { hasText: "Inner" }).click();
  const bullets = page.getByRole("button", { name: "Bullet list" });
  await expect(bullets).toHaveAttribute("aria-pressed", "true");
  await bullets.click();
  // Only the inner bullet goes; the numbered list stays.
  await expect(page.locator(".tiptap ul")).toHaveCount(0);
  await expect(page.locator(".tiptap ol > li")).toHaveCount(3);
  await expect(
    page.getByRole("button", { name: "Numbered list" }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("formatting buttons follow the caret, not only text selections", async ({
  page,
}) => {
  await openWriter(page);
  await importFiles(page, { "Marks.md": "# Title\n\nplain **strong** tail" });
  const bold = page.getByRole("button", { name: "Bold", exact: true });
  const style = page.getByRole("combobox", { name: "Text style" });
  await page.locator(".tiptap strong").click();
  await expect(bold).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press(keys.lineStart);
  await expect(bold).toHaveAttribute("aria-pressed", "false");
  await expect(style).toHaveText("Aa");
  await expect(style).toHaveAccessibleName("Text style: Normal text");
  await page.keyboard.press("ArrowUp");
  await expect(style).toHaveText("H1");
  await expect(style).toHaveAccessibleName("Text style: Heading 1");
  await page.keyboard.press("ArrowDown");
  await page.getByRole("button", { name: "Numbered list" }).click();
  await expect(page.locator(".tiptap ol li")).toHaveText("plain strong tail");
  await expect(
    page.getByRole("button", { name: "Numbered list" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type("A quotation");
  await page.getByRole("button", { name: "Quote", exact: true }).click();
  await expect(page.locator(".tiptap blockquote")).toHaveText("A quotation");
  await expect(
    page.getByRole("button", { name: "Quote", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("phones open to the document with a compact panel", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await openWriter(page);
  await expect(page.getByRole("dialog", { name: "Files" })).toHaveCount(0);
  await expect(page.locator(".tiptap")).toBeVisible();
  const fits = await page.evaluate(() => {
    const bar = document.querySelector(".formatbar")!;
    return (
      bar.scrollWidth <= bar.clientWidth + 1 &&
      bar.getBoundingClientRect().right <= innerWidth &&
      document.documentElement.scrollWidth <= innerWidth
    );
  });
  expect(fits).toBe(true);
  // Common phone widths keep the panel to one compact row.
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const bar = await page.locator(".formatbar").boundingBox();
    expect(bar!.height).toBeLessThan(52);
    expect(bar!.x + bar!.width).toBeLessThanOrEqual(width);
  }
});

test("focus mode removes the top bar, and find returns to the text", async ({
  page,
}) => {
  await openWriter(page);
  await page.locator(".tiptap").fill("A quiet focused paragraph.");
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(page.locator(".topbar")).toHaveCount(0);
  const exit = page.getByRole("button", { name: /Exit focus/ });
  await expect(exit).toBeVisible();
  // Focus mode keeps only the writing; word count and save state return with
  // the top bar.
  await expect(page.locator(".document-status")).toHaveCount(0);
  await exit.click();
  await expect(page.locator(".topbar")).toBeVisible();
  // Full screen goes after focus mode's move; until then a browser keeps
  // Esc to itself.
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(false);

  await page.keyboard.press("ControlOrMeta+f");
  await page.getByRole("textbox", { name: "Find in document" }).fill("quiet");
  await page.keyboard.press("Escape");
  await expect(page.locator(".tiptap")).toBeFocused();
  await page.keyboard.type("calm");
  await expect(page.locator(".tiptap")).toHaveText("A calm focused paragraph.");
});

test("focus mode moves everything else off the screen and the paper fills it, then brings it all back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWriter(page);
  // The move itself, in a window that keeps its size.
  await focusWithoutFullScreen(page);
  await page.locator(".tiptap").fill("A quiet focused paragraph.");
  // Each copy is noted as it comes and goes.
  await page.evaluate(() => {
    const log: { name: string; added: number; gone?: number }[] = [];
    (window as unknown as { copies: typeof log }).copies = log;
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes)
          if (node instanceof HTMLElement && node.matches(".focus-copy"))
            log.push({ name: node.className, added: performance.now() });
        for (const node of record.removedNodes)
          if (node instanceof HTMLElement && node.matches(".focus-copy")) {
            const entry = log.find((x) => x.name === node.className && !x.gone);
            if (entry) entry.gone = performance.now();
          }
      }
    }).observe(document.querySelector(".app")!, {
      childList: true,
      subtree: true,
    });
  });
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(page.locator(".app")).toHaveClass(/focus-mode/);
  // What leaves slides off the screen as a copy, gone once it is out, not
  // before.
  await animationsDone(page);
  await expect(page.locator(".focus-copy")).toHaveCount(0);
  const copies = await page.evaluate(
    () =>
      (
        window as unknown as {
          copies: { name: string; added: number; gone?: number }[];
        }
      ).copies,
  );
  for (const kind of ["sidebar", "views-card", "topbar"]) {
    const copy = copies.find((c) => c.name.split(" ").includes(kind));
    expect(copy, kind).toBeDefined();
    expect(copy!.gone! - copy!.added, kind).toBeGreaterThan(300);
  }
  for (const gone of [".sidebar", ".files-strip", ".views-card", ".topbar"])
    await expect(page.locator(gone), gone).toHaveCount(0);
  // The writing area is all paper, from edge to edge.
  const look = await page.evaluate(() => {
    const main = document.querySelector(".main")!.getBoundingClientRect();
    return {
      main: { left: main.left, width: main.width },
      paper: getComputedStyle(document.querySelector(".main")!).backgroundColor,
      sheet: getComputedStyle(document.querySelector("article.document")!)
        .backgroundColor,
    };
  });
  expect(look.main).toEqual({ left: 0, width: 1280 });
  expect(look.paper).toBe(look.sheet);

  await page.keyboard.press("Escape");
  await expect(page.locator(".topbar")).toBeVisible();
  await expect(page.locator(".views-card")).toBeVisible();
  await animationsDone(page);
  await expect(page.locator(".main")).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
});

test("going into focus mode and out, the writing starts the move where it was, and the sheet is one paper", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWriter(page);
  // The move itself, in a window that keeps its size.
  await focusWithoutFullScreen(page);
  // Long enough to scroll, and scrolled: the sheet runs up under the header.
  await page
    .locator(".tiptap")
    .fill(
      Array.from({ length: 40 }, () => "A quiet focused paragraph.").join("\n"),
    );
  await page.locator(".document-scroll").evaluate((el) => el.scrollTo(0, 400));
  // Where the first line is just before the key, and as the move starts;
  // and whether the sheet draws its own paper then.
  const firstFrame = async (key: string) => {
    await page.evaluate(() => {
      const w = window as unknown as { first: unknown };
      w.first = null;
      const line = () =>
        document.querySelector(".tiptap > *")!.getBoundingClientRect().top;
      const go = (e: KeyboardEvent) => {
        if (!["f", "escape"].includes(e.key.toLowerCase())) return;
        removeEventListener("keydown", go, true);
        // A move still on its way stops here, until the next one takes
        // over; and the next one holds still at its start, however late
        // the first frame comes.
        document
          .getAnimations()
          .filter((a) => a.id === "focus-motion")
          .forEach((a) => a.pause());
        const animate = Element.prototype.animate;
        const made: Animation[] = [];
        Element.prototype.animate = function (...args) {
          const a = animate.apply(this, args);
          a.pause();
          made.push(a);
          return a;
        };
        const app = document.querySelector(".app")!;
        const was = app.classList.contains("focus-mode");
        const before = line();
        const view = document
          .querySelector(".document-scroll")!
          .getBoundingClientRect().top;
        const frame = () => {
          // Once the key has changed focus mode, which may take a frame.
          if (app.classList.contains("focus-mode") === was)
            return requestAnimationFrame(frame);
          // As the move starts, whenever this frame comes.
          Element.prototype.animate = animate;
          const sheet = document.querySelector("article.document")!;
          w.first = {
            moved: Math.abs(Math.round(line() - before)),
            paper: getComputedStyle(sheet).backgroundColor,
            spread: !!document.querySelector(".focus-paper"),
            // Not over the header, which the sheet was under.
            underHeader:
              parseFloat(
                getComputedStyle(
                  document.querySelector(".focus-paper") ?? document.body,
                ).clipPath.replace("inset(", ""),
              ) <
              view - 1,
          };
          made.forEach((a) => a.play());
        };
        requestAnimationFrame(frame);
      };
      addEventListener("keydown", go, true);
    });
    await page.keyboard.press(key);
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { first: unknown }).first),
      )
      .toEqual({
        moved: 0,
        paper: "rgba(0, 0, 0, 0)",
        spread: true,
        underHeader: false,
      });
    await animationsDone(page);
  };
  await firstFrame("ControlOrMeta+Shift+f");
  await expect(page.locator(".app")).toHaveClass(/focus-mode/);
  // Its scrollbar runs down the window's right edge, the sheet still in
  // the middle.
  expect(
    await page.evaluate(() => {
      const scroll = document.querySelector(".document-scroll")!;
      const sheet = document
        .querySelector("article.document")!
        .getBoundingClientRect();
      return {
        right: Math.round(scroll.getBoundingClientRect().right),
        middle: Math.round(sheet.left + sheet.width / 2),
      };
    }),
  ).toEqual({ right: 1280, middle: 640 });
  await firstFrame("Escape");
  await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);
  await expect(page.locator(".focus-paper")).toHaveCount(0);
  // Back in while still on the way out: the move turns from where things
  // are.
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(page.locator(".app")).toHaveClass(/focus-mode/);
  await animationsDone(page);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  await firstFrame("ControlOrMeta+Shift+f");
  await expect(page.locator(".app")).toHaveClass(/focus-mode/);
});

test("panels beside the sheet leave focus mode's way with the views card, and come back that way", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWriter(page);
  await page.locator(".tiptap").fill("A quiet focused paragraph.");
  // Find has loaded: until then another field stands in for it
  // (lazy-parts.spec.ts), and gives way to it in the middle of its move.
  await page.keyboard.press("ControlOrMeta+f");
  await expect(page.locator(".find-status")).toBeAttached();
  await page.keyboard.press("Escape");
  await expect(page.locator(".document-find")).toHaveCount(0);
  // Each panel (or a copy of it) as it is put on the page, with where its
  // move goes from and to, and how far the app itself is scrolled in any
  // frame drawn meanwhile.
  await page.evaluate(() => {
    const w = window as unknown as { seen: string[] };
    w.seen = [];
    const main = document.querySelector(".main")!;
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (
            node instanceof HTMLElement &&
            node.matches(".history-panel, .document-find")
          )
            // Once its move is set up, just after.
            queueMicrotask(() => {
              const move = node
                .getAnimations()
                .find((a) => a.id === "focus-motion");
              const frames = (move?.effect as KeyframeEffect | null)
                ?.getKeyframes()
                .map((k) => k.translate);
              const kind = node.classList.contains("focus-copy")
                ? "copy"
                : "panel";
              const real = main.querySelector(
                ":scope > .history-panel:not(.focus-copy)",
              );
              w.seen.push(
                `${kind} ${frames?.join(" to ")}` +
                  (kind === "copy" && real
                    ? ` real ${getComputedStyle(real).opacity}`
                    : ""),
              );
            });
    }).observe(main, { childList: true });
    const app = document.querySelector(".app")!;
    const frame = () => {
      if (app.scrollLeft) w.seen.push(`scroll ${app.scrollLeft}`);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  const seen = () =>
    page.evaluate(() => (window as unknown as { seen: string[] }).seen);

  await page.keyboard.press("ControlOrMeta+Alt+Shift+h");
  await expect(page.locator(".history-panel")).toBeVisible();
  await animationsDone(page);
  const forget = () =>
    page.evaluate(() => {
      (window as unknown as { seen: string[] }).seen = [];
    });
  await forget();
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(page.locator(".app")).toHaveClass(/focus-mode/);
  // A copy of version history goes off to the right; the panel itself,
  // closing, isn't seen on the way.
  await expect.poll(seen).toEqual([expect.stringMatching(/^copy /)]);
  const [copy] = await seen();
  const [from, after] = copy.replace(/^copy /, "").split(" to ");
  const [to, real] = after.split(" real ");
  expect(parseFloat(from)).toBe(0);
  expect(parseFloat(to)).toBeGreaterThan(300);
  expect(real).toBe("0");
  await animationsDone(page);
  await expect(page.locator(".history-panel")).toHaveCount(0);

  // Find, opened from focus mode, ends it and comes in from the right with
  // version history (which was open before), without the app scrolling to
  // it on the way.
  await forget();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);
  await expect(page.locator(".document-find input").first()).toBeFocused();
  await expect(page.locator(".history-panel")).toBeVisible();
  await animationsDone(page);
  const came = await seen();
  expect(came).toHaveLength(2);
  for (const panel of came) {
    const [start, end] = panel.replace(/^panel /, "").split(" to ");
    expect(parseFloat(start)).toBeGreaterThan(300);
    expect(parseFloat(end)).toBe(0);
  }
});

test("the formatting bar, and Exit focus in focus mode, fade once the mouse rests and come back when it moves", async ({
  page,
}) => {
  await openWriter(page);
  const bar = page.locator(".formatbar");
  await page.mouse.move(300, 300);
  await expect(bar).not.toHaveAttribute("data-resting");
  await expect(bar).toHaveAttribute("data-resting", "true", {
    timeout: 8000,
  });
  await expect(bar).toHaveCSS("opacity", "0");
  await page.mouse.move(320, 310);
  await expect(bar).not.toHaveAttribute("data-resting");
  await expect(bar).toHaveCSS("opacity", "1");

  // Focus mode starts with it and Exit focus away; the mouse brings them
  // back.
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+Shift+f");
  const exit = page.getByRole("button", { name: /^Exit focus/ });
  await expect(bar).toHaveAttribute("data-resting", "true");
  await expect(exit).toHaveCSS("opacity", "0");
  await page.mouse.move(340, 320);
  await expect(bar).not.toHaveAttribute("data-resting");
  await expect(bar).toHaveCSS("opacity", "1");
  await expect(exit).toHaveCSS("opacity", "1");
});

test("browser Ctrl/⌘+S confirms the device save instead of downloading", async ({
  page,
}) => {
  await openWriter(page);
  await page.locator(".tiptap").fill("Saved words.");
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.waitForTimeout(300);
  expect(downloads).toBe(0);
});

test("word count ignores Markdown syntax and an emptied title restores the name", async ({
  page,
}) => {
  await openWriter(page);
  await importFiles(page, {
    "Counted.md": "# Opening\n\n- one\n- [two](Other.md)",
  });
  await expect(page.locator(".document-status")).toContainText("3 words");
  // Selecting text shows how many of those words are selected.
  await page.locator(".tiptap li").first().click();
  await page.keyboard.press("ControlOrMeta+a");
  await expect(page.locator(".word-count")).toHaveText("3 of 3 words");
  await page.locator(".tiptap h1").click();
  await page.keyboard.press(keys.lineStart);
  await page.keyboard.press(keys.selectToLineEnd);
  await expect(page.locator(".word-count")).toHaveText("1 of 3 words");
  await page.locator(".tiptap h1").click();
  await expect(page.locator(".word-count")).toHaveText("3 words");
  const title = page.getByRole("textbox", { name: "Document title" });
  await title.fill("");
  await title.press("Enter");
  await expect(title).toHaveValue("Counted");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("deleting a linked file for good names the files that link to it", async ({
  page,
}) => {
  await openWriter(page);
  await importFiles(page, {
    "Draft.md": "See [notes](Notes.md).",
    "Notes.md": "Supporting notes.",
  });
  await page
    .getByRole("button", { name: "File actions: Notes", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  // In the trash it can come back, and the links with it: no warning.
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("“Notes” stays there for 30 days.");
  await expect(dialog).not.toContainText("link");
  // Without room there, it would be gone for good.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === "faden-trash")
        throw new DOMException("Full.", "QuotaExceededError");
      return put.apply(this, args);
    };
  });
  await dialog.getByRole("button", { name: "Move to Trash" }).click();
  await expect(
    page.getByRole("dialog", { name: "Delete for good?" }),
  ).toContainText("“Draft” links to it. That link will stop working.");
});

test("Markdown has no formatting bar, and the usual page has it back as it was chosen", async ({
  page,
}) => {
  await openWriter(page);
  const bar = page.locator(".formatbar");
  const formatting = viewsCard(page).getByRole("button", {
    name: "Formatting",
  });
  const source = page.getByRole("textbox", { name: "Markdown source editor" });
  await expect(bar).toBeVisible();
  for (const shown of [1, 0]) {
    await switchSource(page);
    await expect(source).toBeFocused();
    await expect(bar).toHaveCount(0);
    await expect(formatting).toHaveCount(0);
    await switchSource(page);
    await expect(page.locator(".tiptap")).toBeFocused();
    await expect(bar).toHaveCount(shown);
    await expect(formatting).toHaveAttribute("aria-pressed", String(!!shown));
    if (shown) await formatting.click();
  }
});

test("text styles typed in Markdown show on the usual page, and come back from it", async ({
  page,
}) => {
  await openWriter(page);
  await page.locator(".tiptap").click();
  await switchSource(page);
  const source = page.getByRole("textbox", { name: "Markdown source editor" });
  await expect(source).toBeFocused();
  const markdown = [
    "## Tom & Jerry",
    "Mr. Smith **was *very* late** [sic].",
    "1. one\n   - inner\n2. two",
    "> quoted `a < b`",
    "The last line.",
  ].join("\n\n");
  await page.keyboard.insertText(markdown);
  await switchSource(page);
  const text = page.locator(".tiptap");
  await expect(text.locator("h2")).toHaveText("Tom & Jerry");
  await expect(text.locator("> p")).toHaveText([
    "Mr. Smith was very late [sic].",
    "The last line.",
  ]);
  await expect(text.locator("strong em")).toHaveText("very");
  await expect(text.locator("ol > li")).toHaveCount(2);
  await expect(text.locator("ol > li > ul > li")).toHaveText("inner");
  await expect(text.locator("blockquote code")).toHaveText("a < b");
  // Changed on the usual page, then in Markdown, and back again.
  await expect(text).toBeFocused();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type(" more");
  await switchSource(page);
  await expect(source).toContainText("The last line. more");
  await expect(source).toContainText("   - inner");
  await expect(source).toBeFocused();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type(" *end*");
  await switchSource(page);
  await expect(text.locator("> p em")).toHaveText(["very", "end"]);
  await expect(text.locator("h2")).toHaveText("Tom & Jerry");
  await expect(text.locator("ol > li > ul > li")).toHaveText("inner");
});

test("text that starts like a Markdown mark stays text through a visit to Markdown", async ({
  page,
}) => {
  await openWriter(page);
  const text = page.locator(".tiptap");
  await text.click();
  // Through ProseMirror's own paste handling: Firefox ignores a synthetic
  // paste event's clipboard data.
  await text.evaluate((el) =>
    (
      el as HTMLElement & {
        editor: { view: { pasteText(text: string): boolean } };
      }
    ).editor.view.pasteText(
      "1986. A year\n# x\n- x\n---\n    Indented\nMr. Smith, 3.5 km",
    ),
  );
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.insertText("- b");
  const lines = [
    "1986. A year",
    "# x",
    "- x",
    "---",
    "    Indented",
    "Mr. Smith, 3.5 km- b",
  ];
  const texts = () =>
    text.locator("> p").evaluateAll((all) => all.map((p) => p.textContent));
  await expect.poll(texts).toEqual(lines);
  await expect(page.locator(".document-status")).toContainText("11 words");
  await switchSource(page);
  const source = page.getByRole("textbox", { name: "Markdown source editor" });
  await expect(source).toBeFocused();
  await expect(source).toContainText("1986\\. A year");
  await expect(source).toContainText("Mr. Smith, 3.5 km");
  // The caret stayed at the end of the text.
  await page.keyboard.type(" more");
  await switchSource(page);
  await expect(text).toBeFocused();
  lines[5] += " more";
  await expect.poll(texts).toEqual(lines);
  await expect(text.locator("ol, ul, h1, h2, hr, pre")).toHaveCount(0);
  await expect(page.locator(".document-status")).toContainText("12 words");
});

test("a file saved before such text was escaped opens as it was, unchanged until it is edited", async ({
  page,
}) => {
  await openWriter(page);
  const at = "2026-01-02T03:04:05.000Z";
  const markdown = "1986. A year\n\nThe end";
  // As an earlier release saved it: the page's own content, and Markdown
  // that reads as a list.
  await page.evaluate(
    ({ at, markdown }) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("keyval", "readwrite");
          tx.objectStore("keyval").clear();
          tx.objectStore("keyval").put(
            {
              version: 1,
              id: "w",
              docs: [
                {
                  id: "essay",
                  title: "Essay",
                  folder: "",
                  markdown,
                  content: {
                    type: "doc",
                    content: markdown.split("\n\n").map((text) => ({
                      type: "paragraph",
                      content: [{ type: "text", text }],
                    })),
                  },
                  updated: at,
                  comments: [],
                  proposals: [],
                  translations: {},
                  chat: [],
                },
              ],
              folders: [],
              sources: [],
              settings: {
                context: "",
                style: "",
                instructions: "",
                language: "",
                openToLibrary: false,
                fontSize: 20,
              },
              activeId: "essay",
              chat: [],
            },
            "margin.workspace.v1",
          );
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    { at, markdown },
  );
  await page.reload();
  const text = page.locator(".tiptap");
  await expect(text.locator("> p")).toHaveText(["1986. A year", "The end"]);
  await waitForSave(page);
  const saved = async () => (await savedWorkspace(page)).docs[0];
  expect(await saved()).toMatchObject({ markdown, updated: at });
  await text.getByText("The end").click();
  await page.keyboard.press("End");
  await page.keyboard.type(".");
  await expect
    .poll(async () => (await saved()).markdown)
    .toBe("1986\\. A year\n\nThe end.");
  await expect(text.locator("> p")).toHaveText(["1986. A year", "The end."]);
});

test("the file panel keeps its actions in one row, files drag into folders, and the title lives in the top bar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWriter(page);
  await importFiles(page, { "Chapter.md": "Some words." });

  // The name is the editable title, without the extension, and the document
  // itself starts with the writing.
  const title = page.getByRole("textbox", { name: "Document title" });
  await expect(title).toHaveValue("Chapter");
  await expect(page.locator(".topbar")).not.toContainText(".md");
  // The field fits its name instead of cutting it short.
  expect(
    await title.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(0);
  await expect(page.locator(".document .document-title")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Back" })).toHaveCount(0);
  expect(
    px(await title.evaluate((el) => getComputedStyle(el).fontSize)),
  ).toBeGreaterThanOrEqual(16);
  await expect(page.locator(".topbar .document-status")).toHaveText(/^2 words/);
  // A successful save stays quiet; the state is still announced.
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await expect(page.locator(".save-indicator")).toHaveClass(/sr-only/);
  await expect(page.locator(".editor-footer")).toHaveCount(0);

  // The search has its own line; new folder and new file share the
  // Library heading's line under it.
  const search = page.getByRole("textbox", { name: "Search files" });
  await expect(search).toHaveAttribute("placeholder", "Search");
  const heading = page.locator(".tree-heading");
  await expect(heading).toContainText("Library");
  const headingBox = (await heading.boundingBox())!;
  expect(headingBox.y).toBeGreaterThan((await search.boundingBox())!.y);
  for (const name of ["New folder", "New file"]) {
    const box = (await heading
      .getByRole("button", { name, exact: true })
      .boundingBox())!;
    expect(
      Math.abs(box.y + box.height / 2 - (headingBox.y + headingBox.height / 2)),
    ).toBeLessThan(6);
  }
  await expect(page.getByText("Files", { exact: true })).toHaveCount(0);

  // The file menu sits at the right end of the top bar.
  const menuBox = (await page
    .getByRole("button", { name: "File menu", exact: true })
    .boundingBox())!;
  const redoBox = (await page
    .locator(".topbar")
    .getByRole("button", { name: /^Redo/ })
    .boundingBox())!;
  expect(menuBox.x).toBeGreaterThan(redoBox.x);

  // Typing a search gives it the whole row, wider but no taller.
  const restingHeight = (await page.locator(".file-search").boundingBox())!
    .height;
  await search.fill("words");
  expect((await page.locator(".file-search").boundingBox())!.height).toBe(
    restingHeight,
  );
  await expect(page.getByRole("button", { name: "New file" })).toHaveCount(0);
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(page.getByRole("button", { name: "New file" })).toBeVisible();

  // The actions button sits inside its row, with a short tooltip.
  const tree = page.getByRole("navigation", { name: "Documents" });
  const row = page.locator(".tree-row").filter({ hasText: "Chapter" });
  await row.getByRole("button", { name: "File actions: Chapter" }).hover();
  await expect(page.getByRole("tooltip")).toHaveText("More");
  const rowBox = (await row.boundingBox())!;
  const actionsBox = (await row
    .getByRole("button", { name: "File actions: Chapter" })
    .boundingBox())!;
  expect(actionsBox.x + actionsBox.width).toBeLessThanOrEqual(
    rowBox.x + rowBox.width,
  );
  // After a click the actions hide again once the pointer leaves the row.
  const rowActions = row.getByRole("button", { name: "File actions: Chapter" });
  await row.getByRole("button", { name: "Chapter", exact: true }).click();
  await page.mouse.move(700, 400);
  await expect(rowActions).toHaveCSS("opacity", "0");
  await row.hover();
  await expect(rowActions).toHaveCSS("opacity", "1");

  // Dragging a file onto a folder moves it there.
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await page.keyboard.type("Drafts");
  await page.keyboard.press("Enter");
  const folder = page.locator(".tree-row").filter({ hasText: "Drafts" });
  await row.dragTo(folder);
  // One level in: rows step in 16px a level.
  await expect(row).toHaveCSS("padding-left", "16px");
  await expect(title).toHaveAttribute("title", "Drafts/Chapter.md");
  await expect(
    tree.getByRole("button", { name: "Chapter", exact: true }),
  ).toBeVisible();
});

test("the section rail names each heading on hover and jumps to it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openWriter(page);
  const prose = "Words that fill the page with prose. ".repeat(40);
  await importFiles(page, {
    "Novel.md": ["Part one", "The harbour", "Night shift", "Winter"]
      .map((title, i) => `${i ? "##" : "#"} ${title}\n\n${prose}`)
      .join("\n\n"),
  });
  const rail = page.getByRole("navigation", { name: "Sections" });
  await expect(rail.getByRole("button")).toHaveCount(4);
  await expect(rail.locator("[aria-current]")).toHaveAccessibleName("Part one");

  const winter = rail.getByRole("button", { name: "Winter" });
  await winter.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Winter");
  // The mark grows with a short transition, so wait for it to settle.
  await expect
    .poll(() =>
      winter.locator("span").evaluate((el) => el.getBoundingClientRect().width),
    )
    .toBeGreaterThan(20);

  await winter.click();
  // The jump is quick: the heading reaches the top within a short moment.
  await expect
    .poll(
      async () =>
        Math.abs(
          (await page.evaluate(
            () =>
              document.querySelectorAll(".tiptap h2")[2].getBoundingClientRect()
                .top -
              document
                .querySelector(".document-scroll")!
                .getBoundingClientRect().top,
          )) - 32,
        ),
      { timeout: 1000 },
    )
    .toBeLessThan(4);
  await expect(rail.locator("[aria-current]")).toHaveAccessibleName("Winter");
  await expect(page.locator(".tiptap")).toBeFocused();
  await page.keyboard.type(" ends");
  await expect(page.locator(".tiptap h2").last()).toHaveText("Winter ends");

  // Phones keep the full width for the text.
  await page.setViewportSize({ width: 390, height: 740 });
  await expect(rail).toBeHidden();
});

test("the header is as wide as the sheet, which ends just above the window's bottom, keeps clear of the section marks and moves aside for find", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("## One\nA short note.\n## Two\nAnother.");
  await expect(page.locator(".tiptap h2")).toHaveCount(2);
  await expect(page.locator(".section-nav")).toBeVisible();
  const edges = () =>
    page.evaluate(() => {
      const box = (selector: string) =>
        document.querySelector(selector)!.getBoundingClientRect();
      const header = box(".topbar");
      const sheet = box(".document");
      const text = box(".tiptap");
      return {
        left: Math.round(sheet.left - header.left),
        right: Math.round(sheet.right - header.right),
        // The line width setting still sets the text column.
        text: Math.round(text.width),
        bottom: Math.round(window.innerHeight - sheet.bottom),
        findGap: document.querySelector(".document-find")
          ? Math.round(box(".document-find").left - sheet.right)
          : null,
        // The section marks stay on the desk, left of the sheet.
        marksClear: box(".section-nav").right <= sheet.left,
      };
    });
  expect(await edges()).toEqual({
    left: 0,
    right: 0,
    text: 660,
    bottom: 24,
    findGap: null,
    marksClear: true,
  });

  await page.keyboard.press("ControlOrMeta+f");
  await expect(
    page.getByRole("textbox", { name: "Find in document", exact: true }),
  ).toBeFocused();
  // Find opens beside the views card, which keeps its 52px column; the
  // panel sits 10px from it.
  await expect.poll(edges).toEqual({
    left: 0,
    right: 0,
    text: 472,
    bottom: 24,
    findGap: 64,
    marksClear: true,
  });

  // A narrow window with the file list and find open: the desk and the
  // sheet's margins give way, and the text keeps the width the old
  // layout gave it, less the views card's column (52px, 12px of it given
  // back by the panel's place beside the card).
  await page.setViewportSize({ width: 760, height: 800 });
  await expect
    .poll(edges)
    .toMatchObject({ left: 0, right: 0, text: 134, findGap: 12 });
});

test("the formatting bar is a card with serif Bold and Italic letters and one button per list kind, and Undo and Redo move to the header", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  const bar = page.locator(".formatbar");
  const bold = bar.getByRole("button", { name: "Bold" });
  await expect(bar).toHaveCSS("border-radius", "2px");
  await expect(bold).toHaveText("B");
  await expect(bar.getByRole("button", { name: "Italic" })).toHaveText("I");
  await expect(bold).toHaveCSS("height", "28px");
  // The text style is divided from the inline formatting.
  await expect(bar.locator('[data-slot="separator"]:visible')).toHaveCount(1);

  // Scrolled to the end, the last line sits 24px above the bar.
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("A line\n".repeat(40) + "The end");
  const gap = () =>
    page.evaluate(() => {
      const scroller = document.querySelector(".document-scroll")!;
      scroller.scrollTop = scroller.scrollHeight;
      const last = document.querySelector(".tiptap")!.lastElementChild!;
      const bar = document.querySelector(".formatbar")!;
      return Math.round(
        bar.getBoundingClientRect().top - last.getBoundingClientRect().bottom,
      );
    });
  await expect.poll(gap).toBe(24);

  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("A line");
  await page.keyboard.press("ControlOrMeta+a");
  await bold.click();
  await expect(bold).toHaveAttribute("aria-pressed", "true");

  const header = page.locator(".topbar");
  await expect(bar.getByRole("button", { name: "Undo" })).toHaveCount(0);
  const undo = header.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeEnabled();
  await undo.hover();
  await expect(page.getByRole("tooltip")).toHaveText(/^Undo \(.+Z\)$/);
  await undo.click();
  await expect(bold).toHaveAttribute("aria-pressed", "false");
  await header.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(bold).toHaveAttribute("aria-pressed", "true");

  // One button for each kind of list, with no menu.
  await expect(bar.getByRole("button", { name: "List kinds" })).toHaveCount(0);
  await page.locator(".tiptap p").first().click();
  // Redo's tooltip, closed when the pointer left it, has faded out.
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  const numbered = bar.getByRole("button", { name: "Numbered list" });
  await numbered.hover();
  await expect(page.getByRole("tooltip")).toHaveText(/^Numbered list \(.+7\)$/);
  await numbered.click();
  await expect(numbered).toHaveAttribute("aria-pressed", "true");
  const bullets = bar.getByRole("button", { name: "Bullet list" });
  await expect(bullets).toHaveAttribute("aria-pressed", "false");
  await bullets.click();
  await expect(bullets).toHaveAttribute("aria-pressed", "true");
  await expect(numbered).toHaveAttribute("aria-pressed", "false");

  // Phones keep the icons, and the list kinds fold into one Lists button
  // (phone-bars.spec.ts tests it).
  await page.setViewportSize({ width: 390, height: 740 });
  await expect(bold.locator("svg")).toBeVisible();
  await expect(header.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await expect(bar.getByRole("button", { name: "Lists" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "List kinds" })).toHaveCount(0);
});

test("the title shows a pencil, every underlined field has the same stroke, toggles share one fill, and rings show only for the keys", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  const title = page.getByRole("textbox", { name: "Document title" });
  const search = page.getByRole("textbox", { name: "Search files" });
  await expect(title).toBeVisible();
  // A tooltip closes as soon as the pointer leaves its button, even onto
  // the tooltip itself.
  const fileMenuButton = page.getByRole("button", { name: "File menu" });
  await fileMenuButton.hover();
  const tip = page.locator('[data-slot="tooltip-content"]');
  await expect(tip).toBeVisible();
  const tipBox = (await tip.boundingBox())!;
  await page.mouse.move(
    tipBox.x + tipBox.width / 2,
    tipBox.y + tipBox.height / 2,
    { steps: 4 },
  );
  await expect(tip).toHaveCount(0);
  // Scrolled to the top, the sheet starts 8px under the 52px header, and
  // the views card lines up with it.
  expect(
    await page.evaluate(() => {
      const box = (selector: string) =>
        document.querySelector(selector)!.getBoundingClientRect();
      return {
        header: Math.round(box(".topbar").height),
        gap: Math.round(box(".document").top - box(".topbar").bottom),
        card: Math.round(
          box(".views-card .panel-strip-group").top - box(".document").top,
        ),
      };
    }),
  ).toEqual({ header: 52, gap: 8, card: 0 });
  const pencil = () =>
    title.evaluate((input) => {
      const style = getComputedStyle(input.parentElement!, "::before");
      return { opacity: style.opacity, pointer: style.pointerEvents };
    });
  const underline = (field: typeof title) =>
    field.evaluate(
      (el) =>
        getComputedStyle(el.closest(".file-search") ?? el).borderBottomColor,
    );

  // The pencil is only a hint: hidden at rest, shown on hover, fainter
  // while editing, never hit.
  expect(await pencil()).toEqual({ opacity: "0", pointer: "none" });
  await title.hover();
  await expect.poll(pencil).toEqual({ opacity: "1", pointer: "none" });
  // The title's underline on hover is the search's at rest.
  const stroke = await underline(search);
  await expect.poll(() => underline(title)).toBe(stroke);
  // While editing it stays, fainter, and the underline takes the focus
  // color.
  await title.click();
  await page.mouse.move(640, 500);
  await expect.poll(pencil).toEqual({ opacity: "0.6", pointer: "none" });
  const focused = await underline(title);
  expect(focused).not.toBe(stroke);
  await page.keyboard.press("Escape");
  await search.click();
  await expect.poll(() => underline(search)).toBe(focused);
  await page.locator(".tiptap").click();

  // One toggle fill: Bold pressed on the bar, find on in the views card
  // and the word count while its panel is open, with no raised tile.
  const fill = (el: Locator) =>
    el.evaluate((node) => getComputedStyle(node).backgroundColor);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("A line");
  await page.keyboard.press("ControlOrMeta+a");
  const bold = page.locator(".formatbar").getByRole("button", { name: "Bold" });
  await bold.click();
  await expect(bold).toHaveAttribute("aria-pressed", "true");
  // Fills fade in, so each is polled.
  const on = await page.evaluate(() => {
    const probe = document.createElement("i");
    probe.style.backgroundColor = "var(--toggle-on)";
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  await expect.poll(() => fill(bold)).toBe(on);
  await page.keyboard.press("ControlOrMeta+f");
  const findToggle = page
    .getByRole("complementary", { name: "Views" })
    .locator('[aria-pressed="true"]')
    .first();
  await expect.poll(() => fill(findToggle)).toBe(on);
  await expect(findToggle).toHaveCSS("box-shadow", "none");
  await page.keyboard.press("Escape");
  await page.locator(".tiptap").click();
  const count = page.getByRole("button", {
    name: /Document words and target/,
  });
  // As tall as the icon buttons beside it.
  const undo = page
    .locator(".topbar")
    .getByRole("button", { name: "Undo", exact: true });
  expect((await count.boundingBox())!.height).toBe(
    (await undo.boundingBox())!.height,
  );
  await count.click();
  const panel = page.getByRole("dialog", { name: "This document" });
  await expect(count).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => fill(count)).toBe(on);
  await expect(count).toHaveCSS("box-shadow", "none");
  // The target's fields are underlined with the same stroke.
  await panel.getByRole("button", { name: "Set target" }).click();
  const words = panel.getByRole("textbox", { name: "Words" });
  await expect(words).toBeFocused();
  await expect.poll(() => underline(words)).toBe(focused);
  await expect(panel.getByLabel(/Deadline/)).toHaveCSS(
    "border-bottom-color",
    stroke,
  );
  await expect(words).toHaveCSS("border-top-width", "0px");

  // Opened with a click, Esc closes it and the focus goes back to the
  // word count, now off and with no ring.
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(count).toBeFocused();
  await page.mouse.move(640, 500);
  await expect.poll(() => fill(count)).toMatch(/(\/ 0|, 0)\)$|^transparent$/);
  await expect(count).toHaveCSS("outline-style", "none");
  // Tab shows the ring, and Shift, Enter and Esc keep it: opened and closed
  // from the keyboard, the ring is back on the word count.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(count).toBeFocused();
  await expect(count).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Shift");
  await expect(count).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(count).toBeFocused();
  await expect(count).toHaveCSS("outline-style", "solid");

  // The formatting bar's text style menu lies on the same surface as the
  // File menu.
  const surface = (el: Locator) =>
    el.evaluate((node) => {
      const style = getComputedStyle(node);
      return [style.backgroundColor, style.boxShadow, style.borderRadius];
    });
  await page.getByRole("button", { name: "File menu" }).click();
  const fileMenu = page.getByRole("menu");
  const look = await surface(fileMenu);
  await page.keyboard.press("Escape");
  await expect(fileMenu).toHaveCount(0);
  await page.locator(".tiptap").click();
  // Like the bar's other buttons, the text style list says its name.
  const textStyle = page.getByRole("combobox", { name: /^Text style/ });
  await textStyle.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Text style");
  await textStyle.click();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  const styles = page.locator('[data-slot="select-content"]');
  await expect.poll(() => surface(styles)).toEqual(look);
  await page.keyboard.press("Escape");
});

test("the caret stays where it was when a dialog closes, on a slow machine too", async ({
  page,
  browserName,
}) => {
  await page.goto("/");
  const writing = page.getByRole("textbox", { name: "Document text" });
  await writing.click();
  await page.keyboard.insertText("Written before.");
  // Slow enough for the browser to tell of the caret late, after the focus.
  if (browserName === "chromium") {
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  }
  await page.keyboard.press("ControlOrMeta+o");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(writing).toBeFocused();
  // Once the browser has told of it.
  await page.waitForTimeout(700);
  await page.keyboard.type(" And after.");
  await expect(writing).toHaveText("Written before. And after.");
});
