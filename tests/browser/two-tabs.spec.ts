import { test as fromNothing } from "@playwright/test";
import { test, expect, type Page } from "./test";
import { backUp, keys, savedWorkspace, waitForSave } from "./helpers";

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

test("a second tab that only opens the writing doesn't stop the first from saving, and is told when it falls behind, on focus or on being shown", async ({
  page,
  context,
}) => {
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
  await expect(alert(other)).toContainText(
    "Newer writing was saved in another tab or window.",
  );
  await alert(other).getByRole("button", { name: "Reload" }).click();
  await expect(writing(other)).toHaveText("Written in the first tab.");
  await expect(alert(other)).toHaveCount(0);

  // Written in the first tab again. The other tab is shown again, as when
  // the writer switches back to it, without a focus event of its own.
  await add(page, " More.");
  await waitForSave(page);
  expect(await savedText(page)).toBe("Written in the first tab. More.");
  await other.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(alert(other)).toContainText(
    "Newer writing was saved in another tab or window.",
  );
  await expect(writing(other)).toHaveText("Written in the first tab.");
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
