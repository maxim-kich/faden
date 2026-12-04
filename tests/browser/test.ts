import { test as base, type Page } from "@playwright/test";
import { defaultAppearance } from "../../src/appearance";
import { FLAGS_KEY } from "../../src/flags";
export * from "@playwright/test";

/**
 * Saves a workspace with one empty file, "Untitled", before the app first
 * opens: what a writer has after clearing the welcome document. Needed by
 * hand only for a page in a browser context of its own.
 */
export async function startEmpty(
  page: Page,
  baseURL: string,
  appearance = defaultAppearance(),
) {
  // A blank page on the app's address, where its database can be opened
  // without the app running.
  const blank = new URL("/blank", baseURL).href;
  await page.route(blank, (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto(blank);
  await page.evaluate(
    (workspace) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onupgradeneeded = () => open.result.createObjectStore("keyval");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("keyval", "readwrite");
          tx.objectStore("keyval").put(workspace, "margin.workspace.v1");
          tx.onabort = () => reject(tx.error);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
    {
      version: 1,
      id: "test-workspace",
      conversations: [],
      docs: [
        {
          id: "test-untitled",
          title: "Untitled",
          folder: "",
          markdown: "",
          updated: new Date().toISOString(),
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
        appearance,
      },
      activeId: "test-untitled",
      chat: [],
    },
  );
  await page.unroute(blank);
}

/** The same, with an appearance that follows the system, e.g. to test dark
 *  with `emulateMedia`. */
export const startFollowingSystem = (page: Page, baseURL?: string) =>
  startEmpty(page, baseURL!, { ...defaultAppearance(), mode: "system" });

/**
 * Playwright's `test`, with `page` starting from one empty file. A test
 * about the very first visit, or with a server of its own, uses Playwright's
 * `test` itself.
 *
 * Feature flags have their defaults; `test.use({ flags: "comments" })` turns
 * some on (src/flags.ts) for every page the tests open.
 */
export const test = base.extend<{ flags: string }>({
  flags: ["", { option: true }],
  page: async ({ page, baseURL, flags }, use) => {
    if (flags)
      await page.addInitScript(
        ([key, flags]) => localStorage.setItem(key, flags),
        [FLAGS_KEY, flags],
      );
    await startEmpty(page, baseURL!);
    await use(page);
  },
});
