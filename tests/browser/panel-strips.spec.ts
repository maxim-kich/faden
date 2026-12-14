import { test, expect, type Locator, type Page } from "./test";
import { animationsDone, followDialogs } from "./helpers";

const filesStrip = (page: Page) =>
  page.getByRole("navigation", { name: "Files" });
const viewsCard = (page: Page) =>
  page.getByRole("complementary", { name: "Views" });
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
  const right = viewsCard(page);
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
  expect(
    (await names(right)).map((name) => name?.replace(/ \(.*\)$/, "")),
  ).toEqual([
    "Version history",
    "Find",
    "Markdown",
    "Formatting",
    "Typewriter mode",
    "Focus mode",
  ]);
  // A divider between the views and the modes; the header keeps neither.
  await expect(right.locator("hr")).toHaveCount(1);
  await expect(
    page.locator(".topbar").getByRole("button", { name: /Typewriter|Focus/ }),
  ).toHaveCount(0);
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
  // The open file, and a view that is on (formatting, at first), look on,
  // even under the pointer.
  for (const [on, color, raised] of [
    [
      left.getByRole("button", { name: "Browse files, Untitled open" }),
      "--sidebar-row-selected",
      true,
    ],
    // A view that is on takes the new look's one toggle fill, not the
    // open file's raised tile.
    [right.getByRole("button", { name: "Formatting" }), "--toggle-on", false],
  ] as const) {
    await on.hover();
    await expect
      .poll(() =>
        on.evaluate(
          (el, [color, raised]) => {
            const probe = document.createElement("i");
            probe.style.backgroundColor = `var(${color})`;
            document.body.append(probe);
            const fill = getComputedStyle(probe).backgroundColor;
            probe.remove();
            const style = getComputedStyle(el);
            return (
              style.backgroundColor === fill &&
              (style.boxShadow !== "none") === raised
            );
          },
          [color, raised] as const,
        ),
      )
      .toBe(true);
  }
  // The views card sits level with the sheet's top, 10px from the right.
  const card = (await right.locator(".panel-strip-group").boundingBox())!;
  const sheet = (await page.locator(".document").boundingBox())!;
  expect(Math.round(card.y)).toBe(Math.round(sheet.y));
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

test("in the new look, the views card switches version history, find, Markdown and formatting, and stays put", async ({
  page,
}) => {
  await closeFiles(page);
  const card = viewsCard(page);
  const view = (name: string) => card.getByRole("button", { name });
  const place = async () => {
    const box = (await card.locator(".panel-strip-group").boundingBox())!;
    return [Math.round(box.x), Math.round(box.y)];
  };
  const home = await place();
  await expect(view("Formatting")).toHaveAttribute("aria-pressed", "true");
  for (const name of ["Version history", "Find", "Markdown"])
    await expect(view(name)).toHaveAttribute("aria-pressed", "false");

  // Version history opens beside the card, which stays where it was:
  // level with it and the sheet, as far from it as it is from the edge.
  const panel = page.getByRole("dialog", { name: /Version history/ });
  await view("Version history").click();
  await expect(panel).toBeVisible();
  await expect(view("Version history")).toHaveAttribute("aria-pressed", "true");
  expect(await place()).toEqual(home);
  await expect
    .poll(async () => {
      const box = (await panel.boundingBox())!;
      const sheet = (await page.locator(".document").boundingBox())!;
      return [
        Math.round(box.y),
        Math.round(home[0] - box.x - box.width),
        Math.round(sheet.y),
      ];
    })
    .toEqual([home[1], 10, home[1]]);
  await view("Version history").click();
  await expect(panel).toHaveCount(0);
  await expect(view("Version history")).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  // Find, the same way.
  const find = page.getByRole("textbox", {
    name: "Find in document",
    exact: true,
  });
  await view("Find").click();
  await expect(find).toBeFocused();
  await expect(view("Find")).toHaveAttribute("aria-pressed", "true");
  expect(await place()).toEqual(home);
  await view("Find").click();
  await expect(find).toHaveCount(0);
  await expect(view("Find")).toHaveAttribute("aria-pressed", "false");

  // Markdown switches to the source and back.
  await view("Markdown").click();
  await expect(page.locator(".cm-content")).toBeVisible();
  await expect(view("Markdown")).toHaveAttribute("aria-pressed", "true");
  await view("Markdown").click();
  await expect(page.locator(".tiptap")).toBeVisible();
  await expect(view("Markdown")).toHaveAttribute("aria-pressed", "false");

  // Formatting hides the formatting bar and shows it again.
  await view("Formatting").click();
  await expect(page.locator(".formatbar")).toHaveCount(0);
  await expect(view("Formatting")).toHaveAttribute("aria-pressed", "false");
  await view("Formatting").click();
  await expect(page.locator(".formatbar")).toBeVisible();

  // Typewriter mode switches on and off; focus mode hides the card, and
  // Esc brings it back.
  const typewriter = card.getByRole("button", { name: /^Typewriter mode/ });
  await typewriter.click();
  await expect(typewriter).toHaveAttribute("aria-pressed", "true");
  await typewriter.click();
  await expect(typewriter).toHaveAttribute("aria-pressed", "false");
  await card.getByRole("button", { name: /^Focus mode/ }).click();
  await expect(card).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(card).toBeVisible();

  // The card is their only home: the File menu no longer has them.
  await button(page, "File menu").click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: "Export" })).toBeVisible();
  for (const name of ["Find", "Version history"])
    await expect(menu.getByRole("menuitem", { name, exact: true })).toHaveCount(
      0,
    );
  await expect(menu.getByRole("menuitemcheckbox")).toHaveCount(0);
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
  // The File menu keeps the views.
  await button(page, "File menu").click();
  for (const name of ["Find", "Version history"])
    await expect(
      page.getByRole("menuitem", { name, exact: true }),
    ).toBeVisible();
  for (const name of ["Formatting", "Markdown"])
    await expect(
      page.getByRole("menuitemcheckbox", { name, exact: true }),
    ).toBeVisible();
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
  // How the tree shows Part and the file in it, in the panel and then in
  // the flyout: they look the same.
  const look = (tree: Locator) =>
    tree.evaluate((root) => {
      const left = root.getBoundingClientRect().left;
      const row = (name: string) => {
        const span = [...root.querySelectorAll(".tree-name > span")].find(
          (el) => el.textContent === name,
        )!;
        const button = span.parentElement!;
        const style = getComputedStyle(button);
        return {
          icon: Math.round(
            button.querySelector("svg:not(.tree-turn)")!.getBoundingClientRect()
              .left - left,
          ),
          height: Math.round(button.getBoundingClientRect().height),
          size: style.fontSize,
          weight: style.fontWeight,
        };
      };
      return { folder: row("Part"), file: row("Deep") };
    });
  const inPanel = await look(
    page.locator(".sidebar nav[aria-label=Documents]"),
  );
  expect(inPanel.file.icon).toBeGreaterThan(inPanel.folder.icon);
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
  // (Once it has finished growing in.)
  await expect
    .poll(() => look(flyout.locator("nav[aria-label=Documents]")))
    .toEqual(inPanel);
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

  // Hovering never takes the focus from the writing: typing still goes
  // there after + shows its menu.
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+End");
  await filesStrip(page)
    .getByRole("button", { name: "New file or folder" })
    .hover();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.type("Typed on.");
  await expect(page.locator(".tiptap")).toContainText("Typed on.");
  await page.mouse.move(700, 400);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.locator(".tiptap")).toBeFocused();

  // A click elsewhere keeps the focus where it puts it.
  await filesStrip(page)
    .getByRole("button", { name: "Browse files, Untitled open" })
    .hover();
  await expect(flyout).toBeVisible();
  await title.click();
  await expect(flyout).toHaveCount(0);
  await expect(title).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type(" note");
  await expect(title).toHaveValue("Untitled note");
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

test("in the new look, the writing's scrollbar runs beside the sheet, and the desk around it still scrolls the writing", async ({
  page,
}) => {
  await closeFiles(page);
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Line\n".repeat(60));
  const scroller = page.locator(".document-scroll");
  const edges = () =>
    page.evaluate(() => {
      const box = (selector: string) =>
        document.querySelector(selector)!.getBoundingClientRect();
      return Math.round(box(".document-scroll").right - box(".document").right);
    });
  // The scroll area ends 16px past the sheet, with or without a panel.
  expect(await edges()).toBe(16);
  await viewsCard(page)
    .getByRole("button", { name: "Version history" })
    .click();
  await expect(
    page.getByRole("dialog", { name: /Version history/ }),
  ).toBeVisible();
  await expect.poll(edges).toBe(16);
  await viewsCard(page)
    .getByRole("button", { name: "Version history" })
    .click();

  // A wheel over the desk right of it, or left of the sheet, scrolls.
  for (const x of [1150, 120]) {
    await scroller.evaluate((el) => el.scrollTo(0, 0));
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
    await page.mouse.move(x, 400);
    await page.mouse.wheel(0, 300);
    await expect
      .poll(() => scroller.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(100);
  }
});

test("in the new look, the section marks are faint, and the current one full ink", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?flags=stone");
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("## One\nA note.\n## Two\nAnother.");
  const marks = page.locator(".section-mark > span");
  await expect(marks).toHaveCount(2);
  // The current mark is drawn in the text's ink; the others are see-through.
  const look = () =>
    marks.evaluateAll((all) => {
      const ink = getComputedStyle(document.body).color;
      return all
        .map((el) => {
          const fill = getComputedStyle(el).backgroundColor;
          if (el.parentElement!.hasAttribute("aria-current"))
            return fill === ink ? "ink" : fill;
          const alpha = /(rgba|\/)/.test(fill)
            ? Number(fill.match(/([\d.]+)\)$/)![1])
            : 1;
          return alpha < 0.6 ? "faint" : fill;
        })
        .sort();
    });
  await expect.poll(look).toEqual(["faint", "ink"]);
});

test("in the new look, comment cards in the margin keep their room, and the writing doesn't pan", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2000, height: 900 });
  await page.goto("/?flags=stone,comments");
  const writing = page.locator(".tiptap");
  await writing.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("A sentence worth a note.");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+Alt+KeyM");
  const field = page.getByRole("textbox", { name: "Comment", exact: true });
  await expect(field).toBeFocused();
  await field.fill("A note.");
  await field.press("ControlOrMeta+Enter");
  await expect(field).toHaveCount(0);
  const card = page.locator(".comment-margin > .comment-card");
  await expect(card).toHaveCount(1);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const box = (selector: string) =>
          document.querySelector(selector)!.getBoundingClientRect();
        const scroller = document.querySelector(".document-scroll")!;
        return {
          // The sheet stays under its header, unpanned.
          aligned: Math.round(box(".document").left - box(".topbar").left),
          panned: scroller.scrollLeft,
          // The card fits inside the scroll area's view.
          fits:
            box(".comment-margin > .comment-card").right <=
            scroller.getBoundingClientRect().left + scroller.clientWidth,
        };
      }),
    )
    .toEqual({ aligned: 0, panned: 0, fits: true });
});

test("in the new look, the right-hand panels widen to leave the same desk either side of the sheet, and lie as low as the card", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1728, height: 1000 });
  await page.goto("/?flags=stone");
  await expect(page.locator(".tiptap")).toBeVisible();
  const card = viewsCard(page);
  await card.getByRole("button", { name: "Version history" }).click();
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(
    page.getByRole("textbox", { name: "Find in document", exact: true }),
  ).toBeFocused();
  const layout = () =>
    page.evaluate(() => {
      const box = (selector: string) =>
        document.querySelector(selector)!.getBoundingClientRect();
      const sheet = box(".document");
      const history = box(".history-panel");
      const find = box(".document-find");
      const shadow = (selector: string) =>
        getComputedStyle(document.querySelector(selector)!).boxShadow;
      return {
        even:
          Math.abs(
            sheet.left - box(".sidebar").right - (history.left - sheet.right),
          ) <= 1,
        wider: history.width > 300 && find.width === history.width,
        stacked: Math.round(history.top - find.bottom),
        oneShadow: new Set([
          shadow(".history-panel"),
          shadow(".document-find"),
          shadow(".views-card .panel-strip-group"),
        ]).size,
      };
    });
  await expect
    .poll(layout)
    .toEqual({ even: true, wider: true, stacked: 12, oneShadow: 1 });
});

test("in the new look, a long file tree scrolls inside its flyout, which keeps clear of the window's edge", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 520 });
  await page.goto("/?flags=stone");
  await expect(page.locator(".tiptap")).toBeVisible();
  await followDialogs(page);
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles(
      Array.from({ length: 30 }, (_, i) => ({
        name: `Chapter ${String(i + 1).padStart(2, "0")}.md`,
        mimeType: "text/markdown",
        buffer: Buffer.from(`The harbour, part ${i + 1}.`),
      })),
    );
  const title = page.getByRole("textbox", { name: "Document title" });
  await expect(title).toHaveValue(/^Chapter/);
  // The last row's file is open, far down the list.
  const last = page.locator(".sidebar .tree-name").last();
  const name = (await last.textContent())!.trim();
  await last.click();
  await expect(title).toHaveValue(name);
  await button(page, "Hide files").click();
  const strip = filesStrip(page);
  const open = strip.getByRole("button", {
    name: `Browse files, ${name} open`,
  });
  const flyout = page.getByRole("dialog", { name: "Files" });
  const fit = () =>
    flyout.evaluate((box) => {
      const row = box
        .querySelector("[aria-current=page]")!
        .getBoundingClientRect();
      const { top, bottom } = box.getBoundingClientRect();
      return {
        scrolls: box.scrollHeight > box.clientHeight,
        clear: bottom <= innerHeight - 12 && top >= 12,
        rowShown: row.top >= top - 1 && row.bottom <= bottom + 1,
      };
    });
  // On hover: the open file's row is scrolled into view.
  await open.hover();
  await expect(flyout).toBeVisible();
  await expect
    .poll(fit)
    .toEqual({ scrolls: true, clear: true, rowShown: true });
  await animationsDone(page);
  expect(await fit()).toEqual({ scrolls: true, clear: true, rowShown: true });
  // A wheel inside it scrolls the list, never the writing behind.
  const writing = () =>
    page.locator(".document-scroll").evaluate((el) => el.scrollTop);
  const before = await writing();
  const box = (await flyout.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const listTop = () => flyout.evaluate((el) => el.scrollTop);
  const end = await listTop();
  await page.mouse.wheel(0, -200);
  await expect.poll(listTop).toBeLessThan(end);
  await page.mouse.wheel(0, -5000);
  await expect.poll(listTop).toBe(0);
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(200);
  expect(await writing()).toBe(before);
  // From the keyboard: the focused row is kept in view.
  await page.mouse.move(700, 300);
  await expect(flyout).toBeHidden();
  await open.focus();
  await page.keyboard.press("Enter");
  await expect(flyout).toBeVisible();
  await expect(flyout.locator("[aria-current=page]")).toBeFocused();
  for (let i = 0; i < 60; i++) await page.keyboard.press("Shift+Tab");
  const shown = () =>
    flyout.evaluate((box) => {
      const row = document.activeElement!.getBoundingClientRect();
      const { top, bottom } = box.getBoundingClientRect();
      return (
        box.contains(document.activeElement) &&
        row.top >= top - 1 &&
        row.bottom <= bottom + 1
      );
    });
  await expect.poll(shown).toBe(true);
  expect(await listTop()).toBeLessThan(end);
});

test("in the new look, one tooltip at a time, none over a strip's menu, and none left behind", async ({
  page,
}) => {
  await closeFiles(page);
  const strip = filesStrip(page);
  const tips = page.getByRole("tooltip");
  // Resting on Search shows its tooltip; going straight on to the open
  // file's button shows that one at once, until its flyout opens.
  await strip.getByRole("button", { name: "Search files" }).hover();
  await expect(tips).toHaveText(["Search files"]);
  const open = strip.getByRole("button", { name: /^Browse files/ });
  await open.hover();
  const flyout = page.getByRole("dialog", { name: "Files" });
  await expect(flyout).toBeVisible();
  await expect(tips).toHaveCount(0);
  // Off it and away: the flyout closes and no tooltip comes back.
  await page.mouse.move(700, 400);
  await expect(flyout).toBeHidden();
  await page.waitForTimeout(600);
  await expect(tips).toHaveCount(0);
  // While the + menu is open, no strip button shows a tooltip.
  await strip.getByRole("button", { name: "New file or folder" }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await strip.getByRole("button", { name: "Search files" }).hover();
  await page.waitForTimeout(700);
  await expect(tips).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  // The + and open file buttons have no tooltip at all, even from the
  // keyboard: what they open says what they do. Their names stay.
  await page.mouse.move(700, 400);
  const add = strip.getByRole("button", { name: "New file or folder" });
  await strip.getByRole("button", { name: "Search files" }).focus();
  await page.keyboard.press("Tab");
  await expect(add).toBeFocused();
  await page.waitForTimeout(700);
  await expect(tips).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(open).toBeFocused();
  await page.waitForTimeout(700);
  await expect(tips).toHaveCount(0);
  // The card: one tooltip at a time, gone once the pointer leaves.
  const card = viewsCard(page);
  // The pointer glides, as a hand's does, from one button to the next.
  const glide = async (name: RegExp) => {
    const box = (await card.getByRole("button", { name }).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
      steps: 8,
    });
  };
  await glide(/^Find/);
  await expect(tips).toHaveCount(1);
  await glide(/^Markdown/);
  await expect(tips).toHaveCount(1);
  await expect(tips).toHaveText(/^Markdown/);
  await page.mouse.move(700, 400, { steps: 8 });
  await expect(tips).toHaveCount(0);
});

test("in the new look's dark mode, floating surfaces cast plain dark shadows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?flags=stone");
  await expect(page.locator(".tiptap")).toBeVisible();
  await followDialogs(page);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("radio", { name: "Dark", exact: true }).check();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await expect(page.locator(".formatbar")).toBeVisible();
  // Every shadow color is dark: none of rgb() or color(srgb) is light.
  const light = await page.evaluate(() =>
    [".formatbar", ".views-card .panel-strip-group"].flatMap((selector) => {
      const shadow = getComputedStyle(
        document.querySelector(selector)!,
      ).boxShadow;
      const rgb = [
        ...shadow.matchAll(/rgba?\(([\d.]+), ([\d.]+), ([\d.]+)/g),
      ].map((m) => [+m[1], +m[2], +m[3]]);
      const srgb = [
        ...shadow.matchAll(/color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)/g),
      ].map((m) => [+m[1] * 255, +m[2] * 255, +m[3] * 255]);
      return [...rgb, ...srgb]
        .filter(([r, g, b]) => r + g + b > 60)
        .map(() => `${selector}: ${shadow}`);
    }),
  );
  expect(light).toEqual([]);
});

/** Records which elements, by their first class, start an animation, and
 *  the first frame of each. */
async function recordMoves(page: Page) {
  await page.addInitScript(() => {
    const moves: { name: string; from: Keyframe }[] = [];
    (window as unknown as { moves: typeof moves }).moves = moves;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      moves.push({
        name: this.className.toString().split(" ")[0],
        from: (keyframes as Keyframe[])[0],
      });
      return animate.call(this, keyframes, options);
    };
  });
  return () =>
    page.evaluate(() =>
      (window as unknown as { moves: { name: string; from: Keyframe }[] }).moves
        .splice(0)
        .filter((m) =>
          ["history-panel", "document-find", "document-scroll"].includes(
            m.name,
          ),
        ),
    );
}

/** Where version history and find are, once settled, next to the card. */
const rightPanels = (page: Page) =>
  page.evaluate(() => {
    const card = document
      .querySelector(".views-card .panel-strip-group")!
      .getBoundingClientRect();
    const at = (selector: string) => {
      const el = document.querySelector(`.main > ${selector}`);
      if (!el) return null;
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        top: Math.round(box.top - card.top),
        gap: Math.round(card.left - box.right),
        opacity: style.opacity,
        translate: style.translate,
        visible: style.visibility,
        leaving: el.classList.contains("leaving"),
      };
    };
    const box = (selector: string) =>
      document.querySelector(`.main > ${selector}`)?.getBoundingClientRect();
    const [find, history] = [box(".document-find"), box(".history-panel")];
    return {
      find: at(".document-find"),
      history: at(".history-panel"),
      /** The gap between them, when both are there. */
      stacked: find && history ? Math.round(history.top - find.bottom) : null,
      /** How far below the card history lies. */
      below: find ? find.bottom + 12 - card.top : 0,
    };
  });

/** Presses the views card's buttons in turn, each while the last press's
 *  moves are held halfway, so each press takes over from them. Reports
 *  any panel that jumped (in place or opacity) as a new move took over,
 *  how many moves were replaced, and any element left with two moves. */
const pressQuickly = (page: Page, names: string[]) =>
  page.evaluate(async (names) => {
    const kinds = {
      find: ".main > .document-find",
      history: ".main > .history-panel",
    };
    const ours = () =>
      document.getAnimations().filter((a) => a.id === "panel-motion");
    const look = () =>
      Object.entries(kinds).map(([kind, selector]) => {
        const el = document.querySelector(selector);
        if (!el) return { kind, at: null };
        const box = el.getBoundingClientRect();
        const opacity = Number(getComputedStyle(el).opacity);
        return { kind, at: { x: box.left, y: box.top, opacity } };
      });
    const jumps: string[] = [];
    let replaced = 0;
    let doubled = 0;
    for (const name of names) {
      const button = document.querySelector<HTMLElement>(
        `.views-card [aria-label^="${name}"]`,
      )!;
      const pressed = button.getAttribute("aria-pressed");
      const old = ours();
      const before = look();
      button.click();
      // React renders the press in a microtask, before any timer can run.
      for (
        let i = 0;
        i < 20 && button.getAttribute("aria-pressed") === pressed;
        i++
      )
        await null;
      replaced += old.filter((a) => a.playState === "idle").length;
      const fresh = ours().filter((a) => !old.includes(a));
      const targets = ours().map((a) => (a.effect as KeyframeEffect).target);
      doubled += targets.length - new Set(targets).size;
      // Each new move starts where things showed a moment ago.
      fresh.forEach((a) => {
        a.pause();
        a.currentTime = 0;
      });
      look().forEach(({ kind, at }, i) => {
        const was = before[i].at;
        if (
          at &&
          was &&
          (Math.abs(at.x - was.x) > 1 ||
            Math.abs(at.y - was.y) > 1 ||
            Math.abs(at.opacity - was.opacity) > 0.02)
        )
          jumps.push(`${name}: ${kind} ${JSON.stringify({ was, at })}`);
      });
      fresh.forEach((a) => (a.currentTime = 100));
    }
    ours().forEach((a) => a.play());
    return { jumps, replaced, doubled };
  }, names);

const rest = { opacity: "1", translate: "none", visible: "visible" };

test("in the new look, version history and find come in from the card's side, glide as they stack, and settle in place after quick presses", async ({
  page,
}) => {
  const moves = await recordMoves(page);
  await closeFiles(page);
  await animationsDone(page);
  await moves();
  const card = viewsCard(page);

  // Find comes in from the card's side, unseen at first, as the sheet
  // moves aside; the card's button is pressed at once.
  await card.getByRole("button", { name: /^Find/ }).click();
  await expect(card.getByRole("button", { name: /^Find/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const opened = await moves();
  expect(opened.map((m) => m.name).sort()).toEqual([
    "document-find",
    "document-scroll",
  ]);
  expect(opened.find((m) => m.name === "document-find")!.from).toMatchObject({
    opacity: 0,
    translate: "14px 0px",
  });
  await animationsDone(page);

  // Version history opens below it and comes in the same way.
  await card.getByRole("button", { name: "Version history" }).click();
  await expect(page.locator(".main > .history-panel")).toBeVisible();
  expect((await moves()).map((m) => m.name)).toContain("history-panel");
  await animationsDone(page);
  let now = await rightPanels(page);
  expect(now.find).toMatchObject({ top: 0, gap: 10, ...rest });
  expect(now.history).toMatchObject({ gap: 10, ...rest });
  expect(now.stacked).toBe(12);

  // Find closing: history glides up to its place, rather than jumping.
  await card.getByRole("button", { name: /^Find/ }).click();
  const up = (await moves()).filter((m) => m.name === "history-panel");
  expect(up).toHaveLength(1);
  expect(parseFloat(String(up[0].from.translate).split(" ")[1])).toBeCloseTo(
    now.below,
    0,
  );
  await expect(page.locator(".main > .document-find")).toHaveCount(0);
  await animationsDone(page);
  expect((await rightPanels(page)).history).toMatchObject({
    top: 0,
    gap: 10,
    ...rest,
  });

  // Pressed in quick turns, each press taking over from the last move,
  // both end where they belong, fully shown.
  let quick = await pressQuickly(page, [
    "Find",
    "Find",
    "Find",
    "Version history",
    "Version history",
  ]);
  expect(quick).toMatchObject({ jumps: [], doubled: 0 });
  expect(quick.replaced).toBeGreaterThan(0);
  await animationsDone(page);
  now = await rightPanels(page);
  expect(now.find).toMatchObject({ top: 0, gap: 10, leaving: false, ...rest });
  expect(now.history).toMatchObject({ gap: 10, leaving: false, ...rest });
  expect(now.stacked).toBe(12);

  // And closed in quick turns, the one left moves up and the other goes.
  quick = await pressQuickly(page, ["Find", "Find", "Find"]);
  expect(quick).toMatchObject({ jumps: [], doubled: 0 });
  expect(quick.replaced).toBeGreaterThan(0);
  await expect(page.locator(".main > .document-find")).toHaveCount(0);
  await animationsDone(page);
  expect((await rightPanels(page)).history).toMatchObject({
    top: 0,
    gap: 10,
    leaving: false,
    ...rest,
  });
  quick = await pressQuickly(page, [
    "Version history",
    "Version history",
    "Version history",
  ]);
  expect(quick).toMatchObject({ jumps: [], doubled: 0 });
  await expect(page.locator(".main > .history-panel")).toHaveCount(0);
  await expect(
    card.getByRole("button", { name: "Version history" }),
  ).toHaveAttribute("aria-pressed", "false");
});

test("in the new look with reduced motion, version history and find come and go without moving", async ({
  page,
}) => {
  const moves = await recordMoves(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await closeFiles(page);
  await moves();
  const card = viewsCard(page);
  await card.getByRole("button", { name: /^Find/ }).click();
  await card.getByRole("button", { name: "Version history" }).click();
  await expect(page.locator(".main > .history-panel")).toBeVisible();
  const now = await rightPanels(page);
  expect(now.find).toMatchObject({ top: 0, ...rest });
  expect(now.history).toMatchObject(rest);
  expect(now.stacked).toBe(12);
  await card.getByRole("button", { name: /^Find/ }).click();
  // Gone at once, with nothing fading.
  const closed = await rightPanels(page);
  if (closed.find) expect(closed.find.visible).toBe("hidden");
  expect(closed.history).toMatchObject({ top: 0, ...rest });
  expect(await moves()).toEqual([]);
  expect(
    await page.evaluate(
      () =>
        document
          .getAnimations()
          .filter((a) =>
            (a.effect as KeyframeEffect | null)?.target?.matches(
              ".main, .main > :is(.document-scroll, .history-panel, .document-find)",
            ),
          ).length,
    ),
  ).toBe(0);
});

test("in the new look, find shown again just after closing, with motion now reduced, is fully shown", async ({
  page,
}) => {
  await closeFiles(page);
  const card = viewsCard(page);
  await card.getByRole("button", { name: /^Find/ }).click();
  await expect(page.locator(".main > .document-find")).toBeVisible();
  await animationsDone(page);
  const shown = await page.evaluate(async () => {
    const button = document.querySelector<HTMLElement>(
      '.views-card [aria-label^="Find"]',
    )!;
    const press = async (pressed: string) => {
      button.click();
      for (
        let i = 0;
        i < 20 && button.getAttribute("aria-pressed") !== pressed;
        i++
      )
        await null;
    };
    const find = () => document.querySelector(".main > .document-find")!;
    const ours = () =>
      find()
        .getAnimations()
        .filter((a) => a.id === "panel-motion");
    // Closing, it fades out on its way back to the card...
    await press("false");
    const leaving = ours().length;
    // ...and before it is gone, motion is reduced and it is shown again.
    const query = window.matchMedia.bind(window);
    window.matchMedia = (q: string) =>
      q.includes("reduced-motion")
        ? ({ matches: true } as MediaQueryList)
        : query(q);
    await press("true");
    return {
      leaving,
      after: ours().length,
      opacity: getComputedStyle(find()).opacity,
      translate: getComputedStyle(find()).translate,
    };
  });
  expect(shown).toEqual({
    leaving: 1,
    after: 0,
    opacity: "1",
    translate: "none",
  });
});

test("in the new look, version history and find show tooltips on icon buttons only, and none on close buttons", async ({
  page,
}) => {
  await closeFiles(page);
  await page.locator(".tiptap").click();
  await page.keyboard.type("A note to find");
  const card = viewsCard(page);
  const tips = page.getByRole("tooltip");
  await card.getByRole("button", { name: "Version history" }).click();
  const history = page.getByRole("dialog", { name: /Version history/ });
  await history
    .getByRole("button", { name: "Save version", exact: true })
    .click();
  await page.getByRole("textbox", { name: "Version title" }).fill("Draft");
  await page.getByRole("textbox", { name: "Version title" }).press("Enter");
  await expect(history.getByText("Draft", { exact: true })).toBeVisible();

  // A row's menu button, an icon, names itself; the close button doesn't.
  await history
    .getByRole("button", { name: /^Version actions: / })
    .first()
    .hover();
  await expect(tips).toHaveText("Version actions");
  await history.getByRole("button", { name: "Close version history" }).hover();
  await expect(tips).toHaveCount(0);

  // Viewing a version: its text buttons carry no native tooltip either.
  await history.getByText("Draft", { exact: true }).click();
  const banner = page.getByRole("region", { name: "Version preview" });
  for (const name of ["Duplicate", "Restore"])
    await expect(banner.getByRole("button", { name })).not.toHaveAttribute(
      "title",
    );
  // Nor does its close button, which Esc still answers.
  await history
    .getByRole("button", { name: /^Version actions: / })
    .first()
    .hover();
  await expect(tips).toHaveText("Version actions");
  await banner.getByRole("button", { name: "Back to current" }).hover();
  await expect(tips).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(banner).toHaveCount(0);
  await history.getByText("Draft", { exact: true }).click();
  await expect(banner).toBeVisible();
  await history.getByText("Draft", { exact: true }).click();
  await expect(banner).toHaveCount(0);

  // Find: its option and step icons name themselves; the Replace text
  // button and the close button don't.
  await card.getByRole("button", { name: /^Find/ }).click();
  const find = page.getByRole("form", { name: "Find and replace" });
  await page.keyboard.type("note");
  await expect(find.getByRole("button", { name: "Next match" })).toBeEnabled();
  await find.getByRole("button", { name: "Match case" }).hover();
  await expect(tips).toHaveText("Match case");
  await find.locator(".find-show-replace").hover();
  await expect(tips).toHaveCount(0);
  await find.getByRole("button", { name: "Next match" }).hover();
  await expect(tips).toHaveText("Next match");
  await find.getByRole("button", { name: "Close find" }).hover();
  await expect(tips).toHaveCount(0);
  await find.locator(".find-show-replace").click();
  for (const name of ["In all files", "Replace", "Replace all"]) {
    await find.getByRole("button", { name: "Next match" }).hover();
    await expect(tips).toHaveText("Next match");
    await find
      .getByRole("button", { name, exact: true })
      .hover({ force: true });
    await expect(tips).toHaveCount(0);
  }
});

/** A color as the page computes it, here `value` set on an element in
 *  `inside`, so variables resolve as they do there. */
const colorOf = (page: Page, value: string, inside = "body") =>
  page.evaluate(
    ([value, inside]) => {
      const probe = document.createElement("div");
      probe.style.background = value;
      document.querySelector(inside)!.append(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    },
    [value, inside],
  );

test("in the new look, menus have square 28px rows, the toggle fill on the row chosen with the keys, hairline dividers, a calm red Delete and no trailing dots", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?flags=stone");
  await expect(page.locator(".tiptap")).toBeVisible();
  await followDialogs(page);
  // Opened and moved through with the keys.
  await button(page, "File menu").focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveText([
    "Export",
    "Rename file",
    "Move file",
    "Delete file",
  ]);
  const content = '[data-slot="dropdown-menu-content"]';
  const hover = await colorOf(page, "var(--toggle-hover)", content);
  const first = items.first();
  await expect(first).toHaveCSS("height", "28px");
  await expect(first).toHaveCSS("border-radius", "2px");
  await expect(first).toHaveCSS("font-size", "13px");
  await page.keyboard.press("ArrowDown");
  const chosen = items.nth(1);
  await expect(chosen).toBeFocused();
  await expect(chosen).toHaveCSS("background-color", hover);
  // The keys' ring stays, so the row is plain to see.
  await expect(chosen).toHaveCSS("outline-style", "solid");
  await expect(items.first()).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const divider = menu.locator('[data-slot="dropdown-menu-separator"]');
  await expect(divider).toHaveCSS("height", "1px");
  await expect(divider).toHaveCSS(
    "background-color",
    await colorOf(page, "var(--border)", content),
  );
  const remove = items.last();
  const red = await colorOf(page, "var(--destructive)", content);
  await expect(remove).toHaveCSS("color", red);
  await page.keyboard.press("End");
  await expect(remove).toBeFocused();
  await expect(remove).toHaveCSS(
    "background-color",
    await colorOf(page, "var(--error-surface)", content),
  );
  await expect(remove).toHaveCSS("color", red);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // A folder's menu: the same rows, and Export without dots too.
  await page
    .getByRole("button", { name: /^New folder/ })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Folder name" }).fill("Novel");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await button(page, "Folder actions: Novel").click();
  await expect(menu.getByRole("menuitem", { name: "Export" })).toHaveText(
    "Export",
  );
  await expect(
    menu.getByRole("menuitemcheckbox", { name: "Scroll" }),
  ).toHaveCSS("height", "28px");
  await page.keyboard.press("Escape");

  // On phones the rows are 44px tall to tap, in 15px text, with the same
  // fill on the row chosen.
  await page.setViewportSize({ width: 390, height: 800 });
  await button(page, "File menu").click();
  await expect(items.first()).toHaveCSS("height", "44px");
  await expect(items.first()).toHaveCSS("font-size", "15px");
  await items.first().focus();
  await expect(items.first()).toHaveCSS(
    "background-color",
    await colorOf(page, "var(--toggle-hover)", content),
  );
});

test("in the new look, the screen shown when the writing can't be opened is a sheet with one ink button and quiet text buttons", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?flags=stone");
  await expect(page.locator(".tiptap")).toBeVisible();
  // Saved by a newer version: it can't be opened.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("keyval", "readwrite");
          const store = tx.objectStore("keyval");
          const get = store.get("faden.format");
          get.onsuccess = () =>
            store.put({ ...get.result, format: 99 }, "faden.format");
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
  const screen = page.locator("main.recovery");
  await expect(screen).toContainText("newer version");
  await expect(screen).toHaveCSS(
    "background-color",
    await colorOf(page, "var(--paper)"),
  );
  await expect(screen).not.toHaveCSS("box-shadow", "none");
  await expect(screen).toHaveCSS("border-radius", "2px");
  await expect(screen.getByRole("heading")).toHaveCSS("font-size", "22px");
  const buttons = screen.locator(':scope > [data-slot="button"]');
  await expect(buttons).toHaveText([
    "Try again",
    "Restore backup",
    "Download saved workspace",
  ]);
  const retry = buttons.first();
  await expect(retry).toHaveCSS(
    "background-color",
    await colorOf(page, "var(--primary)"),
  );
  await expect(retry).toHaveCSS(
    "color",
    await colorOf(page, "var(--primary-foreground)"),
  );
  for (const quiet of [buttons.nth(1), buttons.nth(2)]) {
    await expect(quiet).toHaveCSS("height", "28px");
    await expect(quiet).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(quiet).toHaveCSS("font-size", "13px");
  }
  await expect(retry).toHaveCSS("height", "28px");

  // On a phone the sheet fills the screen, and its buttons, one under
  // another, are 44px tall to tap.
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(screen).toHaveCSS("box-shadow", "none");
  await expect(screen).toHaveCSS(
    "background-color",
    await colorOf(page, "var(--paper)"),
  );
  const box = (await screen.boundingBox())!;
  expect(box.width).toBe(390);
  for (const each of await buttons.all())
    await expect(each).toHaveCSS("height", "44px");
  const [first, second] = [
    (await buttons.nth(1).boundingBox())!,
    (await buttons.nth(2).boundingBox())!,
  ];
  expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
});
