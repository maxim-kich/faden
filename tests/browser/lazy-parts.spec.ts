import { test, expect, type Page } from "./test";
import { savedWorkspace, viewsCard, waitForSave } from "./helpers";
import type { AddressInfo } from "node:net";
import { startServer } from "../../server/index.js";
import { built, ensureBuilt } from "./built";
import { button, folderName, importScroll, stored } from "./novel";

const markdownButton = (page: Page) =>
  viewsCard(page).getByRole("button", { name: "Markdown", exact: true });

// The Markdown source view is loaded on demand. What leads to its switch
// starts loading it, so switching shows the source at once, never a loading
// notice: on a phone, opening the File menu; on a desktop, the pointer or the
// keyboard's focus reaching the views card's button.
for (const { by, phone, reach, press } of [
  {
    by: "the File menu on a phone",
    phone: true,
    reach: (page: Page) =>
      page.getByRole("button", { name: "File menu", exact: true }).click(),
    press: async (page: Page) => {
      await page
        .getByRole("menuitemcheckbox", { name: "Markdown", exact: true })
        .click();
      await page.keyboard.press("Escape");
    },
  },
  {
    by: "the pointer on the views card",
    phone: false,
    reach: (page: Page) => markdownButton(page).hover(),
    press: (page: Page) => markdownButton(page).click(),
  },
  {
    by: "keyboard focus on the views card",
    phone: false,
    reach: (page: Page) => markdownButton(page).focus(),
    press: (page: Page) => page.keyboard.press("Enter"),
  },
])
  test(`the source view loads on demand and opens without a loading flash, by ${by}`, async ({
    page,
  }) => {
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const writing = page.getByRole("textbox", { name: "Document text" });
    await expect(writing).toBeVisible();
    await writing.fill("A first line.");
    const loaded = () =>
      page.evaluate(
        () =>
          performance
            .getEntriesByType("resource")
            .find((e) => /SourceEditor/.test(e.name))?.name,
      );
    expect(await loaded()).toBeUndefined();
    // Note any moment the loading notice is on screen.
    await page.evaluate(() => {
      const w = window as unknown as { flashed: boolean };
      w.flashed = false;
      new MutationObserver(() => {
        if (document.body.textContent?.includes("Opening source…"))
          w.flashed = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await reach(page);
    await expect.poll(loaded).toBeTruthy();
    // Its file has arrived, but not yet everything it imports. Importing the
    // same module waits until it has run, as the app does.
    await page.evaluate(
      async (url) => void (await import(url)),
      (await loaded())!,
    );
    await press(page);
    await expect(
      page.getByRole("textbox", { name: "Markdown source editor" }),
    ).toContainText("A first line.");
    expect(
      await page.evaluate(
        () => (window as unknown as { flashed: boolean }).flashed,
      ),
    ).toBe(false);
  });

// Quick open loads on demand too. Opened the moment the app starts, before
// it has loaded, it still takes focus and finds files.
test("quick open works straight after starting, before it has loaded", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("textbox", { name: "Document text" }),
  ).toBeVisible();
  await page.keyboard.press("ControlOrMeta+o");
  const find = page.getByRole("combobox", { name: "Find file", exact: true });
  await expect(find).toBeFocused();
  await page.keyboard.type("Untitled");
  await expect(
    page.getByRole("option").filter({ hasText: "Untitled" }),
  ).toBeVisible();
});

// Find too: while it loads, a field of its own takes the letters, so none goes
// into the writing.
for (const { keys, selected, find, replacement } of [
  {
    keys: "ControlOrMeta+f",
    selected: false,
    find: "harbour",
    replacement: "",
  },
  { keys: "ControlOrMeta+f", selected: true, find: "harbour", replacement: "" },
  {
    keys: "ControlOrMeta+h",
    selected: true,
    find: "boats",
    replacement: "harbour",
  },
])
  test(`${keys} before Find has loaded keeps the first letters typed${selected ? ", with a word selected" : ""}`, async ({
    page,
  }) => {
    let load = () => {};
    const held = new Promise<void>((done) => (load = done));
    let asked = 0;
    await page.route(/\/FindBar\b/, async (route) => {
      asked++;
      await held;
      await route.continue();
    });
    await page.goto("/");
    await text(page).click();
    await page.keyboard.insertText("The harbour and its harbour boats");
    if (selected) {
      for (let i = 0; i < "boats".length; i++)
        await page.keyboard.press("Shift+ArrowLeft");
      // The editor hears of a selection a moment after the page has it.
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
      );
    }
    await page.keyboard.press(keys);
    const field = page.getByRole("textbox", { name: "Find in document" });
    await expect(field).toBeFocused();
    await expect.poll(() => asked).toBe(1);
    await page.keyboard.type("harb");
    load();
    const status = page.locator(".find-status");
    await expect(status).toBeAttached();
    await page.keyboard.type("our");
    await expect(field).toHaveValue(find);
    if (replacement)
      await expect(
        page.getByRole("textbox", { name: "Replace with" }),
      ).toHaveValue(replacement);
    else await expect(status).toHaveText(/ of 2$/);
    await expect(text(page)).toHaveText("The harbour and its harbour boats");
  });

for (const phone of [false, true])
  for (const keys of ["ControlOrMeta+f", "ControlOrMeta+h"])
    test(`${keys} before Find has loaded: nothing moves once it is there${phone ? ", on a phone" : ""}`, async ({
      page,
    }) => {
      if (phone) await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      let load = () => {};
      const held = new Promise<void>((done) => (load = done));
      await page.route(/\/FindBar\b/, async (route) => {
        await held;
        await route.continue();
      });
      await page.goto("/");
      await text(page).click();
      await page.keyboard.press(keys);
      const field = page.getByRole("textbox", { name: "Find in document" });
      await expect(field).toBeFocused();
      const boxes = async () => [
        await page.locator(".document-find").boundingBox(),
        (await field.boundingBox())!.y,
        await text(page).boundingBox(),
      ];
      await expect.poll(boxes).toEqual(await boxes());
      const before = await boxes();
      load();
      await expect(page.locator(".find-status")).toBeAttached();
      await expect.poll(boxes).toEqual(before);
    });

/** Holds Find back until `load`. */
async function holdFind(page: Page) {
  let load = () => {};
  const held = new Promise<void>((done) => (load = done));
  await page.route(/\/FindBar\b/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/");
  await text(page).click();
  return load;
}
const findIn = (page: Page) =>
  page.getByRole("textbox", { name: "Find in document" });
const selectWord = async (page: Page, letters: number) => {
  for (let i = 0; i < letters; i++)
    await page.keyboard.press("Shift+ArrowLeft");
  // The editor hears of a selection a moment after the page has it.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
};

test("find takes over the caret and the selection as they are", async ({
  page,
}) => {
  const load = await holdFind(page);
  await page.keyboard.press("ControlOrMeta+f");
  await page.keyboard.type("harXXbour");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  load();
  await expect(page.locator(".find-status")).toHaveText("0 of 0");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("-");
  await expect(findIn(page)).toHaveValue("har-bour");
});

test("Find keeps the focus while it loads, also from a panel that comes back with it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const load = await holdFind(page);
  await page.keyboard.press("ControlOrMeta+Alt+Shift+h");
  const history = page.locator(".history-panel");
  await expect(history).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(history).toHaveCount(0);
  // This ends focus mode, and version history is shown again.
  await page.keyboard.press("ControlOrMeta+f");
  await expect(history).toBeVisible();
  await expect(findIn(page)).toBeFocused();
  await page.keyboard.type("harb");
  load();
  await expect(page.locator(".find-status")).toBeAttached();
  await page.keyboard.type("our");
  await expect(findIn(page)).toHaveValue("harbour");
  await expect(findIn(page)).toBeFocused();
});

// In the same moment as it opens, before Find takes the focus once more.
for (const what of ["presses in the text", "closes Find"])
  test(`Find leaves the focus alone if the writer ${what} at once`, async ({
    page,
  }) => {
    const load = await holdFind(page);
    await page.evaluate((presses) => {
      const text = document.querySelector<HTMLElement>(".tiptap")!;
      document.addEventListener("focusin", function at({ target }) {
        const field = target as HTMLElement;
        if (!field.closest(".document-find")) return;
        document.removeEventListener("focusin", at);
        queueMicrotask(() => {
          const init = { bubbles: true, cancelable: true };
          if (presses) {
            text.dispatchEvent(new PointerEvent("pointerdown", init));
            text.focus();
          } else
            field.dispatchEvent(
              new KeyboardEvent("keydown", { ...init, key: "Escape" }),
            );
          setTimeout(() => (document.body.dataset.done = "yes"), 50);
        });
      });
    }, what === "presses in the text");
    await page.keyboard.press("ControlOrMeta+f");
    await expect(page.locator("body")).toHaveAttribute("data-done", "yes");
    await expect(text(page)).toBeFocused();
    load();
    if (what === "closes Find") await expect(findIn(page)).toHaveCount(0);
    else await expect(page.locator(".find-status")).toBeAttached();
    await expect(text(page)).toBeFocused();
  });

test("what was typed for Find and taken away again stays away", async ({
  page,
}) => {
  const load = await holdFind(page);
  await page.keyboard.insertText("The harbour");
  await selectWord(page, "harbour".length);
  await page.keyboard.press("ControlOrMeta+f");
  await page.keyboard.type("a");
  await page.keyboard.press("Backspace");
  load();
  await expect(page.locator(".find-status")).toBeAttached();
  await expect(findIn(page)).toHaveValue("");
  await expect(findIn(page)).toBeFocused();
});

test("while Find loads no key changes the writing, and neither does another view or file", async ({
  page,
}) => {
  const load = await holdFind(page);
  await page.keyboard.insertText("The harbour");
  await waitForSave(page);
  const same = () => expect(text(page)).toHaveText("The harbour");
  await page.keyboard.press("ControlOrMeta+f");
  await page.keyboard.type("harb");
  for (const keys of ["Enter", "ControlOrMeta+g", "ControlOrMeta+z"]) {
    await page.keyboard.press(keys);
    await expect(findIn(page)).toBeFocused();
    await same();
  }
  await findIn(page).evaluate((field: HTMLInputElement) => {
    field.focus();
    document.execCommand("insertText", false, "pasted");
  });
  await expect(findIn(page)).toHaveValue(/pasted/);
  await page.keyboard.press("Tab");
  await same();

  await page.keyboard.press("ControlOrMeta+f");
  await expect(findIn(page)).toBeFocused();
  await markdownButton(page).click();
  await expect(
    page.getByRole("textbox", { name: "Markdown source editor" }),
  ).toHaveText("The harbour");
  await markdownButton(page).click();
  await expect(text(page)).toBeVisible();
  await same();
  await page.keyboard.press("ControlOrMeta+f");
  await page.keyboard.type("harb");
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.getByRole("textbox", { name: "File name" }).fill("Second");
  await page.keyboard.press("Enter");
  await expect(text(page)).toHaveText("");
  load();
  await expect(page.locator(".find-status")).toBeAttached();
  await expect(text(page)).toHaveText("");
  await waitForSave(page);
  const { docs } = await savedWorkspace(page);
  expect(docs.map(({ markdown }) => markdown).sort()).toEqual([
    "",
    "The harbour",
  ]);
});

test("Find can't be loaded: that is said, and what is typed for it stays out of the writing", async ({
  page,
}) => {
  await page.route(/\/FindBar\b/, (route) => route.abort());
  await page.goto("/");
  await text(page).click();
  await page.keyboard.insertText("The harbour");
  await page.keyboard.press("ControlOrMeta+f");
  await page.keyboard.type("harb");
  await expect(
    page.getByText(
      "Find couldn’t be opened. Check your connection and try again.",
    ),
  ).toBeVisible();
  await page.keyboard.type("our");
  await expect(findIn(page)).toBeFocused();
  await expect(findIn(page)).toHaveValue("harbour");
  await expect(text(page)).toHaveText("The harbour");
  // It comes with the connection, and goes on where the writer is.
  await page.unroute(/\/FindBar\b/);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".find-status")).toHaveText(/ of 1$/);
  await page.keyboard.type("s");
  await expect(findIn(page)).toHaveValue("harbours");
  await page.keyboard.press("Escape");
  await expect(findIn(page)).toHaveCount(0);
  await expect(text(page)).toBeFocused();
  await expect(text(page)).toHaveText("The harbour");
});

test("find loads by itself once the page is idle, and Escape closes it before that", async ({
  page,
}) => {
  let load = () => {};
  const held = new Promise<void>((done) => (load = done));
  let done = 0;
  await page.route(/\/FindBar\b/, async (route) => {
    await held;
    await route.continue();
    done++;
  });
  await page.goto("/");
  await text(page).click();
  await page.keyboard.press("ControlOrMeta+f");
  await page.keyboard.type("lost");
  await page.keyboard.press("Escape");
  const field = page.getByRole("textbox", { name: "Find in document" });
  await expect(field).toHaveCount(0);
  await expect(text(page)).toBeFocused();
  load();
  await expect.poll(() => done).toBe(1);
  await expect(field).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+f");
  await expect(page.locator(".find-status")).toBeAttached();
  await expect(field).toHaveValue("");
});

// Offline before it was fetched, or gone with a newer release.
for (const again of ["the device comes online", "a Scroll opens again"])
  test(`a part that can't be loaded leaves the page as it is, and comes when ${again}`, async ({
    page,
  }) => {
    let blocked = 0;
    await page.route(/\/ScrollRail\b/, (route) => {
      blocked++;
      return route.abort();
    });
    await page.goto("/");
    await importScroll(page);
    await folderName(page, "Novel").click();
    const scroll = page.locator(".scroll-editor .tiptap");
    await scroll.getByText("Rain fell.").click();
    await expect.poll(() => blocked).toBeGreaterThan(0);
    await page.keyboard.press("ControlOrMeta+Alt+ArrowDown");
    await page.keyboard.insertText("Still here. ");
    await expect(scroll).toContainText("Still here. ");
    await waitForSave(page);
    expect(JSON.stringify(await stored(page))).toContain("Still here. ");
    const rail = page.getByRole("navigation", { name: "Files" });
    await expect(rail).toHaveCount(0);

    await page.unroute(/\/ScrollRail\b/);
    if (again === "the device comes online")
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
    else {
      await button(page, "Middle").click();
      await expect(scroll).toHaveCount(0);
      await folderName(page, "Novel").click();
    }
    await expect(rail).toBeVisible();
    await expect(scroll).toContainText("Still here. ");
  });

const text = (page: Page) =>
  page.getByRole("textbox", { name: "Document text" });
const command = (keys: string) => (page: Page) => page.keyboard.press(keys);
const fromFileMenu = (name: string | RegExp) => async (page: Page) => {
  await page.getByRole("button", { name: "File menu", exact: true }).click();
  await page.getByRole("menuitem", { name }).click();
};

for (const { what, name, file, open, shown } of [
  {
    what: "Settings",
    name: "Settings",
    file: /\/SettingsDialog\b/,
    open: command("ControlOrMeta+,"),
    shown: (page: Page) => page.getByRole("dialog", { name: "Settings" }),
  },
  {
    what: "the Trash window",
    name: "Trash",
    file: /\/TrashWindow\b/,
    open: (page: Page) => page.getByRole("button", { name: /^Trash/ }).click(),
    shown: (page: Page) => page.getByRole("dialog", { name: "Trash" }),
  },
  {
    what: "Export",
    name: "Export",
    file: /\/ExportDialog\b/,
    open: fromFileMenu(/^Export/),
    shown: (page: Page) => page.getByRole("dialog", { name: /Export/ }),
  },
  {
    what: "the waitlist window",
    name: "The waitlist",
    file: /\/WaitlistDialog\b/,
    open: (page: Page) =>
      page.getByRole("button", { name: "Join", exact: true }).click(),
    shown: (page: Page) => page.getByRole("dialog"),
  },
  {
    what: "version history",
    name: "Version history",
    file: /\/HistoryPanel\b/,
    open: (page: Page) =>
      viewsCard(page).getByRole("button", { name: "Version history" }).click(),
    shown: (page: Page) =>
      page.getByRole("dialog", { name: "Version history" }),
  },
  {
    what: "the Markdown view",
    name: "The Markdown view",
    file: /\/SourceEditor\b/,
    open: (page: Page) => markdownButton(page).click(),
    shown: (page: Page) =>
      page.getByRole("textbox", { name: "Markdown source editor" }),
  },
])
  test(`${what} that can't be loaded leaves the page and the typing as they are, and opens at the next try`, async ({
    page,
  }) => {
    let blocked = 0;
    await page.route(file, (route) => {
      blocked++;
      return route.abort();
    });
    await page.goto("/");
    if (what === "the Trash window") {
      await fromFileMenu("Delete file")(page);
      await page.getByRole("button", { name: "Move to Trash" }).click();
    }
    await text(page).click();
    await page.keyboard.insertText("Before. ");
    const failed = page.waitForEvent("requestfailed", (r) =>
      file.test(r.url()),
    );
    await open(page);
    if (what !== "version history") await failed;
    await expect.poll(() => blocked).toBeGreaterThan(0);
    const message = page.getByText(
      `${name} couldn’t be opened. Check your connection and try again.`,
    );
    await expect(message).toBeVisible();
    await page.getByRole("button", { name: "Dismiss message" }).click();
    await expect(message).toHaveCount(0);
    await text(page).click();
    await page.keyboard.insertText("After. ");
    await expect(text(page)).toContainText("Before.");
    await expect(text(page)).toContainText("After.");
    await expect(shown(page)).toHaveCount(0);
    await waitForSave(page);
    expect(JSON.stringify(await savedWorkspace(page))).toContain("After.");

    await page.unroute(file);
    // It doesn't open by itself, over the writing, once it could.
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(shown(page)).toHaveCount(0);
    await open(page);
    await expect(shown(page)).toBeVisible();
  });

test("on a phone, the file list makes way for the message", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(/\/WaitlistDialog\b/, (route) => route.abort());
  await page.goto("/");
  await expect(text(page)).toBeVisible();
  await page.getByRole("button", { name: "Show files", exact: true }).click();
  await page.getByRole("button", { name: "Join", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText(/^The waitlist couldn’t be opened/),
  ).toBeVisible();
});

test.describe("comments", () => {
  test.use({ flags: "comments" });
  // On a phone the open thread keeps the rest of the app out of reach.
  for (const phone of [false, true])
    test(`a comment whose card can't be loaded leaves the page in reach${phone ? ", on a phone" : ""}`, async ({
      page,
    }) => {
      if (phone) await page.setViewportSize({ width: 390, height: 844 });
      const file = /\/CommentsUI\b/;
      let blocked = 0;
      await page.route(file, (route) => {
        blocked++;
        return route.abort();
      });
      await page.goto("/");
      await text(page).fill("A line to talk about.");
      await text(page).press("ControlOrMeta+a");
      const add = "ControlOrMeta+Alt+KeyM";
      await page.keyboard.press(add);
      await expect.poll(() => blocked).toBeGreaterThan(0);
      await expect(page.locator("#root")).not.toHaveAttribute("inert");
      // Nor does an empty comment stay in the text.
      await expect(page.locator(".tiptap .comment-anchor")).toHaveCount(0);
      await text(page).click();
      await page.keyboard.press("End");
      await page.keyboard.insertText(" After.");
      await expect(text(page)).toContainText("After.");

      await page.unroute(file);
      await text(page).press("ControlOrMeta+a");
      await page.keyboard.press(add);
      await expect(
        page.getByRole("textbox", { name: "Comment", exact: true }),
      ).toBeVisible();
    });
});

// Only the build loads styles beside a part, and asks for them just once.
test.describe("the built app", () => {
  test.use({ serviceWorkers: "block" });
  test("a window that opens at the second try has its styles", async ({
    page,
  }) => {
    test.setTimeout(180000);
    await ensureBuilt();
    const server = await startServer({ port: 0, dist: built });
    try {
      const styles = /assets\/SettingsDialog[^/]*\.css/;
      await page.route(styles, (route) => route.abort());
      await page.goto(
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      );
      await text(page).click();
      const failed = page.waitForEvent("requestfailed", (r) =>
        styles.test(r.url()),
      );
      await page.keyboard.press("ControlOrMeta+,");
      await failed;
      await expect(text(page)).toBeVisible();
      await page.unroute(styles);
      // Another window starts the next try, and it is still under way.
      let answer = () => {};
      const slow = new Promise<void>((done) => (answer = done));
      let asked = 0;
      await page.route(styles, async (route) => {
        asked++;
        await slow;
        await route.continue();
      });
      await page.getByRole("button", { name: "Join", exact: true }).click();
      await expect.poll(() => asked).toBe(1);
      // By its class: the other window may open over it.
      const settings = page.locator(".settings-dialog");
      await page.keyboard.press("ControlOrMeta+,");
      // Its script is there: only the styles are still on their way.
      const script = await page.waitForFunction(
        () =>
          performance
            .getEntriesByType("resource")
            .find((e) => /SettingsDialog[^/]*\.js/.test(e.name))?.name,
      );
      await page.evaluate(
        async (url) => {
          await import(url!);
          for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        },
        await script.jsonValue(),
      );
      await expect(settings).toHaveCount(0);
      answer();
      await expect(settings).toBeVisible();
      await expect(settings.locator(".settings-nav")).toHaveCSS(
        "border-right-width",
        "0px",
      );
    } finally {
      server.close();
    }
  });
});
