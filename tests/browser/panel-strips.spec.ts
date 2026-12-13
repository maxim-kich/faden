import { test, expect, type Page } from "./test";
import { followDialogs } from "./helpers";

const filesStrip = (page: Page) =>
  page.getByRole("navigation", { name: "Files" });
const historyStrip = (page: Page) =>
  page.getByRole("complementary", { name: "Version history" });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

async function closeFiles(page: Page) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?flags=stone");
  await expect(page.locator(".tiptap")).toBeVisible();
  await followDialogs(page);
  await button(page, "Hide files").click();
  await expect(filesStrip(page)).toBeVisible();
}

test("in the new look, closed panels leave strips of buttons that open them", async ({
  page,
}) => {
  await closeFiles(page);
  const left = filesStrip(page);
  const right = historyStrip(page);
  // Top to bottom, then Settings at the strip's foot; the header's own
  // "Show files" button gives way to the strip's.
  const names = (strip: typeof left) =>
    strip
      .getByRole("button")
      .evaluateAll((all) => all.map((b) => b.getAttribute("aria-label")));
  expect(await names(left)).toEqual([
    "Show files",
    "Search files",
    "New file",
    "Show Untitled in the file list",
    "Settings",
  ]);
  expect(await names(right)).toEqual([
    "Version history",
    "Save version",
    "Restore a version",
  ]);
  await expect(button(page, "Show files")).toHaveCount(1);
  // Square corners.
  for (const strip of [left, right])
    for (const radius of await strip
      .getByRole("button")
      .evaluateAll((all) => all.map((b) => getComputedStyle(b).borderRadius)))
      expect(parseFloat(radius)).toBeLessThanOrEqual(3);
  const settings = left.getByRole("button", { name: "Settings" });
  const search = left.getByRole("button", { name: "Search files" });
  expect((await settings.boundingBox())!.y).toBeGreaterThan(
    (await search.boundingBox())!.y + 400,
  );
  // Each says what it does on hover, and takes the file rows' hover.
  await search.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Search files");
  await expect
    .poll(() =>
      search.evaluate((el) => {
        const probe = document.createElement("i");
        probe.style.color = "var(--sidebar-row-hover)";
        document.body.append(probe);
        const hover = getComputedStyle(probe).color;
        probe.remove();
        return getComputedStyle(el).backgroundColor === hover;
      }),
    )
    .toBe(true);
  // The open file and the history card's clock are on, like the open
  // file's row, even under the pointer.
  for (const on of [
    left.getByRole("button", { name: "Show Untitled in the file list" }),
    right.getByRole("button", { name: "Version history" }),
  ]) {
    await on.hover();
    await expect
      .poll(() =>
        on.evaluate((el) => {
          const probe = document.createElement("i");
          probe.style.color = "var(--sidebar-row-selected)";
          document.body.append(probe);
          const fill = getComputedStyle(probe).color;
          probe.remove();
          const style = getComputedStyle(el);
          return style.backgroundColor === fill && style.boxShadow !== "none";
        }),
      )
      .toBe(true);
  }
  // The history card sits 10px from the window's top and right edges.
  const card = (await right.locator(".panel-strip-group").boundingBox())!;
  expect(Math.round(card.y)).toBe(10);
  expect(Math.round(1280 - card.x - card.width)).toBe(10);

  // The keyboard reaches them: search opens the file list, focused on it.
  await search.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("textbox", { name: "Search files", exact: true }),
  ).toBeFocused();
  await expect(left).toHaveCount(0);

  // The open file: the file list opens on its row.
  await button(page, "Hide files").click();
  await left
    .getByRole("button", { name: "Show Untitled in the file list" })
    .click();
  await expect(page.locator(".file-tree [aria-current=page]")).toBeFocused();

  // Show files opens it on its own hide button.
  await button(page, "Hide files").click();
  await left.getByRole("button", { name: "Show files" }).click();
  await expect(button(page, "Hide files")).toBeFocused();

  // New file asks for its name.
  await button(page, "Hide files").click();
  await left.getByRole("button", { name: "New file" }).click();
  await expect(
    page.getByRole("textbox", { name: "File name", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");

  await left.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
});

test("in the new look, the right strip opens version history, ready to save a version", async ({
  page,
}) => {
  await closeFiles(page);
  const right = historyStrip(page);
  const panel = page.getByRole("dialog", { name: /Version history/ });
  await right.getByRole("button", { name: "Save version" }).click();
  await expect(
    panel.getByRole("textbox", { name: "Version title" }),
  ).toBeFocused();
  // The open panel takes the strip's place.
  await expect(right).toHaveCount(0);
  await page.keyboard.press("Escape");
  await panel.getByRole("button", { name: "Close version history" }).click();
  await expect(right).toBeVisible();

  // Find takes the card's column too.
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(
    page.getByRole("textbox", { name: "Find in document", exact: true }),
  ).toBeFocused();
  await expect(right).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(right).toBeVisible();

  // No version is chosen yet: restoring starts in the panel.
  for (const name of ["Version history", "Restore a version"]) {
    await right.getByRole("button", { name }).click();
    await expect(
      page.getByRole("heading", { name: /Version history/ }),
    ).toBeFocused();
    await expect(
      panel.getByRole("textbox", { name: "Version title" }),
    ).toHaveCount(0);
    await panel.getByRole("button", { name: "Close version history" }).click();
    await expect(right).toBeVisible();
  }
});

test("without the new look, a closed file list leaves no strips", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await followDialogs(page);
  await button(page, "Hide files").click();
  await expect(page.locator(".panel-strip")).toHaveCount(0);
  await button(page, "Show files").click();
  await expect(button(page, "Hide files")).toBeVisible();
});

test("in the new look, the open file's strip button shows its row, out of a closed folder and past a search", async ({
  page,
}) => {
  await closeFiles(page);
  await filesStrip(page).getByRole("button", { name: "Show files" }).click();
  await page
    .locator(".tree-heading")
    .getByRole("button", { name: "New folder", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Folder name", exact: true })
    .fill("Part");
  await button(page, "Create").click();
  await button(page, "Folder actions: Part").click();
  await page.getByRole("menuitem", { name: "New file" }).click();
  await page
    .getByRole("textbox", { name: "File name", exact: true })
    .fill("Deep");
  await button(page, "Create").click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Deep");
  const open = page.locator(".file-tree [aria-current=page]");
  const show = filesStrip(page).getByRole("button", {
    name: "Show Deep in the file list",
  });

  // Its folder closed: the folder opens and its row takes the focus.
  await page.locator(".tree-name", { hasText: /^Part$/ }).click();
  await expect(open).toHaveCount(0);
  await button(page, "Hide files").click();
  await show.click();
  await expect(open).toBeFocused();
  await expect(open).toHaveText("Deep");

  // A search that hides it: the search clears.
  const search = page.getByRole("textbox", {
    name: "Search files",
    exact: true,
  });
  await search.fill("nothing like it");
  await expect(open).toHaveCount(0);
  await button(page, "Hide files").click();
  await show.click();
  await expect(open).toBeFocused();
  await expect(search).toHaveValue("");
});
