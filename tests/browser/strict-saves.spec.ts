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

test("a database the browser closed is opened again", async ({ page }) => {
  await page.addInitScript(() => {
    const { transaction } = IDBDatabase.prototype;
    IDBDatabase.prototype.transaction = function (...given) {
      if (this.name === "keyval-store") (window as any).used = this;
      return transaction.apply(this, given);
    };
  });
  await page.goto("/");
  await save(page, "It was night.");
  await page.evaluate(() => {
    const { used } = window as unknown as { used: IDBDatabase };
    used.close();
    used.dispatchEvent(new Event("close"));
  });
  await save(page, "It was day.");
});
