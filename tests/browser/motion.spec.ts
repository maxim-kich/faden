import { test, expect, type Page, startFollowingSystem } from "./test";
import { animationsDone } from "./helpers";

async function openWriter(page: Page) {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
}

/** Reads a computed style value from the first element matching selector. */
function style(page: Page, selector: string, property: string) {
  return page.evaluate(
    ([selector, property]) => {
      const element = document.querySelector(selector);
      return element
        ? getComputedStyle(element).getPropertyValue(property)
        : "";
    },
    [selector, property],
  );
}

test("menus and buttons take their timing from the motion tokens", async ({
  page,
}) => {
  await openWriter(page);
  const tokens = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    return ["--motion-fast", "--motion-base", "--motion-ease"].map((name) =>
      root.getPropertyValue(name).trim(),
    );
  });
  expect(tokens).toEqual(["120ms", "160ms", "cubic-bezier(0.2, 0, 0, 1)"]);
  await page.getByRole("button", { name: "File menu", exact: true }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  expect(await style(page, '[role="menu"]', "animation-duration")).toBe(
    "0.16s",
  );
  expect(await style(page, '[role="menu"]', "animation-timing-function")).toBe(
    "cubic-bezier(0.2, 0, 0, 1)",
  );
  await page.keyboard.press("Escape");
  // Buttons fade their colors only: a focus ring or size never animates.
  const button = '[data-slot="button"]';
  expect(await style(page, button, "transition-property")).not.toContain("all");
  expect(await style(page, button, "transition-duration")).toBe("0.12s");
});

test("reduced motion leaves fades but removes slides, zooms and smooth scrolling", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openWriter(page);
  await page.getByRole("button", { name: "File menu", exact: true }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const motion = await menu.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      scale: style.getPropertyValue("--tw-enter-scale").trim(),
      y: style.getPropertyValue("--tw-enter-translate-y").trim(),
      opacity: style.getPropertyValue("--tw-enter-opacity").trim(),
    };
  });
  expect(motion).toEqual({ scale: "1", y: "0", opacity: "0" });
  await page.getByRole("menuitem", { name: /^Version history/ }).click();
  await expect(page.locator(".history-panel")).toBeVisible();
  expect(await style(page, ".history-panel", "--motion-shift")).toBe("0px");
  // Movement transitions drop transform; color changes still ease.
  const properties = await page.evaluate(() =>
    [...document.querySelectorAll("*")].map(
      (element) => getComputedStyle(element).transitionProperty,
    ),
  );
  expect(
    properties.some((value) => /transform|translate|all/.test(value)),
  ).toBe(false);
  expect(await style(page, ".document-scroll", "scroll-behavior")).toBe("auto");
});

test("switching theme changes every color in the same frame", async ({
  page,
  baseURL,
}) => {
  await startFollowingSystem(page, baseURL);
  await openWriter(page);
  // Controls with a color transition (a hovered one included) must take the
  // new theme at once, not fade to it after the page has switched.
  await page.getByRole("button", { name: "New file", exact: true }).hover();
  await animationsDone(page);
  await page.evaluate(() => {
    const record = window as unknown as { transitions?: number };
    new MutationObserver(() => {
      record.transitions ??= document
        .getAnimations()
        .filter((animation) => animation instanceof CSSTransition).length;
    }).observe(document.documentElement, { attributeFilter: ["class"] });
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveClass(/dark/);
  const transitions = await page.evaluate(
    () => (window as unknown as { transitions?: number }).transitions,
  );
  expect(transitions).toBe(0);
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-theme-switching",
  );
});

test("version history centres the text and formatting bar beside the panel, without re-wrapping", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openWriter(page);
  await page.locator(".tiptap").click();
  await page.keyboard.insertText(
    "Words that fill the page with prose. ".repeat(80),
  );
  const measure = () =>
    page.evaluate(() => {
      const main = document.querySelector(".main")!.getBoundingClientRect();
      const text = document.querySelector(".tiptap")!.getBoundingClientRect();
      const bar = document.querySelector(".formatbar")!.getBoundingClientRect();
      const panel = document.querySelector(".history-panel");
      const right = panel ? panel.getBoundingClientRect().left : main.right;
      return {
        left: Math.round(text.left),
        width: Math.round(text.width),
        height: Math.round(text.height),
        gapLeft: Math.round(text.left - main.left),
        gapRight: Math.round(right - text.right),
        barOffset: Math.round(
          bar.left + bar.width / 2 - (main.left + right) / 2,
        ),
      };
    });
  const closed = await measure();
  await page.keyboard.press("ControlOrMeta+Alt+Shift+KeyH");
  await expect(page.locator(".history-panel")).toBeVisible();
  // The text and the bar glide left, then sit centred between the sidebar
  // and the panel with even gaps; the text keeps its line length.
  await expect
    .poll(async () => {
      const { gapLeft, gapRight, barOffset } = await measure();
      return Math.max(Math.abs(gapLeft - gapRight), Math.abs(barOffset));
    })
    .toBeLessThan(3);
  const open = await measure();
  expect(open.gapLeft).toBeGreaterThanOrEqual(24);
  expect(open.width).toBe(closed.width);
  expect(open.height).toBe(closed.height);
  await page.keyboard.press("Escape");
  await expect(page.locator(".history-panel")).toHaveCount(0);
  await expect.poll(async () => (await measure()).left).toBe(closed.left);

  // With the files hidden it centres between the window edge and the panel.
  await page.getByRole("button", { name: "Hide files" }).click();
  await page.keyboard.press("ControlOrMeta+Alt+Shift+KeyH");
  await expect(page.locator(".history-panel")).toBeVisible();
  await expect
    .poll(async () => {
      const { gapLeft, gapRight } = await measure();
      return Math.abs(gapLeft - gapRight);
    })
    .toBeLessThan(3);
  expect((await measure()).width).toBe(closed.width);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true });

  test("the file list slides in once at its final width, without opening the keyboard", async ({
    page,
  }) => {
    await openWriter(page);
    const touch = await page.evaluate(
      () => matchMedia("(pointer: coarse)").matches,
    );
    test.skip(!touch, "this browser doesn't emulate a touch screen");
    const sheet = page.locator('[data-slot="sheet-content"]');
    // A phone may start on the file list; begin from the writing.
    if (await sheet.count()) {
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
    }
    await page.evaluate(() => {
      const record = window as unknown as { widths: number[] };
      record.widths = [];
      const sample = () => {
        const sidebar = document.querySelector(
          '[data-slot="sheet-content"] .sidebar',
        );
        if (sidebar)
          record.widths.push(Math.round(sidebar.getBoundingClientRect().width));
        if (record.widths.length < 40) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await page.getByRole("button", { name: "Show files" }).tap();
    await expect(sheet).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { widths: number[] }).widths.length,
        ),
      )
      .toBe(40);
    const widths = await page.evaluate(
      () => (window as unknown as { widths: number[] }).widths,
    );
    const sheetWidth = Math.round((await sheet.boundingBox())!.width);
    // Every frame of the slide shows the sidebar at the sheet's width.
    expect(new Set(widths).size).toBe(1);
    expect(Math.abs(widths[0] - sheetWidth)).toBeLessThanOrEqual(1);
    await expect(
      page.getByRole("textbox", { name: "Search files" }),
    ).not.toBeFocused();
    await expect(sheet).toBeFocused();
  });
});
