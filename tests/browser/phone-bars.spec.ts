import { test, expect, type Page } from "./test";
import {
  animationsDone,
  keys,
  pressTab,
  settle,
  switchSource,
} from "./helpers";

const UPRIGHT = { width: 390, height: 800 };
const formatbar = (page: Page) => page.locator(".formatbar");
const topbar = (page: Page) => page.locator(".topbar");
const writing = (page: Page) => page.locator(".tiptap");

const TEXT = Array.from(
  { length: 40 },
  (_, i) => `Paragraph ${i + 1} of a long draft.`,
).join("\n\n");

async function open(page: Page, markdown = TEXT) {
  await page.goto("/");
  await expect(writing(page)).toBeVisible();
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "Draft.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(markdown),
    });
  await expect(
    page.getByRole("textbox", { name: "Document title", exact: true }),
  ).toHaveValue("Draft");
}

/** What you can see with the keyboard up: the visual viewport shrinks, the
 *  layout doesn't. (Real keyboards can't be emulated here.) */
async function visible(
  page: Page,
  height: number,
  { offsetTop = 0, scale = 1 } = {},
) {
  await page.evaluate(
    (values) => {
      const vv = window.visualViewport!;
      for (const [name, value] of Object.entries(values))
        Object.defineProperty(vv, name, {
          configurable: true,
          get: () => value,
        });
      vv.dispatchEvent(new Event("resize"));
      vv.dispatchEvent(new Event("scroll"));
    },
    { height, offsetTop, scale },
  );
  await settle(page);
}

/** Bottom edge of the formatting bar. */
const barBottom = async (page: Page) => {
  const box = (await formatbar(page).boundingBox())!;
  return Math.round(box.y + box.height);
};

/** Space between the bottom of the caret's line and the top of the bar. */
const caretRoom = (page: Page) =>
  page.evaluate(() => {
    const range = getSelection()!.getRangeAt(0).cloneRange();
    const rects = range.getClientRects();
    const node = range.startContainer;
    const line = rects.length
      ? rects[0]
      : (node instanceof Element
          ? node
          : node.parentElement!
        ).getBoundingClientRect();
    return (
      document.querySelector(".formatbar")!.getBoundingClientRect().top -
      line.bottom
    );
  });

test.describe("upright", () => {
  test.use({ viewport: UPRIGHT, hasTouch: true });

  test("the formatting bar floats low, and the last line scrolls clear of it", async ({
    page,
  }) => {
    await open(page);
    expect(await barBottom(page)).toBe(792);
    await page
      .locator(".document-scroll")
      .evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await settle(page);
    const last = (await writing(page).locator("p").last().boundingBox())!;
    expect(last.y + last.height).toBeLessThan(
      (await formatbar(page).boundingBox())!.y,
    );
  });

  test("the formatting bar sits right above the keyboard, whatever its height", async ({
    page,
  }) => {
    await open(page);
    await writing(page).locator("p").first().click();
    await visible(page, 460);
    expect(await barBottom(page)).toBe(452);
    // The emoji keyboard, then no suggestions.
    await visible(page, 420);
    expect(await barBottom(page)).toBe(412);
    await visible(page, 500);
    expect(await barBottom(page)).toBe(492);
    // The browser pans the page: the whole app follows.
    await visible(page, 460, { offsetTop: 120 });
    expect(await barBottom(page)).toBe(572);
    expect((await topbar(page).boundingBox())!.y).toBe(120);
    // A hardware keyboard's strip is too short to count as a keyboard.
    await visible(page, 750);
    await expect(page.locator(".app")).not.toHaveAttribute("data-keyboard");
    expect(await barBottom(page)).toBe(742);
    // The keyboard goes; an offset left behind is ignored, and so is a
    // little height, once nothing is being typed in.
    await visible(page, 800, { offsetTop: 40 });
    expect(await barBottom(page)).toBe(792);
    await writing(page).evaluate((el: HTMLElement) => el.blur());
    await visible(page, 776);
    expect(await barBottom(page)).toBe(792);
  });

  test("zoomed in, the formatting bar is still above the keyboard", async ({
    page,
  }) => {
    await open(page);
    await writing(page).locator("p").first().click();
    // 1.25 times: 460 px above the keyboard show 368 px of the page.
    await visible(page, 368, { offsetTop: 60, scale: 1.25 });
    expect(await barBottom(page)).toBe(420);
    await visible(page, 368, { offsetTop: 0, scale: 1.25 });
    expect(await barBottom(page)).toBe(360);
    // Zoomed in without the keyboard, the app keeps its full size.
    await visible(page, 640, { offsetTop: 60, scale: 1.25 });
    expect(await barBottom(page)).toBe(792);
  });

  for (const source of [false, true])
    test(`the caret's line stays above the bar in the ${source ? "Markdown source" : "visual editor"}`, async ({
      page,
    }) => {
      await open(page);
      const text = source ? page.locator(".cm-content") : writing(page);
      if (source) {
        await switchSource(page);
        await expect(text).toBeVisible();
      }
      // A tap low on the screen, where the keyboard will be.
      await text.click({ position: { x: 60, y: 560 } });
      await expect.poll(() => caretRoom(page)).toBeLessThan(250);
      await visible(page, 460);
      await expect.poll(() => caretRoom(page)).toBeGreaterThanOrEqual(0);
      // Typing on, at the end and in new lines.
      await page.keyboard.press(keys.documentEnd);
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press("Enter");
        await page.keyboard.type("More words.");
        await expect.poll(() => caretRoom(page)).toBeGreaterThanOrEqual(0);
      }
      // A taller keyboard, and then the phone on its side.
      await visible(page, 400);
      await expect.poll(() => caretRoom(page)).toBeGreaterThanOrEqual(0);
      await page.setViewportSize({ width: 750, height: 340 });
      await visible(page, 140);
      await expect.poll(() => caretRoom(page)).toBeGreaterThanOrEqual(0);
      expect(await barBottom(page)).toBe(132);
    });

  test("a writer who has scrolled away from the caret stays there", async ({
    page,
  }) => {
    await open(page);
    await writing(page).locator("p").first().click();
    await visible(page, 460);
    const scroller = page.locator(".document-scroll");
    await scroller.evaluate((el) => el.scrollTo(0, 900));
    await visible(page, 420);
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(900);
  });

  test("the bar's buttons and text styles keep the focus and the selection", async ({
    page,
  }) => {
    await open(page, "Some words.");
    await writing(page).locator("p").first().click();
    await writing(page)
      .locator("p")
      .first()
      .evaluate((el) => getSelection()!.selectAllChildren(el));
    await settle(page);
    await visible(page, 460);
    await page.evaluate(() => {
      const record = window as unknown as { blurs: number };
      record.blurs = 0;
      document
        .querySelector(".tiptap")!
        .addEventListener("blur", () => record.blurs++);
    });
    await page.getByRole("button", { name: "Bold", exact: true }).tap();
    await expect(writing(page).locator("strong")).toHaveText("Some words.");
    await page.getByRole("button", { name: /^Text style/ }).tap();
    const styles = page.getByRole("dialog", { name: "Text style" });
    await expect(styles).toBeVisible();
    await animationsDone(page);
    const box = (await styles.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(
      (await formatbar(page).boundingBox())!.y,
    );
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await styles.getByRole("button", { name: "Heading 2" }).tap();
    await expect(styles).toHaveCount(0);
    await expect(writing(page).locator("h2")).toHaveText("Some words.");
    await expect(writing(page)).toBeFocused();
    expect(await page.evaluate(() => getSelection()!.toString().trim())).toBe(
      "Some words.",
    );
    expect(
      await page.evaluate(() => (window as unknown as { blurs: number }).blurs),
    ).toBe(0);
  });

  test("the list kinds keep the focus and the selection, and the bar still fits", async ({
    page,
  }) => {
    await open(page, "Some words.");
    await writing(page).locator("p").first().click();
    await writing(page)
      .locator("p")
      .first()
      .evaluate((el) => getSelection()!.selectAllChildren(el));
    await settle(page);
    await visible(page, 460);
    // Every button shows at once, with no scrolling along the bar.
    expect(
      await formatbar(page).evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await expect(
      page.getByRole("button", { name: /^Text style/ }),
    ).toHaveAccessibleName("Text style: Normal text");
    await expect(page.getByRole("button", { name: /^Text style/ })).toHaveText(
      "Aa",
    );
    await page.evaluate(() => {
      const record = window as unknown as { blurs: number };
      record.blurs = 0;
      document
        .querySelector(".tiptap")!
        .addEventListener("blur", () => record.blurs++);
    });
    await page.getByRole("button", { name: "Bullet list" }).tap();
    await expect(writing(page).locator("ul li")).toHaveText("Some words.");
    await page.getByRole("button", { name: "List kinds" }).tap();
    const kinds = page.getByRole("dialog", { name: "List kinds" });
    await expect(kinds).toBeVisible();
    await animationsDone(page);
    const box = (await kinds.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(
      (await formatbar(page).boundingBox())!.y,
    );
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await kinds.getByRole("button", { name: "Numbered list" }).tap();
    await expect(kinds).toHaveCount(0);
    await expect(writing(page).locator("ol li")).toHaveText("Some words.");
    await expect(writing(page)).toBeFocused();
    await expect(
      page.getByRole("button", { name: "Numbered list" }),
    ).toHaveAttribute("aria-pressed", "true");
    // The selection is still the whole line, not a caret.
    expect(await page.evaluate(() => getSelection()!.toString().trim())).toBe(
      "Some words.",
    );
    expect(
      await page.evaluate(() => (window as unknown as { blurs: number }).blurs),
    ).toBe(0);
  });

  test("the bar stays above the keyboard in the title and in Find, and while typing and scrolling", async ({
    page,
  }) => {
    await open(page);
    await page
      .getByRole("textbox", { name: "Document title", exact: true })
      .click();
    await visible(page, 460);
    expect(await barBottom(page)).toBe(452);
    await writing(page).locator("p").first().click();
    await page.keyboard.type("Words. ");
    expect(await barBottom(page)).toBe(452);
    await page.mouse.move(200, 200);
    await page.mouse.wheel(0, 200);
    await expect
      .poll(() =>
        page.locator(".document-scroll").evaluate((el) => el.scrollTop),
      )
      .toBeGreaterThan(50);
    expect(await barBottom(page)).toBe(452);
    await expect(topbar(page)).toBeVisible();
    await page.keyboard.press("ControlOrMeta+f");
    await expect(
      page.getByRole("textbox", { name: "Find in document" }),
    ).toBeFocused();
    expect(await barBottom(page)).toBe(452);
  });

  for (const flags of ["", "comments"])
    test.describe(`with comments ${flags ? "on" : "off"}`, () => {
      test.use({ flags });

      test("the bar and the add-comment button keep apart", async ({
        page,
      }) => {
        await open(page);
        await writing(page).locator("p").first().click();
        await visible(page, 460);
        const add = page.getByRole("button", { name: /^Add comment/ });
        const paragraphs = writing(page).locator("p");
        // Every place a selection can be, down to behind the bar.
        for (let i = 0; i < 9; i++) {
          await paragraphs.nth(i).evaluate((el) => {
            getSelection()!.selectAllChildren(el);
          });
          await settle(page);
          if (!flags) {
            await expect(add).toHaveCount(0);
            continue;
          }
          await expect(add).toBeVisible();
          await animationsDone(page);
          const gap = async () => {
            const button = (await add.boundingBox())!;
            return (
              (await formatbar(page).boundingBox())!.y -
              (button.y + button.height)
            );
          };
          await expect.poll(gap).toBeGreaterThanOrEqual(0);
        }
        expect(await barBottom(page)).toBe(452);
      });
    });
});

for (const size of [
  { width: 750, height: 340 },
  { width: 844, height: 390 },
])
  test.describe(`sideways, ${size.width} px wide`, () => {
    test.use({ viewport: size, hasTouch: true });

    test("the top bar tucks away while typing, and scrolling brings it back", async ({
      page,
    }) => {
      await open(page);
      expect(await barBottom(page)).toBe(size.height - 8);
      await expect(topbar(page)).toBeVisible();
      await writing(page).locator("p").first().click();
      await expect(topbar(page)).toBeVisible();
      await visible(page, 140);
      await expect(topbar(page)).toBeHidden();
      await expect(formatbar(page)).toBeVisible();
      expect(await barBottom(page)).toBe(132);
      // Following the caret down the text isn't the writer scrolling.
      await page.keyboard.press(keys.documentEnd);
      await page.keyboard.type("More.");
      await expect.poll(() => caretRoom(page)).toBeGreaterThanOrEqual(0);
      await expect(topbar(page)).toBeHidden();
      // A small scroll brings it back; the formatting bar never leaves.
      const box = (await page.locator(".document-scroll").boundingBox())!;
      await page.mouse.move(box.x + 40, box.y + 30);
      await page.mouse.wheel(0, -60);
      await expect(topbar(page)).toBeVisible();
      await animationsDone(page);
      expect((await topbar(page).boundingBox())!.y).toBe(0);
      expect(await barBottom(page)).toBe(132);
      // Typing tucks it away again.
      await page.keyboard.type(" And more.");
      await expect(topbar(page)).toBeHidden();
      // Find has no room beside the formatting bar.
      await page.keyboard.press("ControlOrMeta+f");
      await expect(
        page.getByRole("textbox", { name: "Find in document" }),
      ).toBeFocused();
      await expect(formatbar(page)).toBeHidden();
      await page.keyboard.press("Escape");
      await expect(formatbar(page)).toBeVisible();
      // It stays for the title, and once the keyboard is gone.
      await visible(page, size.height);
      await expect(topbar(page)).toBeVisible();
      await page
        .getByRole("textbox", { name: "Document title", exact: true })
        .click();
      await visible(page, 140);
      await expect(topbar(page)).toBeVisible();
    });
  });

for (const { name, hasTouch, viewport } of [
  {
    name: "a computer",
    hasTouch: false,
    viewport: { width: 1280, height: 800 },
  },
  { name: "a tablet", hasTouch: true, viewport: { width: 820, height: 1100 } },
])
  test.describe(`on ${name}`, () => {
    test.use({ viewport, hasTouch });

    test("the formatting bar is as it was", async ({ page }) => {
      await open(page);
      await writing(page).locator("p").first().click();
      expect(await barBottom(page)).toBe(viewport.height - 46);
      await visible(page, 500);
      expect(await barBottom(page)).toBe(viewport.height - 46);
      await expect(topbar(page)).toBeVisible();
      await expect(
        page.getByRole("combobox", { name: "Text style" }),
      ).toBeVisible();
    });
  });

for (const { name, size, heights } of [
  { name: "upright", size: UPRIGHT, heights: [800, 460] },
  {
    name: "sideways",
    size: { width: 750, height: 340 },
    heights: [340, 140, 110, 100],
  },
])
  for (const source of [false, true])
    test.describe(`typewriter mode, ${name}`, () => {
      test.use({ viewport: size, hasTouch: true });

      test(`the caret's line is in the middle of the space above the bar in the ${source ? "Markdown source" : "visual editor"}`, async ({
        page,
      }) => {
        await open(page);
        if (source) {
          await switchSource(page);
          await expect(page.locator(".cm-content")).toBeVisible();
        }
        await page.getByRole("button", { name: /^Typewriter mode/ }).click();
        const text = source ? page.locator(".cm-content") : writing(page);
        await text.focus();
        for (const height of heights) {
          await visible(page, height);
          // The first, a middle and the last line all reach the middle.
          for (const key of [keys.documentStart, keys.documentEnd]) {
            await page.keyboard.press(key);
            await page.keyboard.type("Words ");
            const where = `${height} px visible, after ${key}`;
            const offMiddle = () =>
              page.evaluate(() => {
                const line = getSelection()!.getRangeAt(0).getClientRects()[0];
                const top = document
                  .querySelector(".document-scroll")!
                  .getBoundingClientRect().top;
                const bar = document
                  .querySelector(".formatbar")!
                  .getBoundingClientRect().top;
                return Math.abs((line.top + line.bottom) / 2 - (top + bar) / 2);
              });
            await expect.poll(offMiddle, where).toBeLessThan(6);
            // Only now: the line also passes clear places on its way.
            expect(await caretRoom(page), where).toBeGreaterThanOrEqual(0);
          }
        }
      });
    });

test.describe("zoomed in", () => {
  test.use({ viewport: UPRIGHT, hasTouch: true });

  test("a focused title stays in view, and dialogs keep their full size", async ({
    page,
  }) => {
    await open(page);
    const title = page.getByRole("textbox", {
      name: "Document title",
      exact: true,
    });
    await title.click();
    for (const offsetTop of [0, 60, 120, 300]) {
      await visible(page, 368, { offsetTop, scale: 1.25 });
      const box = (await title.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(offsetTop);
      expect(box.y + box.height).toBeLessThanOrEqual(offsetTop + 368);
      expect(await barBottom(page)).toBe(offsetTop + 360);
    }
    // Dialogs share the tracker, but only follow the keyboard without zoom.
    await page.keyboard.press("ControlOrMeta+k");
    const dialog = page.locator(".dialog-panel");
    const height = () =>
      dialog.evaluate((el) => el.style.getPropertyValue("--visible-height"));
    const top = () =>
      dialog.evaluate((el) => el.style.getPropertyValue("--visible-top"));
    await expect(dialog).toBeVisible();
    expect(await height()).toBe("");
    await visible(page, 460, { offsetTop: 120 });
    expect(await height()).toBe("460px");
    expect(await top()).toBe("120px");
  });
});

for (const size of [
  { width: 750, height: 340 },
  { width: 844, height: 390 },
])
  for (const focusMode of [false, true])
    test.describe(`Find sideways, ${size.width} px wide${focusMode ? ", in focus mode" : ""}`, () => {
      test.use({ viewport: size, hasTouch: true });

      test("every control can be reached above the keyboard", async ({
        page,
      }) => {
        await open(page);
        await writing(page).locator("p").first().click();
        if (focusMode) await page.keyboard.press("ControlOrMeta+Shift+f");
        await page.keyboard.press("ControlOrMeta+f");
        const find = page.locator(".document-find");
        await find
          .getByRole("textbox", { name: "Find in document" })
          .fill("draft");
        await visible(page, 140);
        await find.locator(".find-show-replace").click();
        const replace = find.getByRole("textbox", { name: "Replace with" });
        await expect(replace).toBeFocused();
        await animationsDone(page);
        expect((await page.locator(".main").boundingBox())!.y).toBe(0);
        const panel = (await find.boundingBox())!;
        expect(panel.y).toBeGreaterThanOrEqual(0);
        expect(panel.y + panel.height).toBeLessThanOrEqual(140);
        // Each scrolls into view inside the panel, under nothing else.
        for (const control of await find.locator("input, button").all()) {
          if (await control.isDisabled()) continue;
          await control.scrollIntoViewIfNeeded();
          const reached = await control.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const at = document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            );
            return {
              top: box.top,
              bottom: box.bottom,
              hit: el.contains(at) || !!at?.contains(el),
            };
          });
          expect(reached.hit).toBe(true);
          expect(reached.top).toBeGreaterThanOrEqual(0);
          expect(reached.bottom).toBeLessThanOrEqual(140);
        }
        // Reaching them moved only the panel, never the whole app.
        expect((await page.locator(".main").boundingBox())!.y).toBe(0);
        // Back in the text, it leaves the formatting bar its place.
        await writing(page).focus();
        await settle(page);
        const aside = (await find.boundingBox())!;
        if (!focusMode)
          expect(aside.y + aside.height).toBeLessThanOrEqual(
            (await formatbar(page).boundingBox())!.y,
          );
      });
    });

test.describe("Find sideways, in a browser that doesn't focus pressed buttons", () => {
  test.use({ viewport: { width: 844, height: 390 }, hasTouch: true });

  test("pressing a button keeps the panel, the keyboard and the field's focus", async ({
    page,
  }) => {
    await open(page);
    // As Safari does: the button isn't focused, and the field loses focus.
    await page.evaluate(() =>
      window.addEventListener("mousedown", (event) => {
        if (event.defaultPrevented) return;
        if (!(event.target as Element).closest("button")) return;
        event.preventDefault();
        (document.activeElement as HTMLElement).blur();
      }),
    );
    await writing(page).locator("p").first().click();
    await page.keyboard.press("ControlOrMeta+f");
    const find = page.locator(".document-find");
    const field = find.getByRole("textbox", { name: "Find in document" });
    await field.fill("draft");
    await visible(page, 140);
    await animationsDone(page);
    const before = await find.boundingBox();
    const status = find.getByRole("status");
    await expect(status).toHaveText(/ of 40$/);
    const match = (await status.textContent())!;
    await find.getByRole("button", { name: /^Next match/ }).hover();
    await page.mouse.down();
    await settle(page);
    expect(await find.boundingBox()).toEqual(before);
    await page.mouse.up();
    await expect(status).toHaveText(/ of 40$/);
    await expect(status).not.toHaveText(match);
    await expect(field).toBeFocused();
    await find.locator(".find-show-replace").click();
    await expect(
      find.getByRole("textbox", { name: "Replace with" }),
    ).toBeFocused();
  });
});

test("a narrow window's text styles work from the keyboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 700, height: 800 });
  await open(page, "Some words.");
  await writing(page).locator("p").first().click();
  const trigger = page.getByRole("button", { name: /^Text style/ });
  const styles = page.getByRole("dialog", { name: "Text style" });
  const style = (name: string) => styles.getByRole("button", { name });
  await trigger.focus();
  await page.keyboard.press("Enter");
  // The current style has the focus; Tab stays among the choices.
  await expect(style("Normal text")).toBeFocused();
  await pressTab(page);
  if (await style("Heading 1").evaluate((el) => el === document.activeElement))
    await pressTab(page, { shift: true });
  await expect(styles).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(styles).toHaveCount(0);
  await expect(trigger).toBeFocused();
  // Picking one goes back to the writing.
  await page.keyboard.press("Enter");
  await expect(style("Normal text")).toBeFocused();
  await style("Heading 2").focus();
  await page.keyboard.press("Enter");
  await expect(styles).toHaveCount(0);
  await expect(writing(page).locator("h2")).toHaveText("Some words.");
  await settle(page);
  await expect(writing(page)).toBeFocused();
});

test("the phone layout's keyboard tracking stops on a larger window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 700, height: 800 });
  await open(page);
  const app = page.locator(".app");
  await visible(page, 460);
  await expect(app).toHaveAttribute("data-keyboard", "");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(app).not.toHaveAttribute("data-keyboard");
  await visible(page, 420);
  await expect(app).not.toHaveAttribute("data-keyboard");
  expect(
    await app.evaluate((el) => el.style.getPropertyValue("--visible-height")),
  ).toBe("");
  await page.setViewportSize({ width: 700, height: 800 });
  await expect(app).toHaveAttribute("data-keyboard", "");
  expect(await barBottom(page)).toBe(412);
});

for (const width of [390, 320])
  test.describe(`in the new look, ${width}px wide`, () => {
    test.use({
      viewport: { width, height: 800 },
      hasTouch: true,
      flags: "stone",
    });

    test("the header, the formatting bar, the file list, menus, Settings and dialogs are 44px to tap", async ({
      page,
    }) => {
      await open(page);
      const height = async (locator: ReturnType<Page["locator"]>) =>
        Math.round((await locator.boundingBox())!.height);

      // The header: every button 44px square.
      for (const button of await topbar(page).getByRole("button").all()) {
        const box = (await button.boundingBox())!;
        expect(Math.round(box.height)).toBe(44);
        expect(Math.round(box.width)).toBeGreaterThanOrEqual(44);
      }

      // The formatting bar: the desktop's card, still low and inside the
      // screen, its buttons 44px tall with a fill no bigger than 32px.
      await writing(page).locator("p").first().click();
      const bar = formatbar(page);
      await expect(bar).toHaveCSS("border-radius", "2px");
      await expect(bar).not.toHaveCSS("box-shadow", "none");
      expect(await barBottom(page)).toBe(792);
      const box = (await bar.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(12);
      expect(box.x + box.width).toBeLessThanOrEqual(width - 12);
      expect(box.height).toBeLessThanOrEqual(46);
      const bold = bar.getByRole("button", { name: "Bold", exact: true });
      expect(await height(bold)).toBe(44);
      await expect(bold).toHaveCSS("background-clip", "padding-box");
      await expect(bold).toHaveCSS("border-top-width", "6px");
      await bold.tap();
      await expect(bold).toHaveAttribute("aria-pressed", "true");
      await bold.tap();
      // Every button in the bar is at least 44px wide and 44px tall.
      const tools = bar.locator(":scope > button:visible");
      expect(await tools.count()).toBe(6);
      for (const tool of await tools.all()) {
        const each = (await tool.boundingBox())!;
        expect(Math.round(each.height)).toBe(44);
        expect(Math.round(each.width)).toBeGreaterThanOrEqual(44);
      }
      // Lists: one button that opens the kinds, each a 44px toggle.
      const lists = bar.getByRole("button", { name: "Lists" });
      await lists.tap();
      const kinds = page.getByRole("dialog", { name: "Lists" });
      const bullets = kinds.getByRole("button", { name: "Bullet list" });
      for (const kind of await kinds.getByRole("button").all()) {
        await expect(kind).toHaveCSS("height", "44px");
        expect(
          await kind.evaluate((el) => parseFloat(getComputedStyle(el).width)),
        ).toBeGreaterThanOrEqual(44);
      }
      await bullets.tap();
      await expect(writing(page).locator("ul")).toHaveCount(1);
      await expect(lists).toHaveAttribute("data-on", "");
      await lists.tap();
      await expect(bullets).toHaveAttribute("aria-pressed", "true");
      await bullets.tap();
      await expect(writing(page).locator("ul")).toHaveCount(0);
      await expect(lists).not.toHaveAttribute("data-on");

      // The file list: its rows and buttons 44px tall.
      await writing(page).evaluate((el: HTMLElement) => el.blur());
      await page.getByRole("button", { name: "Show files" }).click();
      const sidebar = page.locator(".sidebar");
      await expect(sidebar.locator(".tree-row").first()).toBeVisible();
      for (const row of await sidebar.locator(".tree-row").all())
        expect(await height(row)).toBe(44);
      for (const button of await sidebar
        .locator(".sidebar-heading, .tree-heading, .sidebar-footer")
        .getByRole("button")
        .all())
        expect(await height(button)).toBe(44);

      // Settings: the sections across the top as 44px toggles, the chosen
      // one filled, in 15px text.
      await sidebar.getByRole("button", { name: /^Settings/ }).click();
      const settings = page.getByRole("dialog", { name: "Settings" });
      const tab = settings.getByRole("tab", { name: "Appearance" });
      await expect(tab).toHaveAttribute("data-state", "active");
      expect(await height(tab)).toBe(44);
      await expect(tab).toHaveCSS("font-size", "15px");
      await expect(tab).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(tab).toHaveCSS("box-shadow", "none");
      // Its × is 44px to tap.
      const shut = settings.locator('.settings-nav [data-slot="dialog-close"]');
      await expect(shut).toHaveCSS("width", "44px");
      await expect(shut).toHaveCSS("height", "44px");
      // Its fields, the custom theme's name too, take 16px text, which
      // phones don't zoom into.
      await settings.getByRole("button", { name: /Customize/ }).click();
      // It starts over the custom theme there already.
      await settings.getByRole("button", { name: "Replace" }).click();
      const fields = settings.locator(
        'input:visible:not([type="radio"], [type="checkbox"], [type="color"], [type="range"]), textarea:visible',
      );
      await expect.poll(() => fields.count()).toBeGreaterThan(1);
      for (const field of await fields.all())
        await expect(field).toHaveCSS("font-size", "16px");
      await page.keyboard.press("Escape");
      await expect(settings).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(sidebar).toBeHidden();

      // Menus: rows 44px tall in 15px text.
      await page.getByRole("button", { name: "File menu" }).click();
      const remove = page.getByRole("menuitem", { name: "Delete file" });
      await expect(remove).toHaveCSS("height", "44px");
      await expect(remove).toHaveCSS("font-size", "15px");

      // A dialog: the shell, its buttons 44px to tap in 15px text.
      await remove.click();
      const dialog = page.getByRole("dialog", { name: "Delete file" });
      await expect(dialog).toHaveCSS("border-radius", "2px");
      for (const name of ["Cancel", "Delete"]) {
        const button = dialog.getByRole("button", { name, exact: true });
        await expect(button).toHaveCSS("height", "44px");
        await expect(button).toHaveCSS("font-size", "15px");
      }
      const close = dialog.locator('[data-slot="dialog-close"]');
      await expect(close).toHaveCSS("height", "44px");
      await expect(close).toHaveCSS("width", "44px");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog).toHaveCount(0);
    });

    test("typewriter and focus mode are rows in the File menu, not buttons in the header", async ({
      page,
    }) => {
      await open(page);
      for (const name of [/^Typewriter mode/, /^Focus mode/])
        await expect(topbar(page).getByRole("button", { name })).toHaveCount(0);
      await page.getByRole("button", { name: "File menu" }).click();
      const typewriter = page.getByRole("menuitemcheckbox", {
        name: "Typewriter mode",
      });
      const focus = page.getByRole("menuitemcheckbox", { name: "Focus mode" });
      for (const row of [typewriter, focus]) {
        await expect(row).toHaveCSS("height", "44px");
        await expect(row).toHaveCSS("font-size", "15px");
        await expect(row).toHaveAttribute("aria-checked", "false");
      }
      // The switch keeps the menu open, so it shows the new state.
      await typewriter.click();
      await expect(typewriter).toHaveAttribute("aria-checked", "true");
      await expect(page.locator("html")).toHaveClass(/typewriter/);
      await typewriter.click();
      await expect(page.locator("html")).not.toHaveClass(/typewriter/);
      // Focus mode closes the menu and hides the header.
      await focus.click();
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: /^Exit focus/ }),
      ).toBeVisible();
      await expect(topbar(page)).toHaveCount(0);
    });

    test("version history, its banner and find are 44px to tap, in 15px text with 16px fields", async ({
      page,
    }) => {
      await open(page);
      const fileMenu = async (item: string) => {
        await page.getByRole("button", { name: "File menu" }).click();
        await page.getByRole("menuitem", { name: item }).click();
      };

      // Version history: a sheet inside the screen's edges, its rows,
      // switch, Save version and × 44px to tap.
      await fileMenu("Version history");
      const panel = page.getByRole("dialog", { name: "Version history" });
      await expect(panel).toBeVisible();
      await animationsDone(page);
      const box = (await panel.boundingBox())!;
      expect(box.x).toBe(12);
      expect(Math.round(box.x + box.width)).toBe(width - 12);
      await expect(panel).toHaveCSS("border-radius", "2px");
      await expect(panel.getByRole("heading")).toHaveCSS("font-size", "17px");
      const save = panel.getByRole("button", { name: "Save version" });
      await expect(save).toHaveCSS("height", "44px");
      await expect(save).toHaveCSS("font-size", "15px");
      await expect(save).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(
        panel.getByRole("button", { name: "Close version history" }),
      ).toHaveCSS("height", "44px");
      await expect(panel.locator(".history-toggle")).toHaveCSS(
        "height",
        "44px",
      );
      const current = panel.locator(".history-row-main").first();
      expect((await current.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expect(current.locator(".history-row-title")).toHaveCSS(
        "font-size",
        "15px",
      );
      await expect(current.locator(".history-row-meta")).toHaveCSS(
        "font-size",
        "13px",
      );
      // Naming a version: a 16px field, and the ink button 44px to tap.
      await save.click();
      const name = panel.getByRole("textbox", { name: "Version title" });
      await expect(name).toHaveCSS("font-size", "16px");
      await name.fill("First draft");
      const named = panel.getByRole("button", { name: "Save version" });
      await expect(named).toHaveCSS("height", "44px");
      await named.click();
      const row = panel
        .locator(".history-row")
        .filter({ hasText: "First draft" });
      await expect(
        row.getByRole("button", { name: /^Version actions/ }),
      ).toHaveCSS("width", "44px");

      // The banner of the version shown: a card inside the screen's
      // edges, its buttons 44px to tap in 15px text.
      await row.locator(".history-row-main").click();
      const banner = page.getByRole("region", { name: "Version preview" });
      await expect(banner).toBeVisible();
      const card = (await banner.boundingBox())!;
      expect(Math.round(card.x)).toBe(12);
      expect(Math.round(card.x + card.width)).toBe(width - 12);
      await expect(banner).not.toHaveCSS("box-shadow", "none");
      for (const button of await banner.getByRole("button").all()) {
        await expect(button).toHaveCSS("height", "44px");
        await expect(button).toHaveCSS("font-size", "15px");
      }
      await expect(
        banner.getByRole("button", { name: "Back to current" }),
      ).toHaveCSS("width", "44px");
      await panel
        .getByRole("button", { name: "Close version history" })
        .click();
      await expect(panel).toHaveCount(0);
      await expect(banner).toHaveCount(0);

      // Find and replace: 16px fields, and every button 44px tall, with
      // the panel still inside the screen at 320px.
      await fileMenu("Find");
      const find = page.locator(".document-find");
      const field = find.getByRole("textbox", { name: "Find in document" });
      await field.fill("draft");
      await find.getByRole("button", { name: /^Replace/ }).click();
      const replace = find.getByRole("textbox", { name: "Replace with" });
      await expect(replace).toBeFocused();
      await animationsDone(page);
      for (const input of [field, replace]) {
        await expect(input).toHaveCSS("font-size", "16px");
        await expect(input).toHaveCSS("height", "44px");
      }
      for (const button of await find.getByRole("button").all()) {
        const size = (await button.boundingBox())!;
        expect(Math.round(size.height)).toBe(44);
        expect(size.x + size.width).toBeLessThanOrEqual(width - 12);
      }
      await expect(find.getByRole("button", { name: "Replace all" })).toHaveCSS(
        "font-size",
        "15px",
      );
    });
  });

test("without the new look, phones keep today's version history and find", async ({
  page,
}) => {
  await page.setViewportSize(UPRIGHT);
  await open(page);
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Version history" }).click();
  const panel = page.getByRole("dialog", { name: "Version history" });
  await expect(panel.getByRole("heading")).toHaveCSS("font-size", "13px");
  await expect(panel.locator(".history-label")).toHaveCount(0);
  const save = panel.getByRole("button", { name: "Save version…" });
  expect((await save.boundingBox())!.height).toBeLessThanOrEqual(32);
  await panel.getByRole("button", { name: "Close version history" }).click();
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Find" }).click();
  const close = page
    .locator(".document-find")
    .getByRole("button", { name: "Close find" });
  expect((await close.boundingBox())!.height).toBeLessThanOrEqual(32);
});

test("without the new look, phones keep today's header and formatting bar", async ({
  page,
}) => {
  await page.setViewportSize(UPRIGHT);
  await open(page);
  for (const name of [/^Typewriter mode/, /^Focus mode/])
    await expect(topbar(page).getByRole("button", { name })).toBeVisible();
  await page.getByRole("button", { name: "File menu" }).click();
  await expect(
    page.getByRole("menuitemcheckbox", { name: /mode$/ }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  for (const button of await topbar(page).getByRole("button").all())
    expect((await button.boundingBox())!.height).toBeLessThanOrEqual(32);
  await writing(page).locator("p").first().click();
  await expect(formatbar(page)).toHaveCSS("min-height", "42px");
  expect(
    Math.round(
      (await formatbar(page)
        .getByRole("button", { name: "Bold", exact: true })
        .boundingBox())!.height,
    ),
  ).toBe(32);
});
