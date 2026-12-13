import { test, expect, type Page } from "./test";
import {
  animationsDone,
  backUp,
  holdFrames,
  keys,
  pressTab,
  replaceKeys,
  savedWorkspace,
  settle,
  storedEntries,
  switchSource,
} from "./helpers";

const writing = (page: Page) =>
  page.getByRole("textbox", { name: "Document text" });
const panel = (page: Page) =>
  page.getByRole("dialog", { name: "Version history" });

async function start(page: Page) {
  await page.goto("/");
  await expect(writing(page)).toBeVisible();
}
async function openFromFileMenu(page: Page, item: string) {
  // A late editor focus change can close the menu as it opens (seen in
  // WebKit and Firefox). A closing menu stays in the page while it animates
  // out, so only an item in a menu that is still open counts.
  const menu = page.locator(
    '[data-slot="dropdown-menu-content"][data-state="open"]',
  );
  await expect(async () => {
    if (!(await menu.isVisible()))
      await page
        .getByRole("button", { name: "File menu", exact: true })
        .click();
    // Chosen from the keyboard: in CI WebKit the open menu's items never
    // settle enough for a pointer click.
    await menu
      .getByRole("menuitem", { name: new RegExp(`^${item}`) })
      .press("Enter", { timeout: 2000 });
    await expect(menu).toHaveCount(0, { timeout: 2000 });
  }).toPass({ timeout: 15000 });
}
async function saveVersion(page: Page, title: string, description = "") {
  await panel(page).getByRole("button", { name: "Save version…" }).click();
  await page.getByRole("textbox", { name: "Version title" }).fill(title);
  if (description)
    await page
      .getByRole("textbox", { name: "Version description" })
      .fill(description);
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await expect(panel(page).getByText(title, { exact: true })).toBeVisible();
}

test("save a named version, preview it with changes, restore it and undo the restore", async ({
  page,
}) => {
  // The whole journey, with a reload: longer than the default timeout
  // allows on a busy CI machine.
  test.slow();
  await start(page);
  await writing(page).fill("The first draft of my opening.");
  await openFromFileMenu(page, "Version history");
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByText("Current version")).toBeVisible();
  await panel(page).getByRole("button", { name: "Save version…" }).click();
  await expect(
    page.getByRole("textbox", { name: "Version title" }),
  ).toBeFocused();
  await page
    .getByRole("textbox", { name: "Version title" })
    .fill("First draft");
  await page
    .getByRole("textbox", { name: "Version description" })
    .fill("Before the editor read it");
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await expect(
    panel(page).getByText("Before the editor read it"),
  ).toBeVisible();

  await writing(page).fill("A rewritten opening that I may regret.");
  await expect(page.getByRole("status").first()).toContainText("Saved", {
    timeout: 15000,
  });

  // Clicking a version previews it read-only in the writing area.
  await panel(page)
    .getByRole("button", { name: /^First draft/ })
    .click();
  const banner = page.getByRole("region", { name: "Version preview" });
  await expect(banner).toContainText("Viewing First draft");
  const preview = page.getByRole("document", { name: "Version text" });
  await expect(preview).toHaveText("The first draft of my opening.");
  await expect(preview).toHaveAttribute("contenteditable", "false");
  await expect(writing(page)).toBeHidden();
  await expect(page.getByRole("toolbar", { name: "Formatting" })).toHaveCount(
    0,
  );

  // "Show changes" is a switch in the panel; it stays on between versions.
  const changesSwitch = panel(page).getByRole("switch", {
    name: "Show changes",
  });
  await changesSwitch.click();
  await expect(changesSwitch).toBeChecked();
  await expect(page.locator(".version-diff ins").first()).toBeVisible();
  await expect(page.locator(".version-diff del").first()).toBeVisible();
  await expect(page.locator(".version-legend")).toContainText(
    /Since this version:\s*\d+ words added/,
  );

  // Esc steps back to the current text, then closes the panel.
  await page.keyboard.press("Escape");
  await expect(banner).toBeHidden();
  await expect(writing(page)).toHaveText(
    "A rewritten opening that I may regret.",
  );
  await expect(panel(page)).toBeVisible();

  await panel(page)
    .getByRole("button", { name: /^First draft/ })
    .click();
  await banner.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(banner).toBeHidden();
  await expect(writing(page)).toHaveText("The first draft of my opening.");
  // The replaced text was kept, so the restore can be undone.
  const checkpoint = panel(page).getByRole("button", {
    name: /^Before restore/,
  });
  await expect(checkpoint).toBeVisible();

  await page.reload();
  await expect(writing(page)).toHaveText("The first draft of my opening.");
  await page.keyboard.press(
    process.platform === "darwin"
      ? "Meta+Alt+Shift+KeyH"
      : "Control+Alt+Shift+KeyH",
  );
  await expect(panel(page)).toBeVisible();
  await panel(page)
    .getByRole("button", { name: /^Before restore/ })
    .click();
  await page
    .getByRole("region", { name: "Version preview" })
    .getByRole("button", { name: "Restore", exact: true })
    .click();
  await expect(writing(page)).toHaveText(
    "A rewritten opening that I may regret.",
  );

  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeHidden();
  await openFromFileMenu(page, "Version history");
  await expect(panel(page)).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Version title" }),
  ).toHaveCount(0);
});

test("rename and unname a version, collapse autosaves and duplicate a version as a new file", async ({
  page,
}) => {
  // Restore a backup made before named versions: revisions without ids.
  await start(page);
  const at = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  const doc = {
    id: "essay",
    title: "Essay",
    folder: "",
    markdown: "Version four",
    updated: at(0),
    revisions: [
      { markdown: "Version one", at: at(30) },
      { markdown: "Version two", at: at(20) },
      { markdown: "Version three", at: at(10) },
    ],
    comments: [],
    proposals: [],
    translations: {},
    chat: [],
  };
  const backup = {
    version: 1,
    docs: [doc],
    folders: [],
    sources: [],
    settings: {
      context: "",
      style: "",
      instructions: "",
      language: "",
      openToLibrary: false,
      fontSize: 20,
    },
    activeId: "essay",
    chat: [],
  };
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "before-named-versions.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await expect(writing(page)).toHaveText("Version four");
  await openFromFileMenu(page, "Version history");
  const group = panel(page).getByRole("button", {
    name: "3 autosaved versions",
  });
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await group.click();
  await expect(group).toHaveAttribute("aria-expanded", "true");

  // Name the oldest autosave; it leaves the group and stands out.
  const rows = panel(page).locator(".history-row.nested");
  await expect(rows).toHaveCount(3);
  await rows
    .last()
    .getByRole("button", { name: /^Version actions/ })
    .click();
  await page.getByRole("menuitem", { name: "Name this version…" }).click();
  await page.getByRole("textbox", { name: "Version title" }).fill("Outline");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    panel(page).getByRole("button", { name: "2 autosaved versions" }),
  ).toBeVisible();
  await panel(page)
    .getByRole("button", { name: "Version actions: Outline" })
    .click();
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  await page.getByRole("textbox", { name: "Version title" }).fill("Plan");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel(page).getByText("Plan", { exact: true })).toBeVisible();

  await panel(page).getByRole("button", { name: /^Plan/ }).click();
  await expect(page.getByRole("document", { name: "Version text" })).toHaveText(
    "Version one",
  );
  // A duplicate of a version becomes a file of its own.
  await page
    .getByRole("region", { name: "Version preview" })
    .getByRole("button", { name: "Duplicate", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Essay (Plan)");
  await expect(writing(page)).toHaveText("Version one");
  // The new file brings its history along: here the named version it came from.
  await expect(panel(page).getByRole("status")).toContainText(
    "with its earlier version",
  );
  await expect(
    panel(page).getByRole("button", { name: /^Plan/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Version preview" }),
  ).toBeHidden();

  await page.getByRole("button", { name: "Essay", exact: true }).click();
  await expect(writing(page)).toHaveText("Version four");
  await panel(page)
    .getByRole("button", { name: "Version actions: Plan" })
    .click();
  await page.getByRole("menuitem", { name: "Remove name" }).click();
  await expect(
    panel(page).getByRole("button", { name: "3 autosaved versions" }),
  ).toBeVisible();
});

test("the panel docks at the bottom on a phone and the preview fits", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await start(page);
  await writing(page).fill("Phone draft");
  await openFromFileMenu(page, "Version history");
  await saveVersion(page, "Phone");
  const box = (await panel(page).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  expect(box.y + box.height).toBeGreaterThan(600);
  await panel(page)
    .getByRole("button", { name: /^Phone/ })
    .click();
  const banner = page.getByRole("region", { name: "Version preview" });
  await expect(banner).toBeVisible();
  const bannerBox = (await banner.boundingBox())!;
  expect(bannerBox.x + bannerBox.width).toBeLessThanOrEqual(375);
  // The version's text stays readable above the panel.
  const text = (await page
    .getByRole("document", { name: "Version text" })
    .locator("p")
    .first()
    .boundingBox())!;
  const docked = (await panel(page).boundingBox())!;
  expect(text.y + text.height).toBeLessThan(docked.y);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
});

async function restoreBackup(
  page: Page,
  markdown: string,
  revisions: { markdown: string; at: string; name?: string }[],
) {
  const doc = {
    id: "essay",
    title: "Essay",
    folder: "",
    markdown,
    updated: new Date().toISOString(),
    revisions,
    comments: [],
    proposals: [],
    translations: {},
    chat: [],
  };
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 1,
        docs: [doc],
        folders: [],
        sources: [],
        settings: {
          context: "",
          style: "",
          instructions: "",
          language: "",
          openToLibrary: false,
          fontSize: 20,
        },
        activeId: "essay",
        chat: [],
      }),
    ),
  });
}
const shortcutKeys =
  process.platform === "darwin"
    ? "Meta+Alt+Shift+KeyH"
    : "Control+Alt+Shift+KeyH";

test("Esc closes only a menu, removing an old version's name asks first, and focus stays in place", async ({
  page,
}) => {
  await start(page);
  const daysAgo = (days: number) =>
    new Date(Date.now() - days * 86_400_000).toISOString();
  await restoreBackup(page, "Today's text", [
    { markdown: "An outline", at: daysAgo(45), name: "Old outline" },
  ]);
  await expect(writing(page)).toHaveText("Today's text");

  // The shortcut opens and closes the panel.
  await page.keyboard.press(shortcutKeys);
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press(shortcutKeys);
  await expect(panel(page)).toBeHidden();
  await page.keyboard.press(shortcutKeys);
  await expect(panel(page)).toBeVisible();

  const actions = panel(page).getByRole("button", {
    name: "Version actions: Old outline",
  });
  await actions.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(panel(page)).toBeVisible();

  await actions.click();
  await page.getByRole("menuitem", { name: "Remove name" }).click();
  await expect(panel(page)).toContainText("older than 30 days");
  await expect(page.getByRole("button", { name: "Keep it" })).toBeFocused();
  await page.getByRole("button", { name: "Keep it" }).click();
  await expect(actions).toBeVisible();
  await actions.click();
  await page.getByRole("menuitem", { name: "Remove name" }).click();
  await page.getByRole("button", { name: "Delete version" }).click();
  await expect(panel(page).getByText("Old outline")).toHaveCount(0);
  await expect(
    panel(page).getByRole("heading", { name: "Version history" }),
  ).toBeFocused();

  // Esc in the name form closes the form and returns to its button.
  const save = panel(page).getByRole("button", { name: "Save version…" });
  await save.click();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeVisible();
  await expect(save).toBeFocused();
  await save.click();
  await page.getByRole("textbox", { name: "Version title" }).fill("Second");
  await page.keyboard.press("Enter");
  const second = panel(page).getByRole("button", { name: /^Second/ });
  await expect(second).toBeFocused();

  // Saving the same text under another name keeps both.
  await save.click();
  await page.getByRole("textbox", { name: "Version title" }).fill("Third");
  await page.keyboard.press("Enter");
  await expect(
    panel(page).getByRole("button", { name: /^Third/ }),
  ).toBeFocused();
  await expect(second).toBeVisible();

  // Opening a version moves focus to its banner; Esc returns to the row.
  await second.press("Enter");
  const banner = page.getByRole("region", { name: "Version preview" });
  await expect(banner.locator(".version-banner-title")).toHaveText(
    "Viewing Second",
  );
  await expect(banner.locator(".version-banner-title")).toBeFocused();
  // Same text as now: Restore is off, so Tab goes from "Duplicate"
  // straight to close.
  await pressTab(page);
  await expect(
    banner.getByRole("button", { name: "Duplicate", exact: true }),
  ).toBeFocused();
  await pressTab(page);
  await expect(
    banner.getByRole("button", { name: "Back to current" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(banner).toBeHidden();
  await expect(second).toBeFocused();

  await panel(page)
    .getByRole("button", { name: "Version actions: Second" })
    .click();
  await page.getByRole("menuitem", { name: "Rename…" }).click();
  await page.getByRole("textbox", { name: "Version title" }).fill("Renamed");
  await page.keyboard.press("Enter");
  await expect(
    panel(page).getByRole("button", { name: /^Renamed/ }),
  ).toBeFocused();
});

test("leaving a preview returns to the same place in a long document", async ({
  page,
}) => {
  await start(page);
  const long = Array.from(
    { length: 120 },
    (_, i) => `Paragraph ${i} of a long chapter that keeps going.`,
  ).join("\n\n");
  await restoreBackup(page, long, [
    {
      markdown: long.replace("Paragraph 60", "Paragraph sixty"),
      at: new Date(Date.now() - 600_000).toISOString(),
      name: "Earlier",
    },
    {
      markdown: long.replace("Paragraph 10", "Paragraph ten"),
      at: new Date(Date.now() - 45 * 86_400_000).toISOString(),
      name: "Ancient",
    },
  ]);
  await expect(writing(page)).toContainText("Paragraph 119");
  const scroller = page.locator(".document-scroll");
  await scroller.evaluate((el) => el.scrollTo(0, 2500));
  await openFromFileMenu(page, "Version history");
  await panel(page)
    .getByRole("button", { name: /^Earlier/ })
    .click();
  await expect(scroller).toHaveJSProperty("scrollTop", 0);
  // Show changes brings the first change into view.
  await panel(page).getByRole("switch", { name: "Show changes" }).click();
  await expect(page.locator(".version-diff ins").first()).toBeInViewport();
  await page.getByRole("button", { name: /^Back to current/ }).click();
  await expect
    .poll(() => scroller.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(2400);

  // Deleting the previewed version (an old one losing its name) also
  // returns to the same place.
  await panel(page)
    .getByRole("button", { name: /^Ancient/ })
    .click();
  await panel(page)
    .getByRole("button", { name: "Version actions: Ancient" })
    .click();
  await page.getByRole("menuitem", { name: "Remove name" }).click();
  await page.getByRole("button", { name: "Delete version" }).click();
  await expect(
    page.getByRole("region", { name: "Version preview" }),
  ).toBeHidden();
  await expect
    .poll(() => scroller.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(2400);
});

/** What the browser has stored: every key, the saved workspace, and each
 *  version's record. */
async function stored(page: Page) {
  const entries = await storedEntries(page);
  return {
    keys: entries.map(([k]) => k),
    workspace: await savedWorkspace(page),
    versions: entries
      .filter(([k]) => /^faden\.w\.[^.]+\.version\./.test(k))
      .map(([, v]) => v),
  };
}
/** The keys of what was stored before records, and the save id. */
const besideRecords = (keys: string[]) =>
  keys
    .filter(
      (k) => !k.startsWith("faden.") && !k.startsWith("margin.beforeRestore"),
    )
    .sort();
const BEFORE_RECORDS = [
  "margin.saveId.v1",
  "margin.workspace.v1",
  "margin.workspace.v1.beforeRecords",
];

test("each version is a record of its own: a reload keeps it, a failed write can be retried, and deleting a file drops it", async ({
  page,
}) => {
  test.slow();
  await start(page);
  // A backup from before history was stored apart: versions inline.
  const at = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  const doc = (id: string, title: string, revisions: object[]) => ({
    id,
    title,
    folder: "",
    markdown: `${title} now`,
    updated: at(0),
    revisions,
    comments: [],
    proposals: [],
    translations: {},
    chat: [],
  });
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "inline-history.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 1,
        docs: [
          doc("essay", "Essay", [
            { markdown: "Essay outline", at: at(20), name: "Outline" },
            { markdown: "Essay then", at: at(10) },
          ]),
          doc("notes", "Notes", [{ markdown: "Notes then", at: at(5) }]),
        ],
        folders: [],
        sources: [],
        settings: {
          context: "",
          style: "",
          instructions: "",
          language: "",
          openToLibrary: false,
          fontSize: 20,
        },
        activeId: "essay",
        chat: [],
      }),
    ),
  });
  await expect(writing(page)).toHaveText("Essay now");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  let saved = await stored(page);
  // Each version is a record of its own.
  expect(saved.versions.map((r: any) => r.doc).sort()).toEqual([
    "essay",
    "essay",
    "notes",
  ]);
  // The restore also kept one copy of the workspace it replaced, apart
  // from the history records (and, until it is marked kept, a pending
  // marker beside it).
  const copies = (keys: string[]) =>
    keys.filter((k) => k.startsWith("margin.beforeRestore.v1."));
  expect(copies(saved.keys)).toHaveLength(1);
  expect(besideRecords(saved.keys)).toEqual(BEFORE_RECORDS);

  // Typing saves the writing, not the history.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    (globalThis as any).__puts = [];
    (globalThis as any).__originalPut = put;
    IDBObjectStore.prototype.put = function (value: any, key?: any) {
      (globalThis as any).__puts.push(String(key));
      if (
        (globalThis as any).__failHistory &&
        /^faden\.w\.[^.]+\.version\./.test(key)
      )
        throw new DOMException("History failure fixture", "QuotaExceededError");
      return put.call(this, value, key);
    };
  });
  await writing(page).click();
  await page.keyboard.press(keys.documentEnd);
  // The first edit keeps the text before it as an autosaved version…
  await page.keyboard.type(", edited");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await expect
    .poll(() => page.evaluate(() => (globalThis as any).__puts))
    .toContainEqual(expect.stringMatching(/^faden\.w\.[^.]+\.version\./));
  // …and more typing within 30 seconds writes only the file's text and the
  // day's word count: not the id that guards the workspace.
  await page.evaluate(() => ((globalThis as any).__puts = []));
  await page.keyboard.type(" again");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  const puts: string[] = await page.evaluate(() => (globalThis as any).__puts);
  expect(
    [...new Set(puts)]
      .map((k) => k.replace(/^faden\.(w|u)\.[^.]+\./, "").split(".")[0])
      .sort(),
  ).toEqual(["body", "day"]);

  // A history write that fails shows "Not saved"; retrying writes it.
  await page.evaluate(() => ((globalThis as any).__failHistory = true));
  await openFromFileMenu(page, "Version history");
  await saveVersion(page, "Second draft");
  await expect(page.locator(".save-indicator")).toHaveText("Not saved");
  await page.evaluate(() => ((globalThis as any).__failHistory = false));
  await panel(page)
    .getByRole("button", { name: "Close version history" })
    .click();
  await page.getByRole("button", { name: "Retry save", exact: true }).click();
  await expect(page.locator(".save-indicator")).toHaveText("Saved");

  await page.reload();
  await expect(writing(page)).toHaveText("Essay now, edited again");
  await openFromFileMenu(page, "Version history");
  await expect(
    panel(page).getByText("Second draft", { exact: true }),
  ).toBeVisible();
  await expect(panel(page).getByText("Outline", { exact: true })).toBeVisible();

  // Deleting a file deletes its history; the other file keeps its own.
  await page
    .getByRole("button", { name: "File actions: Notes", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await expect
    .poll(async () => [
      ...new Set((await stored(page)).versions.map((r: any) => r.doc)),
    ])
    .toEqual(["essay"]);
  saved = await stored(page);
  expect(
    saved.workspace.docs[0].revisions.map((r: any) => r.name).filter(Boolean),
  ).toEqual(["Outline", "Second draft"]);
});

test("writing saved with history inline moves to records on load, and backups still include it", async ({
  page,
}) => {
  await start(page);
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  // What an earlier release saved: one key, versions inside each file, and
  // no records yet.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const at = new Date(Date.now() - 10 * 60_000).toISOString();
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("keyval", "readwrite");
          tx.objectStore("keyval").clear();
          tx.objectStore("keyval").put(
            {
              version: 1,
              id: "w",
              docs: [
                {
                  id: "essay",
                  title: "Essay",
                  folder: "",
                  markdown: "Essay now",
                  updated: at,
                  revisions: [
                    { id: "k", markdown: "Essay kept", at, name: "Kept" },
                  ],
                  comments: [],
                  proposals: [],
                  translations: {},
                  chat: [],
                },
              ],
              folders: [],
              sources: [],
              settings: {
                context: "",
                style: "",
                instructions: "",
                language: "",
                openToLibrary: false,
                fontSize: 20,
              },
              activeId: "essay",
              chat: [],
            },
            "margin.workspace.v1",
          );
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
  await expect(writing(page)).toHaveText("Essay now");
  const saved = await stored(page);
  expect(besideRecords(saved.keys)).toEqual(BEFORE_RECORDS);
  expect(saved.versions.map((r: any) => [r.doc, r.revision.name])).toEqual([
    ["essay", "Kept"],
  ]);
  await openFromFileMenu(page, "Version history");
  await expect(panel(page).getByText("Kept", { exact: true })).toBeVisible();

  const backup = JSON.parse(await backUp(page));
  expect(backup.docs[0].revisions).toEqual(
    saved.versions.map((r: any) => r.revision),
  );
});

test("an older tab never saves over another tab's workspace or its history", async ({
  page,
  context,
}) => {
  await start(page);
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 1,
        docs: [
          {
            id: "essay",
            title: "Essay",
            folder: "",
            markdown: "Essay now",
            updated: at,
            revisions: [{ markdown: "Essay outline", at, name: "Outline" }],
            comments: [],
            proposals: [],
            translations: {},
            chat: [],
          },
        ],
        folders: [],
        sources: [],
        settings: {
          context: "",
          style: "",
          instructions: "",
          language: "",
          openToLibrary: false,
          fontSize: 20,
        },
        activeId: "essay",
        chat: [],
      }),
    ),
  });
  // The restore applies once its in-app copy is saved; then its own save.
  await expect(writing(page)).toHaveText("Essay now");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  const other = await context.newPage();
  await start(other);
  await expect(writing(other)).toHaveText("Essay now");
  // This tab saves a version: a new record replaces the one both tabs had.
  await openFromFileMenu(page, "Version history");
  await saveVersion(page, "From the first tab");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.close();
  // The other tab, still on the earlier workspace, can't save over it…
  await writing(other).fill("Written in the other tab");
  await expect(other.locator(".save-indicator")).toHaveText("Not saved");
  await expect(other.getByRole("alert")).toContainText(
    "newer writing was saved in another tab or window",
  );
  await other.close();
  // …and what the first tab saved opens with all its history.
  const reopened = await context.newPage();
  await start(reopened);
  await expect(writing(reopened)).toHaveText("Essay now");
  await openFromFileMenu(reopened, "Version history");
  await expect(
    panel(reopened).getByText("Outline", { exact: true }),
  ).toBeVisible();
  await expect(
    panel(reopened).getByText("From the first tab", { exact: true }),
  ).toBeVisible();
});

test("restoring a recovery copy that lacks some history asks first", async ({
  page,
}) => {
  await start(page);
  await writing(page).fill("Current writing");
  await expect
    .poll(async () => (await stored(page)).workspace?.docs[0].markdown)
    .toBe("Current writing");
  const file = {
    name: "margin-recovery.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 1,
        docs: [
          {
            id: "essay",
            title: "Essay",
            folder: "",
            markdown: "Recovered writing",
            updated: new Date().toISOString(),
            historyRef: "0f64cc81-9b3d-481f-816a-5ad3b8cb2b12",
            comments: [],
            proposals: [],
            translations: {},
            chat: [],
          },
        ],
        unreadableHistory: [
          {
            docId: "essay",
            title: "Essay",
            ref: "0f64cc81-9b3d-481f-816a-5ad3b8cb2b12",
            problem: "missing",
          },
        ],
        folders: [],
        sources: [],
        settings: {
          context: "",
          style: "",
          instructions: "",
          language: "",
          openToLibrary: false,
          fontSize: 20,
        },
        activeId: "essay",
        chat: [],
      }),
    ),
  };
  const messages: string[] = [];
  page.once("dialog", (dialog) => {
    messages.push(dialog.message());
    dialog.dismiss();
  });
  await page.locator('input[accept=".json"]').setInputFiles(file);
  await expect.poll(() => messages.length).toBe(1);
  expect(messages[0]).toContain("“Essay”");
  await expect(writing(page)).toHaveText("Current writing");
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator('input[accept=".json"]').setInputFiles(file);
  await expect(writing(page)).toHaveText("Recovered writing");
  await expect
    .poll(async () => (await stored(page)).workspace.docs[0].markdown)
    .toBe("Recovered writing");
  const saved = await stored(page);
  expect(saved.workspace.docs[0].historyRef).toBeUndefined();
  expect(saved.workspace.unreadableHistory).toBeUndefined();
});

test("when saved history is missing, the recovery screen can restore a backup", async ({
  page,
}) => {
  await start(page);
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  // Writing stored as before records, naming a history record that isn't
  // there: it can't be moved, and opens on the recovery screen as before.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("keyval", "readwrite");
          const store = tx.objectStore("keyval");
          store.delete(IDBKeyRange.bound("faden.", "faden.\uffff"));
          const get = store.get("margin.workspace.v1.beforeRecords");
          get.onsuccess = () => {
            const w = get.result;
            w.docs[0].historyRef = "0f64cc81-9b3d-481f-816a-5ad3b8cb2b12";
            store.put(w, "margin.workspace.v1");
          };
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("is missing");
  const backup = {
    version: 1,
    docs: [
      {
        id: "essay",
        title: "Essay",
        folder: "",
        markdown: "From the backup",
        updated: new Date().toISOString(),
        revisions: [
          {
            id: "k",
            markdown: "Kept text",
            at: new Date().toISOString(),
            name: "Kept",
          },
        ],
        comments: [],
        proposals: [],
        translations: {},
        chat: [],
      },
    ],
    folders: [],
    sources: [],
    settings: {
      context: "",
      style: "",
      instructions: "",
      language: "",
      openToLibrary: false,
      fontSize: 20,
    },
    activeId: "essay",
    chat: [],
  };
  // What was saved is downloaded first, with the history that can be read.
  const pending = page.waitForEvent("download");
  await page.locator('input[accept=".json"]').setInputFiles({
    // A backup made before the rename, under the old name, still restores.
    name: "margin-workspace.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  const saved = await pending;
  expect(saved.suggestedFilename()).toBe("faden-before-restore.json");
  const stream = await saved.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const before = JSON.parse(Buffer.concat(chunks).toString());
  expect(before.unreadableHistory[0].title).toBeTruthy();
  await expect(writing(page)).toHaveText("From the backup");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.reload();
  await expect(writing(page)).toHaveText("From the backup");
  await openFromFileMenu(page, "Version history");
  await expect(panel(page).getByText("Kept", { exact: true })).toBeVisible();
});

for (const { width, height } of [
  { width: 390, height: 664 },
  { width: 360, height: 640 },
]) {
  test(`on a ${width}px phone the version forms keep their buttons inside the panel`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await start(page);
    const daysAgo = (days: number) =>
      new Date(Date.now() - days * 86_400_000).toISOString();
    await restoreBackup(page, "Today's text", [
      { markdown: "An outline", at: daysAgo(45), name: "Old outline" },
    ]);
    await openFromFileMenu(page, "Version history");
    // Each button is inside the panel's box and the panel inside the screen.
    const inside = async (names: string[]) => {
      const box = (await panel(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      for (const name of names) {
        const button = panel(page).getByRole("button", { name, exact: true });
        await button.scrollIntoViewIfNeeded();
        const b = (await button.boundingBox())!;
        expect(b.x).toBeGreaterThanOrEqual(box.x);
        expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width);
        expect(b.y).toBeGreaterThanOrEqual(box.y);
        expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height);
      }
    };
    const actions = panel(page).getByRole("button", {
      name: "Version actions: Old outline",
    });

    await panel(page).getByRole("button", { name: "Save version…" }).click();
    await inside(["Cancel", "Save version"]);
    await panel(page).getByRole("button", { name: "Cancel" }).click();

    await actions.click();
    await page.getByRole("menuitem", { name: "Rename…" }).click();
    await inside(["Cancel", "Save"]);
    await panel(page).getByRole("button", { name: "Cancel" }).click();

    await actions.click();
    await page.getByRole("menuitem", { name: "Remove name" }).click();
    await inside(["Keep it", "Delete version"]);
    await panel(page).getByRole("button", { name: "Keep it" }).click();

    // While a version is open the panel is shorter; naming the current text
    // from there must still fit the form, without scrolling to its buttons.
    await panel(page).getByText("Old outline").click();
    await expect(
      page.getByRole("region", { name: "Version preview" }),
    ).toBeVisible();
    await panel(page)
      .getByRole("button", { name: "Save current text as a version…" })
      .click();
    const box = (await panel(page).boundingBox())!;
    for (const name of ["Cancel", "Save version"]) {
      const b = (await panel(page)
        .getByRole("button", { name, exact: true })
        .boundingBox())!;
      expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height);
    }
    await inside(["Cancel", "Save version"]);
  });
}

// In focus mode the exit button sits at the top right. Find, version history
// and the preview banner start below it, so it stays in view and clickable.
async function expectExitFocusClear(page: Page, cards: string[]) {
  const exit = page.getByRole("button", { name: /Exit focus/ });
  await expect(exit).toBeVisible();
  // Cards slide in; measure once they have settled.
  await animationsDone(page);
  const layout = await page.evaluate((selectors) => {
    const button = document.querySelector(".exit-focus")!;
    const box = button.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2,
    );
    return {
      onTop: !!hit && button.contains(hit),
      exitBottom: box.bottom,
      cardTops: selectors.map((selector) => ({
        selector,
        top: document.querySelector(selector)?.getBoundingClientRect().top,
      })),
    };
  }, cards);
  expect(layout.onTop).toBe(true);
  for (const card of layout.cardTops) {
    expect(card.top, card.selector).toBeDefined();
    expect(card.top!, card.selector).toBeGreaterThanOrEqual(layout.exitBottom);
  }
  await exit.click();
  await expect(exit).toHaveCount(0);
}

test("in focus mode, find and version history start below the exit button", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await start(page);
  await writing(page).fill("A quiet paragraph.");
  await openFromFileMenu(page, "Version history");
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expectExitFocusClear(page, [".history-panel"]);

  await page.keyboard.press("ControlOrMeta+Shift+f");
  await writing(page).click();
  await page.keyboard.press(await replaceKeys(page));
  await expect(
    page.getByRole("textbox", { name: "Find in document" }),
  ).toBeFocused();
  await expectExitFocusClear(page, [".document-find", ".history-panel"]);
});

test("on a phone in focus mode, find and the preview banner start below the exit button", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await start(page);
  await writing(page).fill("First words.");
  await openFromFileMenu(page, "Version history");
  await saveVersion(page, "Draft one");
  await writing(page).fill("Second words.");
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await panel(page)
    .getByRole("button", { name: /^Draft one/ })
    .click();
  await expect(
    page.getByRole("region", { name: "Version preview" }),
  ).toBeVisible();
  await expectExitFocusClear(page, [".version-banner"]);

  await page.getByRole("button", { name: "Back to current" }).click();
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await writing(page).click();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(
    page.getByRole("textbox", { name: "Find in document" }),
  ).toBeFocused();
  await expectExitFocusClear(page, [".document-find"]);
});

// Esc leaves focus mode first and keeps every panel open; later presses
// close the panels as they do outside focus mode.
const focusMode = (page: Page) => page.locator(".app.focus-mode");
const findField = (page: Page) =>
  page.getByRole("textbox", { name: "Find in document" });

for (const source of [false, true])
  for (const from of ["text", "find field"] as const)
    test(`Esc leaves focus mode before closing find and history (${source ? "Markdown source" : "visual editor"}, from the ${from})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await start(page);
      await writing(page).fill("A quiet paragraph.");
      if (source) await switchSource(page);
      await openFromFileMenu(page, "Version history");
      await expect(panel(page)).toBeVisible();
      const text = source ? page.locator(".cm-content") : writing(page);
      await text.click();
      await page.keyboard.press("ControlOrMeta+f");
      await expect(findField(page)).toBeFocused();
      await page.keyboard.press("ControlOrMeta+Shift+f");
      await expect(focusMode(page)).toHaveCount(1);
      if (from === "text") await text.click();
      else await findField(page).click();

      await page.keyboard.press("Escape");
      await expect(focusMode(page)).toHaveCount(0);
      await expect(findField(page)).toBeVisible();
      await expect(panel(page)).toBeVisible();

      await page.keyboard.press("Escape");
      await expect(findField(page)).toHaveCount(0);
      await expect(panel(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(panel(page)).toHaveCount(0);
    });

test("Esc leaves focus mode before leaving a version preview", async ({
  page,
}) => {
  await start(page);
  await writing(page).fill("First words.");
  await openFromFileMenu(page, "Version history");
  await saveVersion(page, "Draft one");
  await writing(page).fill("Second words.");
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await panel(page)
    .getByRole("button", { name: /^Draft one/ })
    .click();
  const banner = page.getByRole("region", { name: "Version preview" });
  await expect(banner).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(focusMode(page)).toHaveCount(0);
  await expect(banner).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(banner).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
});

test("in focus mode, Esc in a menu or the version form closes only that", async ({
  page,
}) => {
  await start(page);
  await writing(page).fill("First words.");
  await openFromFileMenu(page, "Version history");
  await saveVersion(page, "Draft one");
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(focusMode(page)).toHaveCount(1);

  await panel(page)
    .getByRole("button", { name: "Version actions: Draft one" })
    .click();
  const menu = page.locator(
    '[data-slot="dropdown-menu-content"][data-state="open"]',
  );
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  // Gone, not only closing: as it goes, it hands focus back to its button.
  await expect(page.locator('[data-slot="dropdown-menu-content"]')).toHaveCount(
    0,
  );
  await expect(focusMode(page)).toHaveCount(1);

  await panel(page).getByRole("button", { name: "Save version…" }).click();
  await expect(
    page.getByRole("textbox", { name: "Version title" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("textbox", { name: "Version title" }),
  ).toHaveCount(0);
  await expect(focusMode(page)).toHaveCount(1);

  await page.keyboard.press("Escape");
  await expect(focusMode(page)).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
});

// Closing a panel puts the focus back in the text. That once waited for the
// page's next frame, which a busy page paints late, so it is held back here
// until the writer has opened the next panel: what is typed must go there.
for (const { name, open, focused } of [
  {
    name: "version history",
    open: "ControlOrMeta+Alt+Shift+KeyH",
    focused: (page: Page) =>
      page.getByRole("heading", { name: "Version history" }),
  },
  {
    name: "find",
    open: "ControlOrMeta+f",
    focused: (page: Page) =>
      page.getByRole("textbox", { name: "Find in document" }),
  },
])
  test(`reopened before the page's next frame, ${name} keeps the focus`, async ({
    page,
  }) => {
    await start(page);
    await writing(page).fill("First words.");
    await page.keyboard.press(open);
    await expect(focused(page)).toBeFocused();
    const release = await holdFrames(page);
    await page.keyboard.press("Escape");
    await page.keyboard.press(open);
    await expect(focused(page)).toBeFocused();
    await release();
    await settle(page);
    await expect(focused(page)).toBeFocused();
    await page.keyboard.type("Lost");
    await expect(writing(page)).toHaveText("First words.");
  });

test("Export closed over a version preview focuses the preview", async ({
  page,
}) => {
  await start(page);
  await writing(page).fill("First words.");
  await openFromFileMenu(page, "Version history");
  await panel(page).getByRole("button", { name: "Save version…" }).click();
  await page.getByRole("textbox", { name: "Version title" }).fill("First");
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await panel(page).getByRole("button", { name: /First/ }).first().click();
  const heading = page.locator(".version-banner-title");
  await expect(heading).toBeFocused();
  await openFromFileMenu(page, "Export…");
  const dialog = page.getByRole("dialog", { name: "Export" });
  await expect(dialog.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(heading).toBeFocused();
  await page.keyboard.type("Lost");
  await settle(page);
  await expect(heading).toBeFocused();
  // Back in the current text, nothing was added.
  await page.keyboard.press("Escape");
  await expect(heading).toHaveCount(0);
  await expect(writing(page)).toHaveText("First words.");
});

test("in the new look, version history has a square switch, a quiet save button and a label over the list, and find's toggles share one fill", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?flags=stone");
  await expect(writing(page)).toBeVisible();
  await page
    .getByRole("button", { name: /^Version history/ })
    .first()
    .click();
  const history = panel(page);
  await expect(history).toBeVisible();
  await expect(history.locator(".history-header")).toHaveCSS("height", "44px");
  const show = history.getByRole("switch", { name: "Show changes" });
  await expect(show).toHaveCSS("border-radius", "2px");
  await expect(show).toHaveCSS("width", "28px");
  // On or off, the thumb rests 2px inside the track's edge: the gaps
  // left and right of it, once it has slid.
  const gaps = () =>
    show.evaluate((track) => {
      const outer = track.getBoundingClientRect();
      const inner = track.firstElementChild!.getBoundingClientRect();
      return [
        Math.round(inner.left - outer.left),
        Math.round(outer.right - inner.right),
      ];
    });
  await expect.poll(gaps).toEqual([2, 14]);
  await show.click();
  await expect(show).toHaveAttribute("aria-checked", "true");
  await expect.poll(gaps).toEqual([14, 2]);
  await show.click();
  await expect(show).toHaveAttribute("aria-checked", "false");
  await expect.poll(gaps).toEqual([2, 14]);
  // The label is only for the eye: the list's own name says it already.
  await expect(history.locator(".history-label")).toHaveText("Versions");
  await expect(history.locator(".history-label")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  const save = history.getByRole("button", {
    name: "Save version",
    exact: true,
  });
  await expect(save).toHaveCSS("border-top-width", "0px");
  await expect(save).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  // The version shown has the on fill and an ink marker.
  const current = history.locator(".history-row.selected");
  const look = await current.evaluate((row) => {
    const token = (name: string) => {
      const el = document.createElement("i");
      el.style.background = `var(${name})`;
      row.append(el);
      const color = getComputedStyle(el).backgroundColor;
      el.remove();
      return color;
    };
    return {
      row: getComputedStyle(row).backgroundColor === token("--toggle-on"),
      marker:
        getComputedStyle(row, "::before").backgroundColor ===
        token("--foreground"),
    };
  });
  expect(look).toEqual({ row: true, marker: true });

  await writing(page).click();
  await page.keyboard.press("ControlOrMeta+f");
  const find = page.getByRole("form", { name: "Find and replace" });
  const matchCase = find.getByRole("button", { name: "Match case" });
  await matchCase.click();
  await expect(matchCase).toHaveAttribute("aria-pressed", "true");
  // Off the button, so the fill is the on state's, not the hover's.
  await page.mouse.move(0, 0);
  const on = await matchCase.evaluate((button) => {
    const el = document.createElement("i");
    el.style.background = "var(--toggle-on)";
    button.append(el);
    const color = getComputedStyle(el).backgroundColor;
    el.remove();
    return color;
  });
  await expect(matchCase).toHaveCSS("background-color", on);
  // The find field's line runs the full row, under the count and the
  // arrows too; the field itself has none.
  const row = find.locator(".find-row").first();
  await expect(row).toHaveCSS("border-bottom-width", "1px");
  await expect(
    find.getByRole("textbox", { name: "Find in document" }),
  ).toHaveCSS("border-bottom-width", "0px");
  const under = await row.evaluate((r) => {
    const line = r.getBoundingClientRect();
    const count = r.querySelector(".find-status")!.getBoundingClientRect();
    const close = r
      .querySelector("[aria-label='Close find']")!
      .getBoundingClientRect();
    return count.left >= line.left && close.right <= line.right;
  });
  expect(under).toBe(true);

  // Phones keep today's panel, without the label.
  await page.setViewportSize({ width: 390, height: 740 });
  await expect(history.locator(".history-label")).toHaveCSS("display", "none");
});

test("without the new look, version history has no label over the list", async ({
  page,
}) => {
  await start(page);
  await openFromFileMenu(page, "Version history");
  await expect(panel(page).getByText("Current version")).toBeVisible();
  await expect(panel(page).locator(".history-label")).toHaveCount(0);
});

test("in the new look, a named version is edited, never unnamed; the preview banner lies on the sheet; and find rests while a version is shown", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/?flags=stone");
  await writing(page).fill("The first draft. The second line.");
  await page.keyboard.press("ControlOrMeta+f");
  const find = page.getByRole("form", { name: "Find and replace" });
  await expect(find).toBeVisible();
  // Replacing in all files leaves find open behind the dialog.
  await find
    .getByRole("button", { name: /^Replace/ })
    .last()
    .click();
  await find.getByRole("button", { name: "In all files", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Replace in all files" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Replace", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(find).toBeVisible();
  await find.getByRole("textbox", { name: "Find in document" }).fill("first");
  await find.getByRole("textbox", { name: "Replace with" }).fill("best");

  await page
    .getByRole("button", { name: /^Version history/ })
    .first()
    .click();
  const history = panel(page);
  await history
    .getByRole("button", { name: "Save version", exact: true })
    .click();
  await page.getByRole("textbox", { name: "Version title" }).fill("Plan");
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await history.getByRole("button", { name: "Version actions: Plan" }).click();
  const menu = page.getByRole("menu");
  await expect(
    menu.getByRole("menuitem", { name: "Edit", exact: true }),
  ).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /name/i })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // Viewing it: find stays in view but rests, its toggle says why, and
  // the shortcut does nothing.
  await history.locator(".history-row.named .history-row-main").click();
  const banner = page.getByRole("region", { name: "Version preview" });
  await expect(banner).toBeVisible();
  await expect(find).toBeVisible();
  await expect(find).toHaveAttribute("inert", "");
  const toggle = page
    .getByRole("complementary", { name: "Views" })
    .getByRole("button", { name: "Find", exact: true });
  await expect(toggle).toHaveAttribute("aria-disabled", "true");
  await toggle.hover();
  await expect(page.getByRole("tooltip")).toHaveText(
    "Find isn't available while viewing a version",
  );
  // A press does nothing (forced: the button says it can't be used).
  await toggle.click({ force: true });
  await expect(find).toBeVisible();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(find).toHaveAttribute("inert", "");
  // As wide as the sheet below it and in line with it, its close button
  // inside.
  const edges = await banner.evaluate((b) => {
    const box = b.getBoundingClientRect();
    const sheet = document
      .querySelector(".version-document")!
      .getBoundingClientRect();
    const close = b
      .querySelector("[aria-label='Back to current']")!
      .getBoundingClientRect();
    return {
      left: Math.round(box.left - sheet.left),
      right: Math.round(box.right - sheet.right),
      closeInside: close.right <= box.right,
    };
  });
  expect(edges).toEqual({ left: 0, right: 0, closeInside: true });

  // At phone width find still rests: Replace all can't change the hidden
  // text.
  await page.setViewportSize({ width: 390, height: 740 });
  await expect(find).toHaveAttribute("inert", "");
  await find
    .locator("button", { hasText: /^Replace all$/ })
    .click({ force: true });
  await page.setViewportSize({ width: 1280, height: 800 });

  // Leaving the preview wakes find again.
  await banner.getByRole("button", { name: "Back to current" }).click();
  await expect(banner).toBeHidden();
  await expect(find).not.toHaveAttribute("inert", "");
  await expect(writing(page)).toHaveText("The first draft. The second line.");
  await expect(toggle).not.toHaveAttribute("aria-disabled", "true");
});
