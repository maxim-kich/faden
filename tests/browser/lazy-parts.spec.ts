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
      page.getByRole("button", { name: "Join waitlist" }).click(),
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
  await page.getByRole("button", { name: "Join waitlist" }).click();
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
      await page.getByRole("button", { name: "Join waitlist" }).click();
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
