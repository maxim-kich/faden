// Each save of the writing is on the disk before the app says "Saved", and a
// browser that can't promise that saves all the same.
import { test, expect, type Page } from "./test";
import { savedWorkspace } from "./helpers";

const writing = (page: Page) =>
  page.getByRole("textbox", { name: "Document text" });
const status = (page: Page) => page.locator(".save-indicator");
async function save(page: Page, text: string) {
  await writing(page).click();
  await page.keyboard.insertText(text);
  await expect
    .poll(async () => (await savedWorkspace(page)).docs[0].markdown)
    .toContain(text);
  await expect(status(page)).toHaveText("Saved");
}

test("every transaction that writes the writing is strict", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const asked: unknown[] = ((window as any).asked = []);
    const { transaction } = IDBDatabase.prototype;
    IDBDatabase.prototype.transaction = function (...given) {
      if (this.name === "keyval-store" && given[1] === "readwrite")
        asked.push(given[2]?.durability);
      return transaction.apply(this, given);
    };
  });
  await page.goto("/");
  await save(page, "It was night.");
  const asked = await page.evaluate(() => (window as any).asked);
  expect(asked.length).toBeGreaterThan(1);
  expect(new Set(asked)).toEqual(new Set(["strict"]));
});

test("a browser that doesn't know the option saves as before", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const { transaction } = IDBDatabase.prototype;
    IDBDatabase.prototype.transaction = function (names, mode) {
      return transaction.call(this, names, mode);
    };
    delete (IDBTransaction.prototype as any).durability;
  });
  await page.goto("/");
  await save(page, "It was night.");
});

/** Closes the database under the app, as a browser may. Only the app's own: the
 *  tests read with others. */
async function closeDatabase(page: Page, isTold: boolean) {
  await page.evaluate((isTold) => {
    const { used } = window as unknown as { used: IDBDatabase };
    used.close();
    if (isTold) used.dispatchEvent(new Event("close"));
  }, isTold);
}
const noteDatabase = (page: Page) =>
  page.addInitScript(() => {
    const { transaction } = IDBDatabase.prototype;
    IDBDatabase.prototype.transaction = function (...given) {
      if (this.name === "keyval-store" && given[1] === "readwrite")
        (window as any).used = this;
      return transaction.apply(this, given);
    };
  });

test("a database the browser closed is opened again", async ({ page }) => {
  await noteDatabase(page);
  await page.goto("/");
  await save(page, "It was night.");
  await closeDatabase(page, true);
  await save(page, "It was day.");
});

test("a database that was closed without a word is opened again by Retry save", async ({
  page,
}) => {
  await noteDatabase(page);
  await page.goto("/");
  await save(page, "It was night.");
  await closeDatabase(page, false);
  await page.keyboard.insertText("It was day.");
  await expect(status(page)).toHaveText("Not saved");
  await page.getByRole("button", { name: "Retry save" }).click();
  await expect(status(page)).toHaveText("Saved");
  expect((await savedWorkspace(page)).docs[0].markdown).toContain(
    "It was day.",
  );
});

test("a database that couldn't be opened is by Try again", async ({ page }) => {
  await page.goto("/");
  await save(page, "It was night.");
  await page.addInitScript(() => {
    const { open } = IDBFactory.prototype;
    (window as any).refuses = true;
    IDBFactory.prototype.open = function (name, version) {
      if (name !== "keyval-store" || !(window as any).refuses)
        return open.call(this, name, version);
      // Like a browser: the request fails a moment later.
      const error = new DOMException("Not now.", "UnknownError");
      const request = { error } as any;
      setTimeout(() => request.onerror?.(new Event("error")));
      return request;
    };
  });
  await page.reload();
  const again = page.getByRole("button", { name: "Try again" });
  await expect(again).toBeVisible();
  await page.evaluate(() => ((window as any).refuses = false));
  await again.click();
  await expect(writing(page)).toContainText("It was night.");
  await save(page, "It was day.");
});
