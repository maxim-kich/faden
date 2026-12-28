// Settings → Dictation: the switch, where the microphone
// is, how it starts, the languages and the shortcuts. The voice is a test's
// own (testVoice in src/platform/demoVoice.ts).
import { test, expect, type Page } from "./test";
import {
  dialogClosed,
  enterFocusMode,
  focusWithoutFullScreen,
  followDialogs,
} from "./helpers";
import { openText } from "./dictating";
import type { TestLanguages, TestVoice } from "../../src/platform/demoVoice";

const writing = (page: Page) =>
  page.getByRole("textbox", { name: "Document text" });
const microphone = (page: Page) =>
  page.getByRole("button", { name: "Dictate", exact: true });
const dialog = (page: Page) => page.getByRole("dialog", { name: "Settings" });
const languages = (page: Page) =>
  dialog(page)
    .getByRole("list", { name: "Languages to switch between" })
    .getByRole("listitem");

async function openSettings(page: Page, section = "Dictation") {
  if (!(await dialog(page).isVisible()))
    await page.keyboard.press("ControlOrMeta+,");
  await dialog(page).getByRole("tab", { name: section, exact: true }).click();
}
async function closeSettings(page: Page) {
  await page.keyboard.press("Escape");
  await dialogClosed(page);
}
async function choose(page: Page, label: string, option: string) {
  await dialog(page).getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  // Closed all the way: until then Esc would be the list's.
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(
    dialog(page).getByRole("combobox", { name: label }),
  ).toContainText(option);
}
async function open(page: Page) {
  await page.goto("/?voice=test");
  await expect(writing(page)).toBeVisible();
  await followDialogs(page);
}
async function turnOn(page: Page) {
  await openSettings(page);
  await dialog(page).getByRole("switch", { name: "Use dictation" }).click();
  // By its class: what is behind the dialog has no role.
  await expect(page.locator(".dictation-mic")).toBeAttached();
}
/** Opens the app and turns dictation on. */
async function start(page: Page) {
  await open(page);
  await turnOn(page);
}
const hear = (page: Page, words: string) =>
  page.evaluate(
    (words) =>
      (window as unknown as { fadenVoice: TestVoice }).fadenVoice.hear.onFinal(
        words,
      ),
    words,
  );
const listening = (page: Page) =>
  page.evaluate(
    () =>
      !!(window as unknown as { fadenVoice?: TestVoice }).fadenVoice?.listening,
  );

const spoken = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { fadenVoice?: TestVoice }).fadenVoice?.language,
  );

/** What the page asks for of dictation: its code (the switch and the page in
 *  Settings apart) and its files, and the microphone. */
async function watch(page: Page) {
  const asked: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (/\/(ui\/dictation|platform\/speech\/|speech\/\d)/.test(pathname))
      asked.push(pathname);
  });
  await page.exposeFunction("askedForSound", () => asked.push("microphone"));
  await page.addInitScript(() => {
    if (!navigator.mediaDevices) return;
    navigator.mediaDevices.getUserMedia = () => {
      (window as unknown as { askedForSound(): void }).askedForSound();
      return Promise.reject(new Error("not in this test"));
    };
  });
  return asked;
}

test("by default dictation is offered in Settings, turned off, and nothing of it is loaded", async ({
  page,
}) => {
  const asked = await watch(page);
  await page.goto("/");
  await writing(page).click();
  await page.keyboard.press("ControlOrMeta+Shift+d");
  await openSettings(page);
  const turn = dialog(page).getByRole("switch", { name: "Use dictation" });
  await expect(turn).not.toBeChecked();
  await expect(dialog(page).getByRole("combobox")).toHaveCount(0);
  await expect(page.locator(".dictation-mic")).toHaveCount(0);
  expect(asked).toEqual([]);
  // The watch works: turned on, its code comes, and still no file of speech
  // and no microphone.
  await turn.click();
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  expect(asked.filter((one) => /^(\/speech|microphone)/.test(one))).toEqual([]);
});

test("turned off by its flag, dictation leaves no trace, also where it was on", async ({
  page,
}) => {
  const asked = await watch(page);
  await page.addInitScript(() =>
    localStorage.setItem("faden.dictation.on", "on"),
  );
  await page.goto("/?flags=-dictation");
  await writing(page).click();
  await page.keyboard.press("ControlOrMeta+Shift+d");
  await openSettings(page, "Keybindings");
  await expect(dialog(page).locator('[data-keybinding="link"]')).toBeVisible();
  await expect(dialog(page)).not.toContainText(/dictat/i);
  await expect(page.locator(".dictation-mic")).toHaveCount(0);
  expect(asked).toEqual([]);
});

test("a browser that can't listen says so once dictation is turned on", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "mediaDevices", { value: undefined }),
  );
  await page.goto("/");
  await openSettings(page);
  await dialog(page).getByRole("switch", { name: "Use dictation" }).click();
  await expect(dialog(page)).toContainText(
    "Dictation doesn’t work in this browser.",
  );
  await expect(page.locator(".dictation-mic")).toHaveCount(0);
});

test("dictation is there only while it is turned on, and turning it off keeps the words and the choices", async ({
  page,
}) => {
  await open(page);
  await expect(microphone(page)).toHaveCount(0);
  await writing(page).click();
  await page.keyboard.press("ControlOrMeta+Shift+d");
  expect(await listening(page)).toBe(false);
  await openSettings(page, "Keybindings");
  await expect(dialog(page).getByText("Start or stop dictation")).toHaveCount(
    0,
  );
  await openSettings(page);
  const turn = dialog(page).getByRole("switch", { name: "Use dictation" });
  await expect(turn).not.toBeChecked();
  await expect(dialog(page).getByRole("combobox")).toHaveCount(0);

  // On, in the page that is already open.
  await turn.click();
  await choose(page, "Start and stop", "Tap");
  await closeSettings(page);
  await writing(page).click();
  await page.keyboard.press("ControlOrMeta+Shift+d");
  await hear(page, "It was late.");
  await expect(page.locator(".dictation-open")).toHaveText("It was late.");

  await openSettings(page);
  await turn.click();
  await expect(page.locator(".dictation-mic")).toHaveCount(0);
  await expect(dialog(page).getByRole("combobox")).toHaveCount(0);
  await closeSettings(page);
  expect(await listening(page)).toBe(false);
  await expect(page.locator(".dictation-open, .dictation-panel")).toHaveCount(
    0,
  );
  await expect(writing(page)).toHaveText("It was late.");

  await openSettings(page);
  await turn.click();
  await expect(
    dialog(page).getByRole("combobox", { name: "Start and stop" }),
  ).toHaveText("Tap");
  await page.reload();
  await expect(microphone(page)).toBeVisible();
});

const PLACE = "Position of the button";
/** The one microphone there is stands here (dictation.css). */
const stands = async (page: Page, where: string) => {
  const all = page.locator(".dictation-mic");
  // A picture of the views card fades out as focus mode starts.
  await expect(all).toHaveCount(1);
  await expect(all).toHaveAttribute("data-at", where);
};

test("the microphone can be in the margin, level with the line", async ({
  page,
}) => {
  await start(page);
  await stands(page, "bar");
  await choose(page, PLACE, "In the margin, at your line");
  await closeSettings(page);
  await stands(page, "line");
  // Level with the line the caret is in, and it dictates there.
  await writing(page).click();
  await page.keyboard.type("One");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Two");
  const middle = async (what: ReturnType<Page["locator"]>) => {
    const box = (await what.boundingBox())!;
    return box.y + box.height / 2;
  };
  const level = () =>
    expect
      .poll(async () =>
        Math.abs(
          (await middle(microphone(page))) -
            (await middle(writing(page).getByText("Two"))),
        ),
      )
      .toBeLessThan(5);
  await level();
  // Focus mode moves the text.
  await enterFocusMode(page);
  await level();
  await page.keyboard.press("Escape");
  await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);
  await microphone(page).click();
  await hear(page, "Three.");
  await expect(writing(page)).toHaveText("OneTwo Three.");
});

test("the microphone can be on the right, also in focus mode and on a phone", async ({
  page,
}) => {
  await open(page);
  await focusWithoutFullScreen(page);
  await turnOn(page);
  await choose(page, PLACE, "On the right, under the icons");
  await closeSettings(page);
  await stands(page, "card");
  await expect(microphone(page)).toBeVisible();
  await enterFocusMode(page);
  await stands(page, "edge");
  await page.keyboard.press("Escape");
  // On a phone there is no margin, and no card.
  await page.setViewportSize({ width: 390, height: 760 });
  await stands(page, "edge");
  await expect(microphone(page)).toBeInViewport({ ratio: 1 });
  await openSettings(page);
  await choose(page, PLACE, "In the margin, at your line");
  await closeSettings(page);
  await stands(page, "bar");
});

test("the dictation key starts and stops, tapped or held, and its shortcuts leave no trace", async ({
  page,
}) => {
  await start(page);
  await choose(page, "Dictation key", "Right Shift");
  await closeSettings(page);
  await writing(page).click();
  await page.keyboard.type("Before");
  const on = () => expect.poll(() => listening(page)).toBe(true);
  const off = () => expect.poll(() => listening(page)).toBe(false);
  // Tapped.
  await page.keyboard.press("ShiftRight");
  await on();
  await hear(page, "one");
  // The press that stops it is let go of in another window.
  await page.keyboard.down("ShiftRight");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await off();
  await page.keyboard.up("ShiftRight");
  await expect(page.locator(".dictation-open")).toHaveText("one");
  // Held: a selection made by then is still there for the other key.
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.down("ShiftRight");
  await on();
  await page.keyboard.press("X");
  await page.keyboard.up("ShiftRight");
  await off();
  await expect(writing(page)).toHaveText("X");
  await expect(page.locator(".dictation-panel")).toHaveCount(0);
  // Held while speaking: let go, it stops.
  await openSettings(page);
  await choose(page, "Start and stop", "Hold");
  await closeSettings(page);
  await writing(page).click();
  await page.keyboard.press("ShiftRight");
  expect(await listening(page)).toBe(false);
  await page.keyboard.down("ShiftRight");
  await on();
  await hear(page, "marks it");
  await page.keyboard.up("ShiftRight");
  await off();
  await expect(writing(page)).toHaveText("X marks it");
});

test("a quick press that a busy page handles late is still a tap, and a long one is held", async ({
  page,
}) => {
  await start(page);
  await choose(page, "Dictation key", "Right Shift");
  await closeSettings(page);
  const on = () => expect.poll(() => listening(page)).toBe(true);
  const off = () => expect.poll(() => listening(page)).toBe(false);
  const microphone = page.locator(".dictation-mic button");
  // The microphone: let go of at once, but the page is busy just then.
  await page.evaluate(() =>
    window.addEventListener(
      "pointerup",
      () => {
        const from = performance.now();
        while (performance.now() - from < 500);
      },
      { capture: true, once: true },
    ),
  );
  await microphone.click();
  expect(await listening(page)).toBe(true);
  await microphone.click();
  await off();
  // Held for long, it stops as it is let go of.
  await microphone.hover();
  await page.mouse.down();
  await on();
  const from = await page.evaluate(() => performance.now());
  await expect
    .poll(() => page.evaluate(() => performance.now()))
    .toBeGreaterThan(from + 400);
  expect(await listening(page)).toBe(true);
  await page.mouse.up();
  await off();
  // The key: its way up is told only once dictation has begun and more than
  // a tap's time is over.
  await writing(page).click();
  await writing(page).evaluate(async (target) => {
    const key = { code: "ShiftRight", key: "Shift", bubbles: true };
    const down = new KeyboardEvent("keydown", { ...key, shiftKey: true });
    const up = new KeyboardEvent("keyup", key);
    const page = window as unknown as { fadenVoice: TestVoice };
    target.dispatchEvent(down);
    while (!page.fadenVoice.listening || performance.now() - up.timeStamp < 500)
      await new Promise(requestAnimationFrame);
    target.dispatchEvent(up);
  });
  expect(await listening(page)).toBe(true);
  await page.keyboard.press("ShiftRight");
  await off();
});

test("languages are added, moved and removed", async ({ page }) => {
  await start(page);
  await expect(languages(page)).toHaveText([
    "1English33 MB",
    "2Українська33 MB",
  ]);
  // One that isn't on this device yet says how far it is.
  await expect
    .poll(() => page.evaluate(() => "fadenLanguages" in window))
    .toBe(true);
  const tell = (state: Parameters<TestLanguages["set"]>[1]) =>
    page.evaluate((state) => {
      const { fadenLanguages } = window as unknown as {
        fadenLanguages: TestLanguages;
      };
      fadenLanguages.set("fr", state);
      return fadenLanguages.asked;
    }, state);
  await page.evaluate(() =>
    (
      window as unknown as { fadenLanguages: TestLanguages }
    ).fadenLanguages.share(["fr", "it"]),
  );
  await tell({ state: "available", size: 33e6 });
  // Those in one file stand together, under what that costs, behind the ones
  // that are here already.
  const add = dialog(page).getByRole("button", { name: "Add language" });
  const groups = page.getByRole("menu").getByRole("group");
  const item = (name: string) =>
    page.getByRole("menuitem", { name, exact: true });
  await add.click();
  await expect(item("English")).toHaveCount(0);
  await expect(groups.first()).toHaveAccessibleName("Already on this device");
  await expect(groups.last()).toHaveAccessibleName("33 MB, one download");
  await expect(groups.last().getByRole("menuitem")).toHaveText([
    "Français",
    "Italiano",
  ]);
  // By its letters, and on with the arrows.
  await page.keyboard.type("fr");
  await expect(item("Français")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(item("Italiano")).toBeFocused();
  await item("Français").click();
  const french = languages(page).filter({ hasText: "Français" });
  expect(
    await tell({ state: "downloading", progress: 0.4, size: 33e6 }),
  ).toEqual(["fr"]);
  await expect(french).toContainText("Downloading 40% of 33 MB");
  // The other one is still added by itself.
  await add.click();
  await expect(groups.last()).toHaveAccessibleName("Downloading 40% of 33 MB");
  await expect(groups.last().getByRole("menuitem")).toHaveText(["Italiano"]);
  await page.keyboard.press("Escape");
  await expect(groups).toHaveCount(0);
  await tell({ state: "failed", why: "network", size: 33e6 });
  await french.getByRole("button", { name: /again/ }).click();
  expect(await tell({ state: "ready", size: 33e6 })).toEqual(["fr", "fr"]);
  await expect(french).toHaveText("3Français33 MB together with Italiano");

  // To the top with the arrow keys, one place each: it says so, and keeps
  // the focus.
  const handle = dialog(page).getByRole("button", { name: /^Move Français/ });
  await handle.focus();
  await page.keyboard.press("ArrowUp");
  await expect(handle).toHaveAccessibleName("Move Français, number 2 of 3");
  await expect(handle).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(
    dialog(page).getByText("Français moved to position 1 of 3."),
  ).toBeAttached();
  await expect(handle).toBeFocused();
  await dialog(page).getByRole("button", { name: "Remove English" }).click();
  await closeSettings(page);
  await writing(page).click();
  await microphone(page).click();
  const offered = page
    .getByRole("group", { name: "Dictation" })
    .getByRole("group", { name: "Language" })
    .getByRole("button");
  await expect(offered).toHaveText(["FR", "UA"]);
  await expect(offered.first()).toHaveAttribute("aria-pressed", "true");

  // Without the first, the next one is.
  await openSettings(page);
  await dialog(page).getByRole("button", { name: "Remove Français" }).click();
  await expect(languages(page)).toHaveText(["1Українська33 MB"]);
  await closeSettings(page);
  await microphone(page).click();
  await expect(offered).toHaveText(["UA"]);
  await expect(offered).toHaveAttribute("aria-pressed", "true");
});

const names = (page: Page) => languages(page).locator("[lang]");

test("a language is dragged to the top, and dictation starts in it, also after a reload", async ({
  page,
}) => {
  await start(page);
  const middle = async (name: string) => {
    const box = (await dialog(page)
      .getByRole("button", { name: new RegExp(`^Move ${name}`) })
      .boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  await dialog(page)
    .getByRole("button", { name: /^Move Українська/ })
    .scrollIntoViewIfNeeded();
  const from = await middle("Українська");
  const to = await middle("English");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, to.y - 12, { steps: 6 });
  await page.mouse.up();
  await expect(names(page)).toHaveText(["Українська", "English"]);
  await page.reload();
  await expect(writing(page)).toBeVisible();
  await followDialogs(page);
  await openSettings(page);
  await expect(names(page)).toHaveText(["Українська", "English"]);
  await closeSettings(page);
  await writing(page).click();
  await microphone(page).click();
  await expect.poll(() => spoken(page)).toBe("uk");
});

test("moved or removed in another tab in mid-speech, no word is lost", async ({
  page,
  context,
}) => {
  await start(page);
  await closeSettings(page);
  await writing(page).click();
  await microphone(page).click();
  await hear(page, "One.");
  const tab = await context.newPage();
  await tab.goto("/?voice=test");
  const list = (...languages: string[]) =>
    tab.evaluate(
      (languages) =>
        localStorage.setItem(
          "faden.dictation",
          JSON.stringify({ language: languages[0], languages }),
        ),
      languages,
    );
  const offered = page
    .getByRole("group", { name: "Language" })
    .getByRole("button");
  // Moved: what is being spoken goes on.
  await list("uk", "en");
  await expect(offered).toHaveText(["UA", "EN"]);
  await hear(page, "Two.");
  expect(await spoken(page)).toBe("en");
  expect(await listening(page)).toBe(true);
  // Taken off: on in the first one.
  await list("uk", "de");
  await expect.poll(() => spoken(page)).toBe("uk");
  await hear(page, "Три.");
  // The last one too: it stops, and the words wait.
  await list();
  await expect.poll(() => listening(page)).toBe(false);
  await expect.poll(() => openText(page)).toBe("One. Two. Три.");
  // Going on offers to add one, and does once it is there.
  const panel = page.getByRole("group", { name: "Dictation" });
  await panel.getByRole("button", { name: "Go on dictating" }).click();
  await panel.getByRole("button", { name: "Add language" }).click();
  await page.getByRole("menuitem", { name: "Deutsch" }).click();
  await panel.getByRole("button", { name: "Go on in Deutsch" }).click();
  await panel.getByRole("button", { name: "Go on dictating" }).click();
  await expect.poll(() => spoken(page)).toBe("de");
  await hear(page, "Vier.");
  await panel.getByRole("button", { name: "Accept" }).click();
  await expect(panel).toHaveCount(0);
  await expect(writing(page)).toHaveText("One. Two. Три. Vier.");
});

test.describe("by touch", () => {
  test.use({ viewport: { width: 390, height: 760 }, hasTouch: true });
  test("a language is moved without scrolling the page", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "only Chromium can drag a finger");
    await start(page);
    const handle = (name: string) =>
      dialog(page).getByRole("button", { name: new RegExp(`^Move ${name}`) });
    await handle("Українська").scrollIntoViewIfNeeded();
    const from = (await handle("Українська").boundingBox())!;
    const to = (await handle("English").boundingBox())!;
    const x = from.x + from.width / 2;
    const finger = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", y?: number) =>
      finger.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: y === undefined ? [] : [{ x, y }],
      });
    const began = from.y + from.height / 2;
    await touch("touchStart", began);
    for (let i = 1; i <= 6; i++)
      await touch("touchMove", began + ((to.y - 8 - began) * i) / 6);
    await touch("touchEnd");
    await expect(names(page)).toHaveText(["Українська", "English"]);
    expect((await handle("Українська").boundingBox())!.y).toBeCloseTo(to.y, 0);
  });
});

test("the shortcuts and the key are the same in Dictation and in Keybindings", async ({
  page,
}) => {
  await start(page);
  const row = page.locator('[data-keybinding="dictation"]');
  const pill = row.getByRole("button", { name: /^Change shortcut for/ });
  const usual = await pill.textContent();
  await pill.click();
  // Taken: it says by what, here as there.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(row).toContainText("Insert link");
  await page.keyboard.press("ControlOrMeta+Shift+y");
  await row.getByRole("button", { name: "Save" }).click();
  await expect(pill).toContainText("Y");
  await choose(page, "Dictation key", "None");

  await openSettings(page, "Keybindings");
  await expect(pill).toContainText("Y");
  await expect(
    dialog(page).getByRole("combobox", { name: "Dictation key" }),
  ).toHaveText("None");
  await dialog(page).getByRole("button", { name: "Reset all" }).click();
  await expect(pill).toHaveText(usual!);
  await openSettings(page);
  await expect(pill).toHaveText(usual!);
  await expect(
    dialog(page).getByRole("combobox", { name: "Dictation key" }),
  ).not.toHaveText("None");
});
