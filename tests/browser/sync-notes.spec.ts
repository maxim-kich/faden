import { test, expect, type Page } from "./test";
import { storedEntries } from "./helpers";

// Sync's notes (src/platform/sync/notes.ts), in each browser's own database.
// Nothing in the app uses them yet, so they are loaded into the running app
// beside the writing. What they hold is in tests/sync-notes.test.js.
const SET = "51".repeat(16);
const ACCOUNT = "a1".repeat(16);

test.beforeEach(({ page }) => page.goto("/"));

/** Loads the notes, as `sync` on the page, with something to note. */
const load = (page: Page) =>
  page.evaluate(
    async ([set, account]) => {
      const part = (path: string) => import(/* @vite-ignore */ path);
      const sync = {
        ...(await part("/src/core/sync/notes.ts")),
        ...(await part("/src/platform/sync/notes.ts")),
        set,
        account,
        /** `from` with a file that was sent, and its text. */
        next(from: any, markdown: string) {
          const one = {
            rev: 0,
            title: "Früh",
            updated: "",
            editedOn: "",
            comments: [],
            sends: ["one"],
            print: "p",
            markdown,
          };
          const sent = new Map(from.progress.sent).set("a", [one]);
          return { ...from, progress: { ...from.progress, sent } };
        },
      };
      (window as any).sync = sync;
    },
    [SET, ACCOUNT] as const,
  );
const start = (page: Page) =>
  page.evaluate(async () => {
    const { sync } = window as any;
    await sync.switchSending(sync.set, sync.account, true);
    const from = await sync.openNotes(sync.set);
    sessionStorage.setItem("first", from.about.counter);
    (window as any).notes = await sync.saveNotes(from, sync.next(from, "One."));
  });
/** The text that is noted, and how often anything was since it was switched
 *  on; or why there is none. */
const noted = (page: Page) =>
  page.evaluate(async () => {
    const { sync } = window as any;
    const all = await sync.openNotes(sync.set);
    return typeof all === "string"
      ? all
      : [
          all.progress.sent.get("a")?.[0].markdown ?? null,
          all.about.counter - Number(sessionStorage.getItem("first")),
        ];
  });
const writing = async (page: Page) => JSON.stringify(await storedEntries(page));

test("the notes come back after a reload, and the writing stays as it was", async ({
  page,
}) => {
  const text = page.locator(".ProseMirror");
  await text.fill("What I wrote.");
  await expect.poll(() => writing(page)).toContain("What I wrote.");
  const before = await writing(page);
  await load(page);
  await start(page);
  await page.reload();
  await load(page);
  expect(await noted(page)).toEqual(["One.", 1]);
  await page.evaluate(() => {
    const { sync } = window as any;
    return sync.forgetNotes(sync.account, new Map());
  });
  expect(await noted(page)).toBe("nothing");
  expect(await writing(page)).toBe(before);
  await expect(text).toHaveText("What I wrote.");
});

test("switched off in one tab, another that is sending stores nothing more", async ({
  page,
  context,
}) => {
  await load(page);
  await start(page);
  await page.evaluate(() => {
    const { sync } = window as any;
    (window as any).heard = new Promise<void>(sync.onNotesChange);
  });
  const other = await context.newPage();
  await other.goto("/");
  await load(other);
  await other.evaluate(() => {
    const { sync } = window as any;
    return sync.switchSending(sync.set, sync.account, false);
  });
  await page.evaluate(() => (window as any).heard);
  const late = await page.evaluate(() => {
    const { sync, notes } = window as any;
    return sync.saveNotes(notes, sync.next(notes, "Two."));
  });
  expect(late).toBe("changed");
  expect(await noted(page)).toEqual(["One.", 2]);
});

test("of two tabs that store at once, one does", async ({ page, context }) => {
  await load(page);
  await start(page);
  const other = await context.newPage();
  await other.goto("/");
  await load(other);
  await other.evaluate(async () => {
    const { sync } = window as any;
    (window as any).notes = await sync.openNotes(sync.set);
  });
  const results = await Promise.all(
    [page, other].map((tab, i) =>
      tab.evaluate(async (text) => {
        const { sync, notes } = window as any;
        const saved = await sync.saveNotes(notes, sync.next(notes, text));
        return saved === "changed" ? saved : text;
      }, `By ${i}.`),
    ),
  );
  const [stored, ...more] = results.filter((r) => r !== "changed");
  expect(more).toEqual([]);
  expect(await noted(page)).toEqual([stored, 2]);
});

test("without room nothing is half stored, and texts of sends can go", async ({
  page,
}) => {
  await load(page);
  await start(page);
  const failed = await page.evaluate(async () => {
    const { sync, notes } = window as any;
    let puts = 0;
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (...args) {
      // The second of them: the first is taken back.
      if (this.transaction.db.name === "faden-sync" && ++puts > 1)
        throw new DOMException("Full.", "QuotaExceededError");
      return put.apply(this, args);
    };
    return sync
      .saveNotes(notes, sync.next(notes, "Two."))
      .catch((error: unknown) => String(error));
  });
  expect(failed).toContain("Full.");
  expect(await noted(page)).toEqual(["One.", 1]);
  const freed = () => page.evaluate(() => (window as any).sync.freeTexts());
  expect(await freed()).toBe(true);
  expect(await noted(page)).toEqual([null, 1]);
  expect(await freed()).toBe(false);
});
