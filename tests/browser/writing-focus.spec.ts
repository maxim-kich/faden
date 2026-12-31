import { test, expect, type Page } from "./test";
import {
  keys,
  waitForSave,
  switchSource,
  enterFocusMode,
  focusWithoutFullScreen,
  settle,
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
    // The page may hear of the wheel a moment later.
    const heard = await page.waitForFunction(
      () =>
        (window as unknown as { wheelAt?: { top: number; gliding: boolean } })
          .wheelAt,
    );
    const at = (await heard.jsonValue())!;
    if (!at.gliding && attempt < 3) continue;
    expect(at.gliding).toBe(true);
    // The page comes to rest where the wheel took it.
    await expect
      .poll(async () => {
        const trace = await scrollTrace(page, 150);
        return trace[trace.length - 1] - trace[0];
      })
      .toBe(0);
    const scrolled = await scrollTop(page);
    expect(scrolled).toBeGreaterThan(at.top + 500);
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

  test("hyper focus keeps the caret line in the middle, start to end", async ({
    page,
  }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await expect(page.locator("html")).not.toHaveClass(/margin-typewriter/);
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
    await expect(page.locator("html")).toHaveClass(/margin-typewriter/);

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

    // Leaving focus mode ends it.
    await page.getByRole("button", { name: /^Exit focus/ }).click();
    await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);
    await expect(page.locator("html")).not.toHaveClass(/margin-typewriter/);
  });

  test("the Focus mode button leaves the caret in the writing, its line in the middle", async ({
    page,
  }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await page.locator(".tiptap p").nth(20).click();
    await enterFocusMode(page);
    await expect(page.locator(".tiptap")).toBeFocused();
    await expect
      .poll(async () => Math.abs(await caretOffset(page)))
      .toBeLessThan(20);
    await page.keyboard.type("Typed at once ");
    await expect(page.locator(".tiptap p").nth(20)).toContainText(
      "Typed at once",
    );
  });

  test("without a caret on screen, the Focus mode button puts it at the end of the paragraph in the middle", async ({
    page,
  }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await page.locator(".tiptap p").first().click();
    // Scrolled on, away from the caret.
    await page.evaluate(() => {
      document.querySelector(".document-scroll")!.scrollTop = 2000;
    });
    await page.mouse.move(5, 400);
    await enterFocusMode(page);
    await expect(page.locator(".tiptap")).toBeFocused();
    const at = await page.evaluate(() => {
      const range = getSelection()!.getRangeAt(0);
      const p = (
        range.startContainer.nodeType === 1
          ? (range.startContainer as Element)
          : range.startContainer.parentElement
      )!.closest("p")!;
      return {
        index: [...p.parentElement!.children].indexOf(p),
        end:
          range.startOffset === (range.startContainer.textContent ?? "").length,
      };
    });
    expect(at.index).toBeGreaterThan(5);
    expect(at.end).toBe(true);
    await expect
      .poll(async () => Math.abs(await caretOffset(page)))
      .toBeLessThan(20);
  });

  test("a caret at the very start, where a file opens, goes to the end of the paragraph in the middle", async ({
    page,
  }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await page.locator(".tiptap p").first().click();
    await page.keyboard.press(keys.documentStart);
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
    const offset = await page.evaluate(() => getSelection()!.focusOffset);
    expect(offset).toBeGreaterThan(0);
    await expect
      .poll(async () => Math.abs(await caretOffset(page)))
      .toBeLessThan(20);
  });

  test("outside focus mode, typing doesn't recenter", async ({ page }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await page.locator(".tiptap p").first().click();
    await page.keyboard.type("A");
    await page.waitForTimeout(300);
    expect(await scrollTop(page)).toBe(0);
  });

  test("hyper focus fades every paragraph but the current one, only in focus mode", async ({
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
    // The old dimming and typewriter shortcuts do nothing now.
    for (const old of ["ControlOrMeta+Shift+D", "ControlOrMeta+Shift+L"]) {
      await page.keyboard.press(old);
      await expect(page.locator(".tiptap")).not.toHaveAttribute("data-fade");
      await expect(page.locator("html")).not.toHaveClass(/margin-typewriter/);
    }
    // Typewriter mode is no longer a view of its own.
    await expect(
      page.getByRole("button", { name: /^Typewriter mode/ }),
    ).toHaveCount(0);

    await enterFocusMode(page);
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

    // Leaving focus mode turns both off together.
    await page.getByRole("button", { name: /^Exit focus/ }).click();
    await expect(page.locator(".tiptap")).not.toHaveAttribute("data-fade");
    await expect(page.locator("html")).not.toHaveClass(/margin-typewriter/);
    await expect.poll(() => color(0)).toBe(normal);
  });

  test("hyper focus and full screen are on to start with, come and go with focus mode, and can be turned off in Settings", async ({
    page,
  }) => {
    await start(page);
    const fullscreen = () => page.evaluate(() => !!document.fullscreenElement);
    const exit = page.getByRole("button", { name: /^Exit focus/ });
    await page.locator(".tiptap").click();
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
    await expect(page.locator("html")).toHaveClass(/margin-typewriter/);
    await expect.poll(fullscreen).toBe(true);
    await expect(page.locator("html")).toHaveClass(/margin-fullscreen/);
    await exit.click();
    await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);
    await expect.poll(fullscreen).toBe(false);
    await expect(page.locator("html")).not.toHaveClass(/margin-typewriter/);

    // Leaving full screen (Esc, which the browser keeps for itself) leaves
    // focus mode too.
    await page.locator(".tiptap").click();
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect.poll(fullscreen).toBe(true);
    await page.evaluate(() => document.exitFullscreen());
    await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);
    await expect(page.locator("html")).not.toHaveClass(/margin-typewriter/);
    // The old full screen shortcut does nothing now.
    await page.locator(".tiptap").click();
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await page.waitForTimeout(300);
    expect(await fullscreen()).toBe(false);

    await page.keyboard.press("ControlOrMeta+,");
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("tab", { name: "Appearance" }).click();
    const hyper = dialog.getByRole("switch", { name: "Hyper focus" });
    const full = dialog.getByRole("switch", { name: "Full screen" });
    await expect(hyper).toBeChecked();
    await expect(full).toBeChecked();
    await expect(
      dialog.getByRole("switch", { name: "Typewriter mode" }),
    ).toHaveCount(0);
    await hyper.click();
    await full.click();
    await expect(hyper).not.toBeChecked();
    await expect(full).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.locator(".tiptap").click();
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
    await page.waitForTimeout(300);
    expect(await fullscreen()).toBe(false);
    await expect(page.locator("html")).not.toHaveClass(/margin-typewriter/);
    await expect(page.locator(".tiptap")).not.toHaveAttribute("data-fade");
    await exit.click();
    await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);

    // Remembered. The header's moving copy, with a "Saved" of its own, is
    // gone first.
    await expect(page.locator(".focus-copy")).toHaveCount(0);
    await waitForSave(page);
    await page.reload();
    await expect(page.locator(".tiptap")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+,");
    await dialog.getByRole("tab", { name: "Appearance" }).click();
    await expect(hyper).not.toBeChecked();
    await expect(full).not.toBeChecked();
  });

  // WebKit sometimes tells of neither change when the screen is filled and
  // left again quickly; the second test makes sure of it, in every browser.
  for (const told of [true, false])
    test(`focus mode started again while the screen is still being left fills it again${told ? "" : ", also when the browser doesn't say it was left"}`, async ({
      page,
    }) => {
      if (!told)
        await page.addInitScript(() =>
          window.addEventListener(
            "fullscreenchange",
            (event) => event.stopImmediatePropagation(),
            true,
          ),
        );
      // Counts the times the browser says it has filled or left the screen.
      await page.addInitScript(() => {
        const answered = { filled: 0, left: 0 };
        Object.assign(window, { answered });
        const fill = Element.prototype.requestFullscreen;
        Element.prototype.requestFullscreen = async function (options) {
          await fill.call(this, options);
          answered.filled++;
        };
        const leave = Document.prototype.exitFullscreen;
        Document.prototype.exitFullscreen = async function () {
          await leave.call(this);
          answered.left++;
        };
      });
      const answered = () => page.evaluate(() => (window as any).answered);
      // At once, without waiting for the move.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await start(page);
      await importFile(page, "Long.md", paragraphs(10));
      await page.locator(".tiptap p").nth(3).click();
      const full = () => page.evaluate(() => !!document.fullscreenElement);
      await page.keyboard.press("ControlOrMeta+Shift+F");
      await expect.poll(answered).toEqual({ filled: 1, left: 0 });
      // Left and started again before the window has left full screen.
      await page.evaluate(() => {
        const key = (init: KeyboardEventInit) =>
          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", { bubbles: true, ...init }),
          );
        key({ key: "Escape" });
        key({
          key: "F",
          code: "KeyF",
          shiftKey: true,
          ctrlKey: true,
          metaKey: true,
        });
      });
      await expect.poll(answered).toEqual({ filled: 2, left: 1 });
      expect(await full()).toBe(true);
      await expect(page.locator(".app")).toHaveClass(/focus-mode/);
      // Still focus mode's own, so it goes with it.
      await page.getByRole("button", { name: /^Exit focus/ }).click();
      await expect.poll(full).toBe(false);
    });

  test("Esc just after find ended focus mode closes find, also when the browser takes it to leave full screen", async ({
    page,
  }) => {
    await start(page);
    await page.locator(".tiptap").click();
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect
      .poll(() => page.evaluate(() => !!document.fullscreenElement))
      .toBe(true);
    // Find's shortcut, then the browser leaving full screen on Esc before
    // the app does: the page never hears that key.
    const opened = await page.evaluate(async () => {
      // The app leaves full screen once focus mode's move is done: held back
      // here, so the browser is first on a slow machine too.
      const wait = window.setTimeout;
      window.setTimeout = ((run: () => void, ms = 0) =>
        wait(run, ms > 400 ? ms + 60_000 : ms)) as typeof setTimeout;
      let opened = false;
      new MutationObserver(() => {
        opened ||= !!document.querySelector(".document-find:not(.leaving)");
      }).observe(document.body, { childList: true, subtree: true });
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "f",
          code: "KeyF",
          ctrlKey: true,
          metaKey: true,
          bubbles: true,
        }),
      );
      await document.exitFullscreen();
      return opened;
    });
    expect(opened).toBe(true);
    await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);
    await expect(
      page.getByRole("textbox", { name: "Find in document" }),
    ).toHaveCount(0);
    await expect(page.locator(".tiptap")).toBeFocused();
  });

  test.describe("with comments", () => {
    test.use({ flags: "comments" });

    for (const [ended, end] of [
      [
        "the button",
        (page: Page) =>
          page.getByRole("button", { name: /^Exit focus/ }).click(),
      ],
      ["find", (page: Page) => page.keyboard.press("ControlOrMeta+F")],
    ] as const)
      test(`a comment being written stays as the browser leaves full screen just after ${ended} ended focus mode`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await start(page);
        await importFile(page, "Boats.md", "Mara counted the boats twice.");
        await page.locator(".tiptap").click();
        await page.keyboard.press("ControlOrMeta+Shift+F");
        await expect
          .poll(() => page.evaluate(() => !!document.fullscreenElement))
          .toBe(true);
        // The app leaves full screen once focus mode's move is done: held
        // back, so the comment is written before that.
        await page.evaluate(() => {
          const wait = window.setTimeout;
          window.setTimeout = ((run: () => void, ms = 0) =>
            wait(run, ms > 400 ? ms + 60_000 : ms)) as typeof setTimeout;
        });
        await end(page);
        await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);
        const find = page.getByRole("textbox", { name: "Find in document" });
        if (ended === "find") await expect(find).toBeFocused();
        await page
          .locator(".tiptap p")
          .first()
          .dblclick({ position: { x: 12, y: 12 } });
        await page.getByRole("button", { name: /^Add comment/ }).click();
        const note = page.getByRole("textbox", {
          name: "Comment",
          exact: true,
        });
        await expect(note).toBeFocused();
        await note.pressSequentially("Too soon?");
        const full = await page.evaluate(async () => {
          const full = !!document.fullscreenElement;
          // Heard by the page before this goes on.
          const left = new Promise((heard) =>
            document.addEventListener("fullscreenchange", heard, {
              once: true,
            }),
          );
          await document.exitFullscreen();
          await left;
          return full;
        });
        expect(full).toBe(true);
        await settle(page);
        await expect(note).toHaveValue("Too soon?");
        await expect(note).toBeFocused();
        if (ended === "find") await expect(find).toBeVisible();
      });
  });

  test("focus mode left and started again just after the browser left full screen stays on", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await start(page);
    await importFile(page, "Long.md", paragraphs(10));
    await page.locator(".tiptap p").nth(3).click();
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect
      .poll(() => page.evaluate(() => !!document.fullscreenElement))
      .toBe(true);
    // The browser leaves full screen (Esc); before the window has settled,
    // focus mode is left and started again.
    await page.evaluate(async () => {
      // Its own news, not a late one of filling it.
      const left = new Promise<void>((resolve) => {
        const heard = () => {
          if (document.fullscreenElement) return;
          document.removeEventListener("fullscreenchange", heard);
          resolve();
        };
        document.addEventListener("fullscreenchange", heard);
      });
      await document.exitFullscreen();
      await left;
      // As a key press would come: after the app has heard of it.
      await new Promise((resolve) => setTimeout(resolve));
      const key = () =>
        document.activeElement!.dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            key: "F",
            code: "KeyF",
            shiftKey: true,
            ctrlKey: true,
            metaKey: true,
          }),
        );
      key();
      key();
    });
    await page.waitForTimeout(600);
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
  });

  test("typing while a flick still coasts lands the line in the middle at once", async ({
    page,
  }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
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
    await switchSource(page);
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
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
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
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
    await switchSource(page);
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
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

  test("find leaves focus mode, and hyper focus with it", async ({ page }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(10));
    await page.locator(".tiptap p").nth(3).click();
    await page.keyboard.press("ControlOrMeta+F");
    await expect(find(page)).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
    await expect(page.locator(".topbar")).toHaveCount(0);
    await expect(find(page)).toHaveCount(0);
    await expect(page.locator(".tiptap")).toHaveAttribute("data-fade", "");

    await page.keyboard.press("ControlOrMeta+F");
    await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);
    await expect(find(page)).toBeVisible();
    await expect(page.locator(".tiptap")).not.toHaveAttribute("data-fade");
    await expect(page.locator("html")).not.toHaveClass(/margin-typewriter/);
  });

  test("after a resize, typing brings the caret line back to the new middle", async ({
    page,
  }) => {
    await start(page);
    await importFile(page, "Long.md", paragraphs(40));
    await focusWithoutFullScreen(page);
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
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
    await switchSource(page);
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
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

test("on a phone, typing in focus mode stays centred", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await importFile(page, "Long.md", paragraphs(30));
  // A browser here fills the screen at its own size, not a phone's.
  await focusWithoutFullScreen(page);
  // No keyboard on a phone: the File menu's row.
  await enterFocusMode(page);
  await expect(page.locator(".tiptap")).toHaveAttribute("data-fade", "");
  await page.locator(".tiptap p").nth(10).click();
  await page.keyboard.type("A word or two.");
  // Touch or not, focus mode puts the formatting bar away on a phone, so
  // the line is centred in the whole writing area.
  await expect(page.locator(".formatbar")).toHaveCount(0);
  await expect
    .poll(async () => Math.abs(await caretOffset(page)))
    .toBeLessThan(20);
});
