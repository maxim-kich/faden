import { test, expect, type Page } from "./test";
import {
  keys,
  waitForSave,
  replaceKeys,
  switchSource,
  switchTypewriter,
} from "./helpers";

async function start(page: Page) {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
}
async function importFile(page: Page, name: string, markdown: string) {
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles([
      { name, mimeType: "text/markdown", buffer: Buffer.from(markdown) },
    ]);
  await expect(
    page.getByRole("textbox", { name: "Document title", exact: true }),
  ).toHaveValue(name.replace(/\.md$/, ""));
}
const paragraphs = (count: number) =>
  Array.from(
    { length: count },
    (_, i) =>
      `Paragraph ${i + 1} has a few sentences in it. It goes on a little so that it wraps across more than one line in the column. Then it stops.`,
  ).join("\n\n");

/** How far the caret line is from the middle of the writing area. */
const caretOffset = (page: Page) =>
  page.evaluate(() => {
    const scroller = document.querySelector(".document-scroll")!;
    const area = scroller.getBoundingClientRect();
    const range = getSelection()!.getRangeAt(0).cloneRange();
    let rect = range.getClientRects()[0];
    if (!rect) {
      const node = range.startContainer as Element;
      rect = (
        node.nodeType === 1 ? node : node.parentElement!
      ).getBoundingClientRect();
    }
    return (rect.top + rect.bottom) / 2 - (area.top + area.bottom) / 2;
  });
const scrollTop = (page: Page) =>
  page.evaluate(() => document.querySelector(".document-scroll")!.scrollTop);
/** Scroll positions frame by frame, to catch two scrollers fighting. */
const scrollTrace = (page: Page, ms = 700) =>
  page.evaluate(
    (ms) =>
      new Promise<number[]>((resolve) => {
        const el = document.querySelector(".document-scroll")!;
        const trace: number[] = [];
        const end = performance.now() + ms;
        const step = () => {
          trace.push(el.scrollTop);
          if (performance.now() < end) requestAnimationFrame(step);
          else resolve(trace);
        };
        step();
      }),
    ms,
  );
/** Whether a scroll changed direction: a jump back is a fight. */
const reverses = (trace: number[]) => {
  let direction = 0;
  for (let i = 1; i < trace.length; i++) {
    const d = Math.sign(trace[i] - trace[i - 1]);
    if (!d) continue;
    if (direction && d !== direction) return true;
    direction = d;
  }
  return false;
};
/**
 * Trackpad momentum as a page sees it: a wheel event every frame, each
 * moving the page a little less, on its own clock while the writer types.
 * Real momentum comes from the operating system and can't be produced in a
 * test (Playwright can't send wheel input while it types), so a timer in the
 * page sends the same events. They can't be cancelled, as in Chrome.
 * Resolves when the coasting has died out, with the longest time in ms
 * between two of its events.
 */
const coast = (page: Page, from: number) =>
  page.evaluate(
    (from) =>
      new Promise<number>((resolve) => {
        const el = document.querySelector<HTMLElement>(".document-scroll")!;
        let delta = from;
        let last = performance.now();
        let longest = 0;
        const id = setInterval(() => {
          const now = performance.now();
          longest = Math.max(longest, now - last);
          last = now;
          el.dispatchEvent(
            new WheelEvent("wheel", { deltaY: delta, bubbles: true }),
          );
          el.scrollTop += delta;
          delta *= 0.92;
          if (Math.abs(delta) < 1) {
            clearInterval(id);
            resolve(longest);
          }
        }, 16);
      }),
    from,
  );
/**
 * Resolves once the page has stood still for three animation frames in a
 * row: the glide or a wheel scroll has done its last step. Counted in
 * frames, not time, as both move once a frame, and WebKit on Linux paints
 * the long writing on its shadowed sheet at only about ten frames a second.
 */
const atRest = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const el = document.querySelector(".document-scroll")!;
        let last = el.scrollTop;
        let still = 0;
        const step = () => {
          still = el.scrollTop === last ? still + 1 : 0;
          last = el.scrollTop;
          if (still === 3) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
  );
/**
 * Brings the caret line to the middle by typing, then types one key while a
 * flick coasts (see `coast`), and resolves with how far the caret line is
 * from the middle once the page has come to rest.
 *
 * The page's timer can stall on a busy machine. A stall longer than the
 * app's gap between two events of one wheel stream (WHEEL_STREAM_GAP in
 * src/typewriter.ts) makes the events after it a fresh swipe, which the app
 * rightly follows. Such a run doesn't test coasting, so it is run again, up
 * to three times; a run without a stall must pass.
 */
async function typeWhileCoasting(page: Page, from: number, near: number) {
  for (let attempt = 1; ; attempt++) {
    await page.keyboard.type("A");
    await expect
      .poll(async () => Math.abs(await caretOffset(page)))
      .toBeLessThan(near);
    const coasting = coast(page, from);
    await page.waitForTimeout(150);
    // One keystroke while the page is still coasting.
    await page.keyboard.type("B");
    const stall = await coasting;
    await atRest(page);
    const offset = Math.abs(await caretOffset(page));
    if (offset < near || stall < 250 || attempt === 3) return offset;
  }
}
/**
 * Clicks a line near the top of the screen, types there so the glide sets
 * off to bring it to the middle, and scrolls the wheel down while the glide
 * still moves up. The page must follow the wheel and stay there.
 *
 * On a busy machine the glide can be over before the wheel event comes; such
 * a run doesn't test a wheel during the glide, so it is run again, up to
 * three times.
 */
async function wheelDuringGlide(page: Page) {
  for (let attempt = 1; ; attempt++) {
    const box = await page.evaluate(() => {
      const area = document
        .querySelector(".document-scroll")!
        .getBoundingClientRect();
      const p = [...document.querySelectorAll(".tiptap p")]
        .map((el) => el.getBoundingClientRect())
        .find((r) => r.top > area.top + 20);
      return { x: p!.left + 30, y: p!.top + 8 };
    });
    await page.mouse.click(box.x, box.y);
    // Where the page is when the wheel event comes, and whether the glide
    // moved it since the frame before.
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>(".document-scroll")!;
      const w = window as unknown as {
        wheelAt?: { top: number; gliding: boolean };
      };
      delete w.wheelAt;
      let previous = el.scrollTop;
      const step = () => {
        previous = el.scrollTop;
        if (!w.wheelAt) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
      el.addEventListener(
        "wheel",
        () => {
          w.wheelAt = {
            top: el.scrollTop,
            gliding: Math.abs(el.scrollTop - previous) > 1,
          };
        },
        { once: true, capture: true },
      );
    });
    await page.keyboard.type("y");
    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, 900);
    const at = await page.evaluate(
      () =>
        (window as unknown as { wheelAt?: { top: number; gliding: boolean } })
          .wheelAt,
    );
    expect(at).toBeTruthy();
    if (!at!.gliding && attempt < 3) continue;
    expect(at!.gliding).toBe(true);
    // The page comes to rest where the wheel took it.
    await expect
      .poll(async () => {
        const trace = await scrollTrace(page, 150);
        return trace[trace.length - 1] - trace[0];
      })
      .toBe(0);
    const scrolled = await scrollTop(page);
    expect(scrolled).toBeGreaterThan(at!.top + 500);
    // Nothing pulls the page back afterwards.
    await page.waitForTimeout(400);
    expect(Math.abs((await scrollTop(page)) - scrolled)).toBeLessThan(2);
    return;
  }
}
const find = (page: Page) =>
  page.getByRole("textbox", { name: "Find in document", exact: true });

test.describe("writing focus", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("typewriter scrolling keeps the caret line in the middle, start to end", async ({
    page,
  }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await page.keyboard.press("ControlOrMeta+Shift+L");
    await expect(page.locator(".focus-notice")).toHaveText(
      "Typewriter mode on",
    );
    await expect(page.locator("html")).toHaveClass(/margin-typewriter/);
    // Said once to screen readers, from outside the writing area.
    await expect(
      page.locator("[aria-live]", { hasText: "Typewriter mode on" }),
    ).toHaveCount(1);
    await expect(
      page.locator(".main [aria-live]", { hasText: "Typewriter mode" }),
    ).toHaveCount(0);
    // The note centres on the writing area, like the formatting bar.
    const centre = async (selector: string) => {
      const box = (await page.locator(selector).boundingBox())!;
      return box.x + box.width / 2;
    };
    expect(
      Math.abs(
        (await centre(".focus-notice-text")) - (await centre(".formatbar")),
      ),
    ).toBeLessThan(2);

    // At the very end of the document.
    await page.locator(".tiptap p").last().click();
    await page.keyboard.press(keys.documentEnd);
    await page.keyboard.type(" More words at the end.");
    await expect
      .poll(async () => Math.abs(await caretOffset(page)))
      .toBeLessThan(20);

    // At the very start.
    await page.keyboard.press(keys.documentStart);
    await page.keyboard.type("A");
    await expect
      .poll(async () => Math.abs(await caretOffset(page)))
      .toBeLessThan(20);

    // A wheel scroll is not snapped back, nor is a click elsewhere.
    await page.mouse.move(640, 400);
    const top = await scrollTop(page);
    await page.mouse.wheel(0, 900);
    await expect.poll(() => scrollTop(page)).not.toBe(top);
    await atRest(page);
    const scrolled = await scrollTop(page);
    expect(scrolled).toBeGreaterThan(500);
    await page.waitForTimeout(400);
    expect(await scrollTop(page)).toBe(scrolled);
    // A click on text near the top of the screen, which Playwright's own
    // click would first scroll into view.
    const box = await page.evaluate(() => {
      const area = document
        .querySelector(".document-scroll")!
        .getBoundingClientRect();
      const p = [...document.querySelectorAll(".tiptap p")]
        .map((el) => el.getBoundingClientRect())
        .find((r) => r.top > area.top + 20);
      return { x: p!.left + 30, y: p!.top + 8 };
    });
    await page.mouse.click(box.x, box.y);
    await page.waitForTimeout(400);
    expect(Math.abs((await scrollTop(page)) - scrolled)).toBeLessThan(2);
    // Typing brings the line back to the middle.
    await page.keyboard.type("x");
    await expect
      .poll(async () => Math.abs(await caretOffset(page)))
      .toBeLessThan(20);

    // A wheel scroll while the glide still moves wins at once: the glide
    // stops and the page follows the wheel. WebKit on macOS used to drop it.
    await wheelDuringGlide(page);

    // It is remembered.
    await waitForSave(page);
    await page.reload();
    await expect(page.locator(".tiptap")).toBeVisible();
    await expect(page.locator("html")).toHaveClass(/margin-typewriter/);
  });

  test("without typewriter scrolling, typing doesn't recenter", async ({
    page,
  }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await page.locator(".tiptap p").first().click();
    await page.keyboard.type("A");
    await page.waitForTimeout(300);
    expect(await scrollTop(page)).toBe(0);
  });

  test("typewriter mode fades every paragraph but the current one, from the top bar too", async ({
    page,
  }) => {
    await start(page);
    await importFile(
      page,
      "Fade.md",
      "First paragraph. Still the first.\n\nAnna met Jo at noon. Then they left. Finally home.\n",
    );
    const color = (index: number) =>
      page.evaluate(
        (i) =>
          getComputedStyle(document.querySelectorAll(".tiptap p")[i]).color,
        index,
      );
    const normal = await color(0);
    await page
      .locator(".tiptap p")
      .nth(1)
      .click({ position: { x: 5, y: 5 } });
    // The old dimming shortcut does nothing now.
    await page.keyboard.press("ControlOrMeta+Shift+D");
    await expect(page.locator(".tiptap")).not.toHaveAttribute("data-fade");

    const button = page.getByRole("button", {
      name: /^Typewriter mode/,
    });
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveClass(/margin-typewriter/);
    await expect(page.locator(".tiptap")).toHaveAttribute("data-fade", "");
    await page
      .locator(".tiptap p")
      .nth(1)
      .click({ position: { x: 5, y: 5 } });
    await expect(page.locator(".tiptap p").nth(1)).toHaveClass(
      /is-focus-block/,
    );
    const dimmed = await page.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--text-dimmed")
        .trim(),
    );
    expect(dimmed).toMatch(/^#[0-9a-f]{6}$/);
    // After the fade, the other paragraph carries the dimmed color; the
    // whole current paragraph keeps full strength.
    await expect.poll(() => color(0)).not.toBe(normal);
    expect(await color(1)).toBe(normal);

    // The shortcut turns both off together.
    await page.keyboard.press("ControlOrMeta+Shift+L");
    await expect(page.locator(".focus-notice")).toHaveText(
      "Typewriter mode off",
    );
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator(".tiptap")).not.toHaveAttribute("data-fade");
    await expect(page.locator("html")).not.toHaveClass(/margin-typewriter/);
    await expect.poll(() => color(0)).toBe(normal);
  });

  test("typewriter mode is set in Settings and fullscreen enters and leaves", async ({
    page,
  }) => {
    await start(page);
    await page.keyboard.press("ControlOrMeta+,");
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("tab", { name: "Appearance" }).click();
    await dialog.getByRole("switch", { name: "Typewriter mode" }).click();
    await expect(page.locator("html")).toHaveClass(/margin-typewriter/);
    await expect(page.locator(".tiptap")).toHaveAttribute("data-fade", "");
    await expect(
      dialog.getByRole("combobox", { name: "Dim text" }),
    ).toHaveCount(0);
    await dialog.getByRole("button", { name: "Enter full screen" }).click();
    await expect
      .poll(() => page.evaluate(() => !!document.fullscreenElement))
      .toBe(true);
    await dialog.getByRole("button", { name: "Leave full screen" }).click();
    await expect
      .poll(() => page.evaluate(() => !!document.fullscreenElement))
      .toBe(false);
    // Esc itself belongs to the browser while in full screen, so the
    // shortcut is tested from the writing.
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await expect
      .poll(() => page.evaluate(() => !!document.fullscreenElement))
      .toBe(true);
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await expect
      .poll(() => page.evaluate(() => !!document.fullscreenElement))
      .toBe(false);
  });

  test("typing while a flick still coasts lands the line in the middle at once", async ({
    page,
  }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await page.keyboard.press("ControlOrMeta+Shift+L");
    await page.locator(".tiptap p").nth(20).click();
    expect(await typeWhileCoasting(page, 60, 20)).toBeLessThan(20);

    // A fresh swipe after a pause still scrolls freely and stays put.
    await page.mouse.move(640, 300);
    const before = await scrollTop(page);
    await page.mouse.wheel(0, 600);
    await expect.poll(() => scrollTop(page)).not.toBe(before);
    await atRest(page);
    const after = await scrollTop(page);
    await page.waitForTimeout(300);
    expect(await scrollTop(page)).toBe(after);
    expect(Math.abs(await caretOffset(page))).toBeGreaterThan(200);
  });

  test("the same in the source view", async ({ page }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await page.keyboard.press("ControlOrMeta+Shift+L");
    await switchSource(page);
    await page.getByRole("textbox", { name: "Markdown source editor" }).click();
    await page.keyboard.press(keys.documentEnd);
    // Upwards, away from the caret at the end.
    expect(await typeWhileCoasting(page, -60, 24)).toBeLessThan(24);
  });

  test("with reduced motion, typewriter scrolling jumps without gliding", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await start(page);
    await importFile(page, "Long.md", paragraphs(30));
    await page.keyboard.press("ControlOrMeta+Shift+L");
    await page.locator(".tiptap p").first().click();
    await page.keyboard.press(keys.documentEnd);
    await page.keyboard.type("z");
    // Centered on the next frame, not over a glide.
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => r(null))),
    );
    expect(Math.abs(await caretOffset(page))).toBeLessThan(20);
  });

  test("typewriter scrolling works in the source view", async ({ page }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await page.keyboard.press("ControlOrMeta+Shift+L");
    await switchSource(page);
    const source = page.getByRole("textbox", {
      name: "Markdown source editor",
    });
    await expect(source).toBeVisible();
    await source.click();
    await page.keyboard.press(keys.documentEnd);
    await page.keyboard.type(" end");
    await expect
      .poll(async () => Math.abs(await caretOffset(page)))
      .toBeLessThan(24);
  });

  test("fading leaves find matches readable, and the current one marked", async ({
    page,
  }) => {
    await start(page);
    await importFile(
      page,
      "Find.md",
      "The lamp was lit. Nothing else.\n\nShe climbed the stairs to the lamp room. The lamp was there.\n\nThe lamp turned all night.\n",
    );
    await page.locator(".tiptap p").first().click();
    await page.keyboard.press("ControlOrMeta+Shift+L");
    await expect(page.locator(".tiptap")).toHaveAttribute("data-fade", "");
    await page.keyboard.press("ControlOrMeta+F");
    await find(page).fill("lamp");
    await expect(page.locator(".tiptap .find-match")).toHaveCount(4);
    // The third match: the other matches lie in faded paragraphs.
    const status = page.locator(".document-find [role=status]");
    await expect(status).toHaveText(/of 4/);
    await expect(async () => {
      if ((await status.textContent()) !== "3 of 4")
        await find(page).press("Enter");
      await expect(status).toHaveText("3 of 4", { timeout: 500 });
    }).toPass({ timeout: 10000 });
    const colors = () =>
      page.evaluate(() => {
        const css = getComputedStyle(document.documentElement);
        const resolve = (v: string) => {
          const probe = document.createElement("span");
          probe.style.color = css.getPropertyValue(v);
          document.body.append(probe);
          const c = getComputedStyle(probe).color;
          probe.remove();
          return c;
        };
        return {
          current: getComputedStyle(
            document.querySelector(".tiptap .find-match.current")!,
          ).color,
          others: [
            ...document.querySelectorAll(".tiptap .find-match:not(.current)"),
          ].map((el) => getComputedStyle(el).color),
          matchText: resolve("--search-match-foreground"),
          text: resolve("--foreground"),
        };
      });
    await expect
      .poll(async () => {
        const c = await colors();
        return c.current === c.matchText && c.others.every((o) => o === c.text);
      })
      .toBe(true);
  });

  test("stepping through matches and replacing don't fight typewriter scrolling", async ({
    page,
  }) => {
    await start(page);
    const text = Array.from({ length: 40 }, (_, i) =>
      i % 8 === 3
        ? `Paragraph ${i + 1} mentions the beacon once, then goes on so that it wraps across more than one line in the column.`
        : `Paragraph ${i + 1} has a few sentences in it. It goes on a little so that it wraps across more than one line in the column.`,
    ).join("\n\n");
    await importFile(page, "Beacon.md", text);
    await page.keyboard.press("ControlOrMeta+Shift+L");
    await page.locator(".tiptap p").first().click();
    await page.keyboard.type("A");
    await page.keyboard.press(await replaceKeys(page));
    await find(page).fill("beacon");
    for (let i = 0; i < 4; i++) {
      await find(page).press("Enter");
      const trace = await scrollTrace(page);
      expect(reverses(trace), `step ${i}: ${trace.join(",")}`).toBe(false);
      // The current match ends in view.
      const visible = await page.evaluate(() => {
        const area = document
          .querySelector(".document-scroll")!
          .getBoundingClientRect();
        const r = document
          .querySelector(".tiptap .find-match.current")!
          .getBoundingClientRect();
        return r.top >= area.top && r.bottom <= area.bottom
          ? true
          : `${r.top},${r.bottom} in ${area.top},${area.bottom}`;
      });
      expect(visible, `step ${i}: ${trace.join(",")}`).toBe(true);
    }
    await page
      .getByRole("textbox", { name: "Replace with", exact: true })
      .fill("lantern");
    await page
      .getByRole("textbox", { name: "Replace with", exact: true })
      .press("Enter");
    const trace = await scrollTrace(page);
    expect(reverses(trace), trace.join(",")).toBe(false);
    await expect(page.locator(".tiptap")).toContainText("lantern");

    // The same in the source view.
    await switchSource(page);
    const source = page.getByRole("textbox", {
      name: "Markdown source editor",
    });
    await source.click();
    await page.keyboard.type("A");
    await find(page).click();
    await find(page).fill("beacon");
    for (let i = 0; i < 3; i++) {
      await find(page).press("Enter");
      const steps = await scrollTrace(page);
      expect(reverses(steps), `source step ${i}: ${steps.join(",")}`).toBe(
        false,
      );
      await expect(
        page.locator(".cm-editor .find-match.current"),
      ).toBeInViewport();
    }
  });

  test("with find and version history open, the caret line still centres and fades", async ({
    page,
  }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await page.keyboard.press("ControlOrMeta+Shift+L");
    await page.keyboard.press("ControlOrMeta+F");
    await page.keyboard.press("ControlOrMeta+Alt+Shift+H");
    await expect(page.locator(".history-panel")).toBeVisible();
    await page.locator(".tiptap p").nth(20).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" More.");
    await expect
      .poll(async () => Math.abs(await caretOffset(page)))
      .toBeLessThan(20);
    // The focused paragraph is the one the caret is in, shifted or not.
    const inFocus = await page.evaluate(() => {
      const node = getSelection()!.focusNode!;
      const el = node.nodeType === 1 ? (node as Element) : node.parentElement!;
      return !!el.closest(".is-focus-block");
    });
    expect(inFocus).toBe(true);
  });

  test("Esc leaves focus mode, then find, then version history; cards sit below Exit focus", async ({
    page,
  }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(10));
    await page.keyboard.press("ControlOrMeta+Shift+L");
    await page.locator(".tiptap p").nth(3).click();
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
    await expect(page.locator(".topbar")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+F");
    await page.keyboard.press("ControlOrMeta+Alt+Shift+H");
    await expect(find(page)).toBeVisible();
    await expect(page.locator(".history-panel")).toBeVisible();
    // With typewriter mode on, the cards still start below the button.
    const exit = await page.locator(".exit-focus").boundingBox();
    for (const card of [".document-find", ".history-panel"])
      expect(
        (await page.locator(card).boundingBox())!.y,
        card,
      ).toBeGreaterThanOrEqual(exit!.y + exit!.height);

    await page.keyboard.press("Escape");
    await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);
    await expect(find(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(find(page)).toBeHidden();
    await expect(page.locator(".history-panel")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".history-panel")).toBeHidden();
    // None of that touches typewriter mode.
    await expect(page.locator(".tiptap")).toHaveAttribute("data-fade", "");
  });

  test("a previewed version keeps its usual top space in typewriter mode", async ({
    page,
  }) => {
    await start(page);
    await page.keyboard.press("ControlOrMeta+Shift+L");
    const padding = await page.evaluate(() => {
      const scroll = document.querySelector(".document-scroll")!;
      const probe = document.createElement("article");
      probe.className = "document version-document";
      scroll.append(probe);
      const top = parseFloat(getComputedStyle(probe).paddingTop);
      probe.remove();
      return {
        preview: top,
        writing: parseFloat(
          getComputedStyle(document.querySelector("article.document")!)
            .paddingTop,
        ),
      };
    });
    // The writing gets half a screen; a version being read doesn't.
    expect(padding.writing).toBeGreaterThan(300);
    expect(padding.preview).toBeLessThan(120);
  });

  test("after a resize, typing brings the caret line back to the new middle", async ({
    page,
  }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await page.keyboard.press("ControlOrMeta+Shift+L");
    await page.locator(".tiptap p").nth(20).click();
    await page.keyboard.type("A");
    await expect
      .poll(async () => Math.abs(await caretOffset(page)))
      .toBeLessThan(20);
    await page.setViewportSize({ width: 1000, height: 560 });
    await page.keyboard.type("B");
    await expect
      .poll(async () => Math.abs(await caretOffset(page)))
      .toBeLessThan(20);
  });

  test("typewriter scrolling reaches both ends in the source view", async ({
    page,
  }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await page.keyboard.press("ControlOrMeta+Shift+L");
    await switchSource(page);
    const source = page.getByRole("textbox", {
      name: "Markdown source editor",
    });
    await source.click();
    await page.keyboard.press(keys.documentStart);
    await page.keyboard.type("A");
    await expect
      .poll(async () => Math.abs(await caretOffset(page)))
      .toBeLessThan(24);
    await page.keyboard.press(keys.documentEnd);
    await page.keyboard.type(" end");
    await expect
      .poll(async () => Math.abs(await caretOffset(page)))
      .toBeLessThan(24);
    // Only the caret's paragraph is at full strength.
    await expect(page.locator(".cm-editor")).toHaveAttribute("data-fade", "");
    await expect(page.locator(".cm-line.cm-focus-line")).toHaveCount(1);
  });
});

test("on a phone, typing stays centred and the file sheet still opens", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await importFile(page, "Long.md", paragraphs(30));
  // No keyboard on a phone: the File menu's switch.
  await switchTypewriter(page);
  await expect(page.locator(".tiptap")).toHaveAttribute("data-fade", "");
  await page.locator(".tiptap p").nth(10).click();
  await page.keyboard.type("A word or two.");
  // Centred in the space above the formatting bar, so a little higher than
  // the middle of the whole writing area.
  const higher = await page.evaluate(
    () =>
      (document.querySelector(".document-scroll")!.getBoundingClientRect()
        .bottom -
        document.querySelector(".formatbar")!.getBoundingClientRect().top) /
      2,
  );
  await expect
    .poll(async () => Math.abs((await caretOffset(page)) + higher))
    .toBeLessThan(20);
  await page.getByRole("button", { name: "Show files", exact: true }).click();
  await expect(page.locator('[data-slot="sheet-content"]')).toBeVisible();
});
