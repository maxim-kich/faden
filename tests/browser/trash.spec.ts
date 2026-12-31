import { test, expect, type Page } from "./test";
import { backUp, savedWorkspace } from "./helpers";

const DAY = 24 * 60 * 60 * 1000;
const chapter = {
  id: "chapter",
  title: "Chapter",
  folder: "Book",
  markdown: "The chapter as it is.",
  updated: "2026-12-02T10:00:00.000Z",
  comments: [
    {
      id: "c1",
      quote: "chapter",
      text: "Is it one?",
      author: "You",
      resolved: false,
      replies: [],
      created: "2026-12-02T10:00:00.000Z",
      updated: "2026-12-02T10:00:00.000Z",
      anchor: { text: "chapter", prefix: "The ", suffix: " as", offset: 4 },
    },
  ],
  proposals: [],
  translations: {},
  chat: [],
  revisions: [
    {
      id: "v1",
      markdown: "A draft.",
      at: "2026-12-01T10:00:00.000Z",
      name: "First draft",
    },
  ],
};

/** Puts the chapter in the writing, and `trashed` in the trash, before the app
 *  opens. */
async function start(page: Page, trashed: unknown[] = []) {
  await page.evaluate(
    async ([doc, trashed]) => {
      const open = (name: string, store: string) =>
        new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(name);
          request.onupgradeneeded = () =>
            request.result.createObjectStore(store);
          request.onerror = () => reject(request.error);
          request.onsuccess = () => resolve(request.result);
        });
      const stored = (tx: IDBTransaction) =>
        new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
        });
      const writing = await open("keyval-store", "keyval");
      const tx = writing.transaction("keyval", "readwrite");
      const store = tx.objectStore("keyval");
      const read = store.get("margin.workspace.v1");
      read.onsuccess = () =>
        store.put(
          {
            ...read.result,
            docs: [...read.result.docs, doc],
            folders: ["Book"],
          },
          "margin.workspace.v1",
        );
      await stored(tx);
      writing.close();
      if (!trashed.length) return;
      const trash = await open("faden-trash", "files");
      const add = trash.transaction("files", "readwrite");
      for (const entry of trashed as { id: string }[])
        add.objectStore("files").put(entry, entry.id);
      await stored(add);
      trash.close();
    },
    [chapter, trashed] as const,
  );
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
}
/** Asks to delete the chapter, from the file list, which a phone shows in a
 *  sheet. */
async function askToDelete(page: Page) {
  const actions = page.getByRole("button", {
    name: "File actions: Chapter",
    exact: true,
  });
  const show = page.getByRole("button", { name: "Show files", exact: true });
  await expect(actions.or(show).first()).toBeVisible();
  if (!(await actions.isVisible())) await show.click();
  await actions.click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  return page.getByRole("dialog", { name: "Move to Trash?" });
}
/** The trash's row in the file panel. */
const trashRow = (page: Page) => page.getByRole("button", { name: /^Trash/ });
/** Shows the file list, which a phone hides. */
async function showFiles(page: Page) {
  const hide = page.getByRole("button", { name: "Hide files", exact: true });
  const show = page.getByRole("button", { name: "Show files", exact: true });
  await expect(hide.or(show).first()).toBeVisible();
  if (!(await hide.isVisible())) await show.click();
  await expect(hide).toBeVisible();
}
async function openTrash(page: Page) {
  await showFiles(page);
  await trashRow(page).click();
  return page.getByRole("dialog", { name: "Trash", exact: true });
}
/** The ids in the trash's database. */
const trashedIds = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open("faden-trash");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const keys = open.result
            .transaction("files")
            .objectStore("files")
            .getAllKeys();
          keys.onsuccess = () => {
            open.result.close();
            resolve(keys.result.map(String).filter((key) => key !== "looked"));
          };
        };
      }),
  );
const savedChapter = async (page: Page) =>
  (await savedWorkspace(page)).docs.find((d: any) => d.id === "chapter");

for (const [where, size] of [
  ["", { width: 1280, height: 800 }],
  [" on a phone", { width: 375, height: 740 }],
] as const)
  test(`a deleted file is in the trash and comes back with its versions and comments${where}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await start(page);
    // An empty trash has no row.
    await showFiles(page);
    await expect(trashRow(page)).toHaveCount(0);
    const dialog = await askToDelete(page);
    await expect(dialog).toContainText("“Chapter” stays there for 30 days.");
    await dialog.getByRole("button", { name: "Move to Trash" }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => savedChapter(page)).toBeUndefined();
    await expect(trashRow(page)).toHaveAccessibleName("Trash, 1 file");
    // The row reaches from one side of the panel to the other.
    const panel = (await page
      .getByRole("complementary", { name: "Files" })
      .evaluate((e) => [
        e.getBoundingClientRect().left,
        e.getBoundingClientRect().left + e.clientWidth,
      ])) as [number, number];
    const wide = (await trashRow(page).boundingBox())!;
    expect(wide.x).toBeCloseTo(panel[0], 0);
    expect(wide.x + wide.width).toBeCloseTo(panel[1], 0);

    await page.reload();
    await expect(page.locator(".tiptap")).toBeVisible();
    const trash = await openTrash(page);
    await expect(trash).toContainText("The trash isn’t part of a backup.");
    const row = trash.getByRole("listitem");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Chapter");
    await expect(row).toContainText("Book");
    await expect(row).toContainText("30 days left");
    // Nothing is cut off or pushed out at the side.
    const button = row.getByRole("button", {
      name: "Delete now “Chapter”",
    });
    await button.scrollIntoViewIfNeeded();
    const box = (await button.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    await row.getByRole("button", { name: "Bring back" }).click();
    // Its row says where it is, until the window closes.
    await expect(row.getByRole("status")).toHaveText("Back in “Book”");
    await expect(
      row.getByRole("button", { name: "Open “Chapter”" }),
    ).toBeFocused();
    await expect(row.getByRole("button")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(trash).toHaveCount(0);
    // Then the trash's row is gone, and the focus is on a file.
    await expect(trashRow(page)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Untitled", exact: true }),
    ).toBeFocused();

    await page.reload();
    await expect(page.locator(".tiptap")).toBeVisible();
    const { folder, markdown, revisions, comments } = await savedChapter(page);
    expect({ folder, markdown }).toEqual({
      folder: "Book",
      markdown: "The chapter as it is.",
    });
    expect(revisions).toMatchObject([
      { name: "First draft", markdown: "A draft." },
    ]);
    expect(comments).toMatchObject([{ id: "c1", text: "Is it one?" }]);
    // And the trash has let go of it.
    expect(await trashedIds(page)).toEqual([]);
  });

test("without room in the trash, Faden says so and asks before deleting for good", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === "faden-trash")
        throw new DOMException("Full.", "QuotaExceededError");
      return put.apply(this, args);
    };
  });
  await start(page);
  await (
    await askToDelete(page)
  )
    .getByRole("button", { name: "Move to Trash" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Delete for good?" });
  await expect(dialog.getByRole("alert")).toHaveText(
    "There is no room for “Chapter” in Trash. Its text and version history can’t be brought back.",
  );
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  expect(await savedChapter(page)).toBeTruthy();
  await dialog.getByRole("button", { name: "Delete for good" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => savedChapter(page)).toBeUndefined();
});

test("a file goes from the trash after 30 days, or at once with Delete now", async ({
  page,
}) => {
  const entry = (id: string, title: string, days: number) => ({
    version: 1,
    id,
    deletedAt: Date.now() - days * DAY,
    doc: { ...chapter, id: `doc-${id}`, title },
  });
  await start(page, [
    entry("old", "Too old", 38),
    entry("last", "Last day", 29.5),
    // Its very text is still in the writing, as after a crash.
    { ...entry("here", "Chapter", 1), doc: chapter },
  ]);
  await expect.poll(() => trashedIds(page)).toEqual(["here", "last"]);

  const trash = await openTrash(page);
  await expect(trash.getByRole("listitem")).toHaveCount(1);
  await expect(trash.getByRole("listitem")).toContainText("Last day");
  await expect(trash.getByRole("listitem")).toContainText("1 day left");
  const now = trash.getByRole("button", { name: "Delete now “Last day”" });
  const cancel = trash.getByRole("button", { name: "Cancel" });
  // Pressed twice, by mouse or by keyboard, it deletes nothing.
  await now.dblclick();
  await expect(now).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(cancel).toBeFocused();
  await expect(trash).toContainText(
    "Delete for good? It can’t be brought back.",
  );
  await page.keyboard.press("Enter");
  await expect(now).toBeFocused();
  // Escape takes back the question, and only then closes the window.
  await now.click();
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(now).toBeFocused();
  expect(await trashedIds(page)).toEqual(["here", "last"]);
  await now.click();
  await trash
    .getByRole("button", { name: "Delete “Last day” for good" })
    .click();
  await expect(trash).toContainText("The trash is empty.");
  await expect(trash).toBeFocused();
  await expect(trash.getByRole("listitem")).toHaveCount(0);
  expect(await trashedIds(page)).toEqual(["here"]);
});

test("what sync keeps of a file deleted for good is no file to anybody", async ({
  page,
}) => {
  // As core/trashTrace.ts leaves it, also from long ago.
  const trace = (id: string, days: number) => ({
    version: 1,
    id,
    deletedAt: Date.now() - days * DAY,
    gone: { id: `gone-${id}`, updated: "2026-12-02T10:00:00.000Z" },
  });
  const traces = [trace("new", 1), trace("old", 400)];
  const other = { ...chapter, id: "other", title: "Other" };
  const deletedAt = Date.now() - DAY;
  const kept = { version: 1, id: "real", deletedAt, doc: other };
  await start(page, [...traces, kept]);
  // Not counted, not listed, and in the way of nothing.
  await showFiles(page);
  await expect(trashRow(page)).toHaveAccessibleName("Trash, 1 file");
  const trash = await openTrash(page);
  await expect(trash.getByRole("listitem")).toHaveCount(1);
  await trash.getByRole("button", { name: "Bring back “Other”" }).click();
  await expect(trash.getByRole("status")).toHaveText("Back in “Book”");
  await page.keyboard.press("Escape");
  await expect(trashRow(page)).toHaveCount(0);
  const titles = async () =>
    (await savedWorkspace(page)).docs.map((d: any) => d.title).sort();
  await expect.poll(titles).toEqual(["Chapter", "Other", "Untitled"]);
  // In no backup, and still there after one is restored.
  const backup = await backUp(page);
  expect(backup).toContain("Other");
  expect(backup).not.toContain("gone");
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  await expect(page.getByText("Backup restored.")).toBeVisible();
  // The next start, which empties what is over 30 days old.
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await showFiles(page);
  await expect(trashRow(page)).toHaveCount(0);
  await expect.poll(titles).toEqual(["Chapter", "Other", "Untitled"]);
  // A file deleted now stands alone in the list.
  const dialog = await askToDelete(page);
  await dialog.getByRole("button", { name: "Move to Trash" }).click();
  await expect(trashRow(page)).toHaveAccessibleName("Trash, 1 file");
  const ids = await trashedIds(page);
  expect(ids).toHaveLength(3);
  expect(ids).toEqual(expect.arrayContaining(["new", "old"]));
});

for (const [where, size] of [
  ["", { width: 1280, height: 800 }],
  [" on a phone", { width: 375, height: 740 }],
] as const)
  test(`another tab shows what is deleted, brought back and deleted now here${where}`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize(size);
    await start(page);
    const other = await context.newPage();
    await other.setViewportSize(size);
    await other.goto("/");
    await expect(other.locator(".tiptap")).toBeVisible();
    await showFiles(other);
    const file = (of: Page) =>
      of.locator(".tree-name", { hasText: /^Chapter$/ });
    const remove = async () => {
      await (
        await askToDelete(page)
      )
        .getByRole("button", { name: "Move to Trash" })
        .click();
      await expect(trashRow(page)).toHaveAccessibleName("Trash, 1 file");
    };

    // Deleted here: gone there, and in the trash there, once.
    await expect(file(other)).toHaveCount(1);
    await remove();
    await expect(trashRow(other)).toHaveAccessibleName("Trash, 1 file");
    await expect(file(other)).toHaveCount(0);

    // Brought back here, while the trash is open there.
    const there = await openTrash(other);
    await expect(there.getByRole("listitem")).toHaveCount(1);
    const here = await openTrash(page);
    await here.getByRole("button", { name: "Bring back" }).click();
    await expect(here.getByRole("status")).toHaveText("Back in “Book”");
    await expect(there).toContainText("The trash is empty.");
    await expect(file(other)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(here).toHaveCount(0);

    // Deleted again here: the open trash there lists it.
    await remove();
    await expect(there.getByRole("listitem")).toHaveCount(1);
    await expect(file(other)).toHaveCount(0);

    // A save there never puts the file back, nor takes it from the trash.
    await other.keyboard.press("Escape");
    await expect(there).toHaveCount(0);
    if (size.width < 760) await other.keyboard.press("Escape");
    await other.locator(".tiptap").click();
    await other.keyboard.type("Typed in the other tab.");
    await expect
      .poll(async () => JSON.stringify(await savedWorkspace(other)))
      .toContain("Typed in the other tab.");
    expect(await savedChapter(other)).toBeUndefined();
    expect(await trashedIds(other)).toHaveLength(1);
    await expect(page.locator(".tiptap")).toContainText(
      "Typed in the other tab.",
    );

    // Brought back there: here too, and a save here keeps it.
    await (
      await openTrash(other)
    )
      .getByRole("button", { name: "Bring back" })
      .click();
    await expect(file(page)).toHaveCount(1);
    await expect(trashRow(page)).toHaveCount(0);
    await other.keyboard.press("Escape");
    if (size.width < 760) await page.keyboard.press("Escape");
    await page.locator(".tiptap").click();
    await page.keyboard.type("Typed here.");
    await expect
      .poll(async () => JSON.stringify(await savedWorkspace(page)))
      .toContain("Typed here.");
    expect((await savedChapter(page)).markdown).toBe("The chapter as it is.");
    expect(await trashedIds(page)).toEqual([]);

    // Deleted for good here: gone from the trash there.
    await remove();
    await expect(trashRow(other)).toHaveAccessibleName("Trash, 1 file");
    await (
      await openTrash(page)
    )
      .getByRole("button", { name: "Delete now" })
      .click();
    await page
      .getByRole("button", { name: "Delete “Chapter” for good" })
      .click();
    await expect(trashRow(other)).toHaveCount(0);
    await expect(file(other)).toHaveCount(0);
    for (const of of [page, other])
      await expect(of.getByRole("alert")).toHaveCount(0);
  });

test("a trash that can't be read keeps its row, and says so", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name, ...args) {
      if (name === "faden-trash") throw new DOMException("No.", "UnknownError");
      return open.call(this, name, ...args);
    };
  });
  await start(page);
  const trash = await openTrash(page);
  await expect(trash).toContainText("The trash can’t be opened.");
  await page.keyboard.press("Escape");
  await expect(trash).toHaveCount(0);
  // Deleting says so too, and asks.
  await (
    await askToDelete(page)
  )
    .getByRole("button", { name: "Move to Trash" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Delete for good?" });
  await expect(dialog.getByRole("alert")).toHaveText(
    "Trash can’t be opened, so “Chapter” can’t be kept there. Its text and version history can’t be brought back.",
  );
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await savedChapter(page)).toBeTruthy();
});

test("the closed file panel's list ends with the trash while there is something in it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await start(page, [
    {
      version: 1,
      id: "one",
      deletedAt: Date.now() - DAY,
      doc: { ...chapter, id: "gone", title: "Gone" },
    },
  ]);
  for (let i = 0; i < 9; i++) {
    await page.getByRole("button", { name: "New file", exact: true }).click();
    await page.getByRole("textbox", { name: "File name" }).fill(`File ${i}`);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await page.getByRole("button", { name: "Hide files", exact: true }).click();
  const browse = page.getByRole("button", { name: /^Browse files/ });
  await expect(browse).toBeVisible();
  await expect(trashRow(page)).toHaveCount(0);
  await browse.hover();
  // In view at the end of a list too long for the window.
  const list = page.getByRole("dialog", { name: "Files" });
  const row = list.getByRole("button", { name: "Trash, 1 file" });
  await expect(row).toBeInViewport({ ratio: 1 });
  await list.evaluate((el) => el.scrollTo(0, 0));
  await expect(row).toBeInViewport({ ratio: 1 });
  await row.click();
  const trash = page.getByRole("dialog", { name: "Trash", exact: true });
  await expect(list).toHaveCount(0);
  await trash.getByRole("button", { name: "Bring back" }).click();
  await expect(trash.getByRole("button", { name: "Open" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trash).toHaveCount(0);
  await expect(browse).toBeFocused();
  await browse.hover();
  await expect(list).toBeVisible();
  await expect(trashRow(page)).toHaveCount(0);
});

for (const [where, size] of [
  ["", { width: 1280, height: 800 }],
  [" on a phone", { width: 375, height: 740 }],
] as const)
  test(`a file whose folder is gone comes back at the top level, and opens from there${where}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const entry = (
      id: string,
      title: string,
      folder: string,
      days: number,
    ) => ({
      version: 1,
      id,
      deletedAt: Date.now() - days * DAY,
      doc: {
        ...chapter,
        id: `doc-${id}`,
        title,
        folder,
        markdown: `${title}.`,
      },
    });
    await start(page, [
      entry("a", "First", "Book", 1),
      entry("b", "Second", "Research", 2),
      entry("c", "Third", "", 3),
    ]);
    const trash = await openTrash(page);
    const rows = trash.getByRole("listitem");
    await rows.nth(1).getByRole("button", { name: "Bring back" }).dblclick();
    await expect(rows.nth(1).getByRole("status")).toHaveText(
      "Back at the top level, as its folder “Research” is gone",
    );
    // Nothing moved, and another one can follow.
    await expect(rows).toHaveCount(3);
    await rows.nth(2).getByRole("button", { name: "Bring back" }).click();
    await expect(rows.nth(2).getByRole("status")).toHaveText(
      "Back at the top level",
    );
    await expect(trash.getByRole("alert")).toHaveCount(0);
    await rows.nth(1).getByRole("button", { name: "Open “Second”" }).click();
    await expect(trash).toHaveCount(0);
    const text = page.locator(".tiptap");
    await expect(text).toHaveText("Second.");
    await expect(text).toBeFocused();
    // A phone's file list has slid away.
    if (size.width < 760)
      await expect(
        page.getByRole("button", { name: "Hide files", exact: true }),
      ).toHaveCount(0);
    // Opened again, the trash lists only what is in it.
    await openTrash(page);
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("First");
    const { docs } = await savedWorkspace(page);
    expect(docs.filter((d: any) => d.title === "Second")).toHaveLength(1);
  });

test("a clock that was wrong as a file was deleted doesn't remove it once it is right", async ({
  page,
}) => {
  await start(page);
  // The laptop's clock is a month and a half behind as the file is deleted.
  const now = Date.now();
  await page.clock.setFixedTime(now - 45 * DAY);
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  await (
    await askToDelete(page)
  )
    .getByRole("button", { name: "Move to Trash" })
    .click();
  await expect(trashRow(page)).toHaveAccessibleName("Trash, 1 file");
  await expect.poll(() => savedChapter(page)).toBeUndefined();
  await page.clock.setFixedTime(now);
  for (let starts = 0; starts < 2; starts++) {
    await page.reload();
    await expect(page.locator(".tiptap")).toBeVisible();
    await expect(trashRow(page)).toHaveAccessibleName("Trash, 1 file");
    expect(await trashedIds(page)).toHaveLength(1);
  }
});
