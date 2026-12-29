import { test as fromNothing } from "@playwright/test";
import { test, expect, type Page } from "./test";
import {
  button,
  folderName,
  importNovel,
  importScroll,
  stored,
  switchScroll,
} from "./novel";
import {
  backUp,
  keepSavesQuiet,
  keys,
  savedWorkspace,
  switchSource,
  waitForSave,
} from "./helpers";

const writing = (page: Page) =>
  page.getByRole("textbox", { name: "Document text" });
const status = (page: Page) => page.locator(".save-indicator");

async function start(page: Page) {
  await page.goto("/");
  await expect(writing(page)).toBeVisible();
}
async function add(page: Page, text: string) {
  await writing(page).click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.insertText(text);
}
/** Changes the text size in Settings, then closes Settings. */
async function changeTextSize(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("tab", { name: "Appearance", exact: true }).click();
  await dialog.getByRole("slider", { name: "Text size" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}
/** What is saved under a key. */
const savedValue = (page: Page, key: string) =>
  page.evaluate(
    (key) =>
      new Promise<any>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const request = open.result
            .transaction("keyval", "readonly")
            .objectStore("keyval")
            .get(key);
          request.onsuccess = () => {
            open.result.close();
            resolve(request.result);
          };
        };
      }),
    key,
  );
/** The text of the first file as saved. */
const savedText = async (page: Page) =>
  (await savedWorkspace(page)).docs[0].markdown as string;

const alert = (page: Page) => page.getByRole("alert");
/** Puts a value under the save id's key, or removes it. */
const setSaveId = (page: Page, value: unknown) =>
  page.evaluate(
    (value) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("keyval", "readwrite");
          const store = tx.objectStore("keyval");
          if (value === undefined) store.delete("margin.saveId.v1");
          else store.put(value, "margin.saveId.v1");
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
    value,
  );

test("an older tab never saves over writing another tab saved, and keeps its own", async ({
  page,
  context,
}) => {
  await keepSavesQuiet(context);
  await start(page);
  const other = await context.newPage();
  await start(other);
  await add(other, "Written in the other tab.");
  await waitForSave(other);
  await other.close();

  // This tab still shows the empty file. Its setting change writes no
  // text, and saves; its typing isn't saved over the other tab's
  // writing, and stays open here.
  await expect(writing(page)).toHaveText("");
  await changeTextSize(page);
  await waitForSave(page);
  await expect(alert(page)).toHaveCount(0);
  await add(page, "Typed in the older tab.");
  await expect(alert(page)).toContainText(
    "newer writing was saved in another tab or window",
  );
  await expect(status(page)).toHaveText("Not saved");
  await expect(writing(page)).toHaveText("Typed in the older tab.");
  expect(await savedText(page)).toBe("Written in the other tab.");
  await expect(
    alert(page).getByRole("button", { name: "Storage and backup" }),
  ).toBeVisible();
  // The backup it offers holds what was typed here.
  expect(JSON.parse(await backUp(page)).docs[0].markdown).toBe(
    "Typed in the older tab.",
  );
  expect(await savedText(page)).toBe("Written in the other tab.");

  const reopened = await context.newPage();
  await start(reopened);
  await expect(writing(reopened)).toHaveText("Written in the other tab.");
});

test("a second tab that only opens the writing doesn't stop the first from saving, and takes over what it saved on focus or on being shown", async ({
  page,
  context,
}) => {
  await keepSavesQuiet(context);
  await start(page);
  const other = await context.newPage();
  await start(other);
  await waitForSave(other);

  await add(page, "Written in the first tab.");
  await waitForSave(page);
  expect(await savedText(page)).toBe("Written in the first tab.");
  await expect(alert(page)).toHaveCount(0);

  // Back in the other tab, which has nothing unsaved.
  await other.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(writing(other)).toHaveText("Written in the first tab.");

  // Written in the first tab again. The other tab is shown again, as when
  // the writer switches back to it, without a focus event of its own.
  await add(page, " More.");
  await waitForSave(page);
  await other.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(writing(other)).toHaveText("Written in the first tab. More.");
  await expect(alert(other)).toHaveCount(0);
});

test("two tabs writing in one file by turns keep up with each other and keep saving, with the caret where it was", async ({
  page,
  context,
}) => {
  await start(page);
  await add(page, "One.");
  await waitForSave(page);
  const other = await context.newPage();
  await start(other);
  // Never loaded again from here on.
  for (const p of [page, other])
    await p.evaluate(() => ((window as any).sameLoad = true));
  await add(other, " Two.");
  await expect(writing(page)).toHaveText("One. Two.");
  // Typed on, with no press in the text first: at the end, as before.
  await page.keyboard.insertText(" Three.");
  await expect(writing(other)).toHaveText("One. Two. Three.");
  await other.keyboard.insertText(" Four.");
  await expect(writing(page)).toHaveText("One. Two. Three. Four.");
  // The caret between two words stays there.
  for (let i = 0; i < " Two. Three. Four.".length; i++)
    await page.keyboard.press("ArrowLeft");
  await other.keyboard.press(keys.documentStart);
  await other.keyboard.insertText("Zero. ");
  await expect(writing(page)).toHaveText("Zero. One. Two. Three. Four.");
  await page.keyboard.insertText(" Then.");
  const all = "Zero. One. Then. Two. Three. Four.";
  await expect(writing(other)).toHaveText(all);
  for (const p of [page, other]) {
    await expect(status(p)).toHaveText("Saved");
    await expect(alert(p)).toHaveCount(0);
    expect(await p.evaluate(() => (window as any).sameLoad)).toBe(true);
  }
  expect(await savedText(page)).toBe(all);
});

for (const view of ["the usual view", "Markdown"])
  test(`text added above in another tab doesn't move the line being written, in ${view}`, async ({
    page,
    context,
  }) => {
    await start(page);
    await writing(page).click();
    for (let i = 1; i <= 40; i++) {
      await page.keyboard.insertText(`Paragraph ${i}.`);
      await page.keyboard.press("Enter");
    }
    await waitForSave(page);
    // Opened first: the choice of Markdown is the device's.
    const other = await context.newPage();
    await start(other);
    // Markdown opens with the caret, and the page, at the same line.
    await writing(page).getByText("Paragraph 30.", { exact: true }).click();
    if (view === "Markdown") await switchSource(page);
    const text =
      view === "Markdown"
        ? page.getByRole("textbox", { name: "Markdown source editor" })
        : writing(page);
    const line = text.getByText("Paragraph 30.", { exact: true });
    await line.click();
    await waitForSave(page);
    const before = (await line.boundingBox())!.y;
    await writing(other).getByText("Paragraph 1.", { exact: true }).click();
    await other.keyboard.press(keys.lineStart);
    for (const added of ["New one.", "New two.", "New three."]) {
      await other.keyboard.insertText(added);
      await other.keyboard.press("Enter");
    }
    await waitForSave(other);
    // By its words: Markdown draws only the lines near those on screen.
    await expect(page.locator(".word-count")).toContainText("86");
    // Within a pixel or two: the browser rounds where the page scrolls to.
    await expect
      .poll(async () => Math.abs((await line.boundingBox())!.y - before))
      .toBeLessThan(3);
    await page.keyboard.insertText("Here: ");
    await expect(writing(other)).toContainText("Here: ");
  });

test("a tab in Markdown takes over too, and a title being typed is left alone until it is done", async ({
  page,
  context,
}) => {
  await start(page);
  await add(page, "One.");
  await waitForSave(page);
  const other = await context.newPage();
  await start(other);
  await switchSource(other);
  const source = other.getByRole("textbox", { name: "Markdown source editor" });
  await expect(source).toBeFocused();
  await other.keyboard.press(keys.documentEnd);
  await add(page, " Two.");
  await expect(source).toHaveText("One. Two.");
  await other.keyboard.insertText(" Three.");
  await expect(writing(page)).toHaveText("One. Two. Three.");

  const title = other.getByRole("textbox", { name: "Document title" });
  await title.fill("A new na");
  await add(page, " Four.");
  await waitForSave(page);
  await other.evaluate(() => window.dispatchEvent(new Event("focus")));
  await other.waitForTimeout(1000); // On purpose: it would have come by now.
  await expect(source).toHaveText("One. Two. Three.");
  await expect(title).toHaveValue("A new na");
  await title.fill("");
  await title.press("Escape");
  await expect(source).toHaveText("One. Two. Three. Four.");
  await expect(alert(other)).toHaveCount(0);
});

test("a Scroll takes over a file of it changed in another tab, and a file open there and deleted here gives way to another", async ({
  page,
  context,
}) => {
  await start(page);
  await importNovel(page);
  await button(page, "Middle").click();
  await expect(writing(page)).toContainText("Rain fell.");
  await waitForSave(page);
  const other = await context.newPage();
  await start(other);
  await expect(writing(other)).toContainText("Rain fell.");
  await switchScroll(page, "Novel");
  // The folder's switch is taken over; its Scroll opens in the other tab.
  await expect(button(other, "Scroll actions: Novel")).toBeVisible();
  await folderName(other, "Novel").click();
  const scroll = other.locator(".scroll-editor .tiptap");
  await scroll.getByText("Rain fell.").click();
  await other.keyboard.press(keys.lineStart);
  await add(page, " And more.");
  await expect(scroll).toContainText("Rain fell. And more.");
  await other.keyboard.insertText("Cold ");
  await expect(writing(page)).toContainText("Cold Rain fell. And more.");

  // Deleted in the other tab, which shows the Scroll.
  await button(other, "Middle").click();
  await expect(writing(other)).toContainText("Cold Rain fell. And more.");
  await waitForSave(other);
  await other.getByRole("button", { name: "File menu", exact: true }).click();
  await other.getByRole("menuitem", { name: "Delete file" }).click();
  await other
    .getByRole("dialog", { name: "Delete file" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(button(page, "Middle")).toHaveCount(0);
  await expect(writing(page)).not.toContainText("Rain fell.");
  await add(page, " Goes on.");
  await waitForSave(page);
  for (const p of [page, other]) await expect(alert(p)).toHaveCount(0);
});

for (const view of ["the usual view", "Markdown"])
  test(`Undo in a Scroll never takes back what another tab wrote, in ${view}`, async ({
    page,
    context,
  }) => {
    await start(page);
    await importScroll(page);
    await button(page, "Middle").click();
    await expect(writing(page)).toContainText("Rain fell.");
    await waitForSave(page);
    const other = await context.newPage();
    await start(other);
    await folderName(other, "Novel").click();
    if (view === "Markdown") await switchSource(other);
    const scroll =
      view === "Markdown"
        ? other.getByRole("textbox", { name: /Markdown/ })
        : other.locator(".scroll-editor .tiptap");
    // Its own edit, which also leaves an automatic version moments old.
    await scroll.getByText("Rain fell.").click();
    await other.keyboard.press(keys.lineStart);
    await other.keyboard.insertText("Own words. ");
    await expect(writing(page)).toContainText("Own words. Rain fell.");

    await add(page, " Fresh words.");
    const all = "Own words. Rain fell. Fresh words.";
    await expect(scroll).toContainText(all);
    // As in a file opened anew: nothing to take back.
    await expect(
      other.getByRole("button", { name: "Undo", exact: true }),
    ).toBeDisabled();
    await other.keyboard.press("ControlOrMeta+z");
    // What is typed now can be taken back, and only that.
    await other.keyboard.insertText("Later words. ");
    await expect(writing(page)).toContainText("Later words.");
    await other.keyboard.press("ControlOrMeta+z");
    await expect(scroll).not.toContainText("Later words.");
    await other.keyboard.press("ControlOrMeta+z");
    await expect(scroll).toContainText(all);
    await waitForSave(other);
    expect((await stored(other)).Middle.markdown).toContain(all);
    await expect(writing(page)).toContainText(all);
  });

test("a Markdown Scroll drawn again for a file renamed in another tab keeps the focus", async ({
  page,
  context,
}) => {
  await start(page);
  await importScroll(page);
  await button(page, "Beginning").click();
  await expect(writing(page)).toContainText("dark night.");
  await waitForSave(page);
  const other = await context.newPage();
  await start(other);
  await folderName(other, "Novel").click();
  await switchSource(other);
  const scroll = other.getByRole("textbox", { name: /Markdown/ });
  await scroll.getByText("Rain fell.").click();
  await other.keyboard.press(keys.lineStart);
  const title = page.getByRole("textbox", { name: "Document title" });
  await title.fill("Opening");
  await title.press("Enter");
  await expect(button(other, "Opening")).toBeVisible();
  // With no press in the text first.
  await other.keyboard.insertText("Then wind. ");
  await expect(scroll).toContainText("Then wind. Rain fell.");
});

test("a second tab that opens writing with a daily goal doesn't stop the first from saving", async ({
  page,
  context,
}) => {
  await start(page);
  await add(page, "A few words.");
  const stats = page.getByRole("button", { name: /^Writing statistics/ });
  await stats.click();
  const panel = page.getByRole("dialog", { name: "Writing statistics" });
  await panel.getByRole("button", { name: "Set goal" }).click();
  await panel.getByLabel("Words a day").fill("500");
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel).toContainText("of 500 words");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await waitForSave(page);

  // Opened and left alone.
  const other = await context.newPage();
  await start(other);
  await waitForSave(other);

  await add(page, " More.");
  await waitForSave(page);
  expect(await savedText(page)).toBe("A few words. More.");
  await expect(alert(page)).toHaveCount(0);
});

fromNothing(
  "two tabs opened on nothing saved: the one that saves second doesn't save over the other",
  async ({ page, context }) => {
    await start(page);
    await waitForSave(page);
    const first = (await savedWorkspace(page)).id;
    // The other tab read before the first one saved: its first read finds
    // nothing, so it makes a new workspace of its own.
    const other = await context.newPage();
    await other.addInitScript(() => {
      if (sessionStorage.getItem("readBefore")) return;
      sessionStorage.setItem("readBefore", "1");
      const get = IDBObjectStore.prototype.get;
      let left = 3;
      IDBObjectStore.prototype.get = function (key: IDBValidKey) {
        if (
          left &&
          (key === "faden.format" ||
            key === "margin.workspace.v1" ||
            key === "margin.saveId.v1")
        ) {
          left--;
          return get.call(this, "missing");
        }
        return get.call(this, key);
      } as typeof get;
      // Nor any record, then.
      const getAllKeys = IDBObjectStore.prototype.getAllKeys;
      let none = 1;
      IDBObjectStore.prototype.getAllKeys = function (
        query?: IDBValidKey | IDBKeyRange | null,
      ) {
        if (none && query instanceof IDBKeyRange && query.lower === "faden.") {
          none--;
          return getAllKeys.call(this, "missing");
        }
        return getAllKeys.call(this, query);
      } as typeof getAllKeys;
    });
    await start(other);
    // Its new workspace isn't saved over the first tab's, and it says so the
    // same way as for any older tab.
    await expect(alert(other)).toContainText(
      "newer writing was saved in another tab or window",
    );
    await expect(status(other)).toHaveText("Not saved");
    expect((await savedWorkspace(other)).id).toBe(first);
    await other.reload();
    await expect(writing(other)).toBeVisible();
    await expect(alert(other)).toHaveCount(0);
    await add(other, "Now saved.");
    await waitForSave(other);
    const saved = await savedWorkspace(other);
    expect(saved.id).toBe(first);
    expect(
      saved.docs.find((d: any) => d.id === saved.activeId).markdown,
    ).toContain("Now saved.");
  },
);

test("a tab that read no save id doesn't save over another tab's writing, even if the id is then damaged", async ({
  page,
  context,
}) => {
  await keepSavesQuiet(context);
  // The workspace is saved without an id, as before this version, and this
  // tab opens it.
  await start(page);
  await waitForSave(page);
  await setSaveId(page, undefined);
  await page.reload();
  await expect(writing(page)).toBeVisible();
  await waitForSave(page);
  expect(await savedValue(page, "margin.saveId.v1")).toBeUndefined();
  // Another tab saves newer writing, then its id is damaged.
  const other = await context.newPage();
  await start(other);
  await add(other, "Newer.");
  await waitForSave(other);
  await setSaveId(other, { damaged: true });
  await other.close();
  await add(page, "Older.");
  await expect(status(page)).toHaveText("Not saved");
  await expect(alert(page)).toContainText(
    "newer writing was saved in another tab or window",
  );
  expect(await savedText(page)).toBe("Newer.");
});

test("a damaged save id never stops saving", async ({ page }) => {
  // The page is on the app's address, with the app not yet started.
  await setSaveId(page, { damaged: true });
  await start(page);
  await add(page, "Saved once.");
  await waitForSave(page);
  expect(await savedText(page)).toBe("Saved once.");
  expect(typeof (await savedValue(page, "margin.saveId.v1"))).toBe("string");
  await page.reload();
  await add(page, " And again.");
  await waitForSave(page);
  expect(await savedText(page)).toBe("Saved once. And again.");
  await expect(alert(page)).toHaveCount(0);
});

test("two tabs typing each in a file of its own both keep saving", async ({
  page,
  context,
}) => {
  await start(page);
  // Two files.
  const doc = (id: string, title: string, markdown: string) => ({
    id,
    title,
    folder: "",
    markdown,
    updated: new Date().toISOString(),
    comments: [],
    proposals: [],
    translations: {},
    chat: [],
  });
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "two-files.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 1,
        docs: [doc("alpha", "Alpha", "Alpha."), doc("beta", "Beta", "Beta.")],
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
        activeId: "alpha",
        chat: [],
      }),
    ),
  });
  await expect(writing(page)).toHaveText("Alpha.");
  await waitForSave(page);
  const other = await context.newPage();
  await start(other);
  const open = (p: Page, title: string) =>
    p.getByRole("button", { name: title, exact: true }).click();
  await open(other, "Beta");
  await expect(writing(other)).toHaveText("Beta.");
  // Alternately, each in its own file.
  for (const n of [1, 2, 3]) {
    await add(page, ` A${n}.`);
    await waitForSave(page);
    await add(other, ` B${n}.`);
    await waitForSave(other);
  }
  for (const p of [page, other]) {
    await expect(p.getByRole("alert")).toHaveCount(0);
    await expect(status(p)).toHaveText("Saved");
  }
  for (const p of [page, other]) {
    await p.reload();
    await open(p, "Alpha");
    await expect(writing(p)).toHaveText("Alpha. A1. A2. A3.");
    await open(p, "Beta");
    await expect(writing(p)).toHaveText("Beta. B1. B2. B3.");
  }
});

for (const then of ["Retry save", "leaving and coming back"])
  test(`typing refused in a file another tab saved stays unsaved and open, after ${then}`, async ({
    page,
    context,
  }) => {
    await keepSavesQuiet(context);
    await start(page);
    await waitForSave(page);
    const other = await context.newPage();
    await start(other);
    await add(page, " Written first.");
    await waitForSave(page);
    await add(other, " Written second.");
    await expect(status(other)).toHaveText("Not saved");
    if (then === "Retry save")
      await other.getByRole("button", { name: "Retry save" }).click();
    else {
      await page.bringToFront();
      await other.bringToFront();
      await other.evaluate(() => window.dispatchEvent(new Event("focus")));
    }
    await other.waitForTimeout(1000); // On purpose: a save would have ended.
    await expect(status(other)).toHaveText("Not saved");
    await expect(writing(other)).toContainText("Written second.");
    expect(await savedText(other)).toContain("Written first.");
    expect(await savedText(other)).not.toContain("Written second.");
  });
