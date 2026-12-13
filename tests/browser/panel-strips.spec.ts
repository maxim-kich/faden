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
    "New file or folder",
    "Browse files, Untitled open",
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
    left.getByRole("button", { name: "Browse files, Untitled open" }),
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

  // Show files opens it on its own hide button.
  await button(page, "Hide files").click();
  await left.getByRole("button", { name: "Show files" }).click();
  await expect(button(page, "Hide files")).toBeFocused();
  await button(page, "Hide files").click();

  // The open file's button shows the file tree beside the strip, from the
  // keyboard on the open file's row; Esc closes it, back on the button.
  const browse = left.getByRole("button", {
    name: "Browse files, Untitled open",
  });
  const flyout = page.getByRole("dialog", { name: "Files" });
  await browse.focus();
  await page.keyboard.press("Enter");
  await expect(flyout.locator("[aria-current=page]")).toBeFocused();
  await expect(flyout.locator("[aria-current=page]")).toHaveText("Untitled");
  // Beside the strip, not over it.
  await expect
    .poll(async () => (await flyout.boundingBox())!.x)
    .toBeGreaterThanOrEqual(48);
  await page.keyboard.press("Escape");
  await expect(flyout).toHaveCount(0);
  await expect(browse).toBeFocused();
  await expect(page.locator(".sidebar")).toHaveCount(0);

  // + offers a new file or folder, each asking for its name.
  const add = left.getByRole("button", { name: "New file or folder" });
  for (const [item, field] of [
    ["New file", "File name"],
    ["New folder", "Folder name"],
  ]) {
    await add.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: item, exact: true }).click();
    await expect(
      page.getByRole("textbox", { name: field, exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
  }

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

test("in the new look, the open file's button shows the file tree on hover, opens a file from it, and shows a row in a closed folder", async ({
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
  const title = page.getByRole("textbox", { name: "Document title" });
  await expect(title).toHaveValue("Deep");
  // Part closed, with the open file in it.
  await page.locator(".tree-name", { hasText: /^Part$/ }).click();
  await button(page, "Hide files").click();
  await page.locator(".tiptap").click();

  // Hovering shows the tree, with Part open on the open file, and the
  // writing keeps the focus.
  const flyout = page.getByRole("dialog", { name: "Files" });
  await filesStrip(page)
    .getByRole("button", { name: "Browse files, Deep open" })
    .hover();
  await expect(flyout.locator("[aria-current=page]")).toHaveText("Deep");
  await expect(page.locator(".tiptap")).toBeFocused();
  // It stays open as the pointer moves into it, and a file opens there.
  await flyout.locator(".tree-name", { hasText: /^Untitled$/ }).click();
  await expect(title).toHaveValue("Untitled");
  await expect(flyout).toHaveCount(0);
  await expect(page.locator(".sidebar")).toHaveCount(0);

  // Away from it, it closes by itself.
  await filesStrip(page)
    .getByRole("button", { name: "Browse files, Untitled open" })
    .hover();
  await expect(flyout).toBeVisible();
  await page.mouse.move(700, 400);
  await expect(flyout).toHaveCount(0);
});

test("in the new look, the file list glides closed and open, and stays put with reduced motion", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const moved: string[] = [];
    (window as unknown as { moved: string[] }).moved = moved;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      moved.push(this.className.toString().split(" ")[0]);
      return animate.call(this, keyframes, options);
    };
  });
  const moved = async () => {
    const list = await page.evaluate(() => {
      const w = window as unknown as { moved: string[] };
      return w.moved.splice(0);
    });
    return [...new Set(list)]
      .filter((name) => ["main", "sidebar", "files-strip-tray"].includes(name))
      .sort();
  };
  await closeFiles(page);
  expect(await moved()).toEqual(["files-strip-tray", "main"]);
  await filesStrip(page).getByRole("button", { name: "Show files" }).click();
  await expect(button(page, "Hide files")).toBeVisible();
  expect(await moved()).toEqual(["main", "sidebar"]);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await button(page, "Hide files").click();
  await expect(filesStrip(page)).toBeVisible();
  expect(await moved()).toEqual([]);
});
