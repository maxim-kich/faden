import { test, expect, type Page } from "./test";
import { viewsCard, waitForSave } from "./helpers";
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
