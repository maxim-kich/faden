// What a new writer gets: one welcome document, in light. Writing that
// already exists gets neither.
import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
// @ts-expect-error The server is plain JavaScript.
import { startServer } from "../../server/index.js";
import { WELCOME_TITLE, welcomeMarkdown } from "../../src/welcome";
import { built, ensureBuilt } from "./built";
import { animationsDone, savedWorkspace, waitForSave } from "./helpers";
import { startFollowingSystem } from "./test";

const title = (page: Page) =>
  page.getByRole("textbox", { name: "Document title" });
const files = (page: Page) =>
  page.locator("nav[aria-label=Documents] .tree-name > span");
const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const LIGHT = "rgb(252, 251, 248)";
const DARK = "rgb(27, 29, 26)";

/** The saved workspace, as it is stored. */
const saved = savedWorkspace;

async function deleteFile(page: Page) {
  await page.getByRole("button", { name: "File menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete file…" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("a first visit opens the welcome document in light, and it never comes back", async ({
  page,
}) => {
  test.slow();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await expect(title(page)).toHaveValue(WELCOME_TITLE);
  await expect(files(page)).toHaveText([WELCOME_TITLE]);
  const writing = page.locator(".tiptap");
  for (const text of [
    "Your writing is saved in this browser, on this device.",
    "Nothing you write is sent to a server unless you start an AI proofread. That sends the text you proofread to the AI provider you set up in Settings → AI.",
    "Your writing doesn’t appear on your other devices or in other browsers.",
    "Keep a backup somewhere else.",
  ])
    await expect(writing).toContainText(text);
  await expect(writing).not.toContainText("this computer");

  // Light on a dark system, and Settings says so.
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  expect(await background(page)).toBe(LIGHT);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
    "content",
    "#fcfbf8",
  );
  // The sections it names are the ones Settings has.
  const named = await writing.locator("li strong").allTextContents();
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings.getByRole("tab")).toHaveText(
    named.map((name) => name.replace(/:$/, "")),
  );
  await expect(settings.getByRole("radio", { name: "Light" })).toBeChecked();
  for (const mode of ["System", "Dark"]) {
    await settings.getByRole("radio", { name: mode, exact: true }).check();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await settings.getByRole("radio", { name: "Light" }).check();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
  }
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await waitForSave(page);

  // Opening it changed nothing, and the editor shows all of it.
  const { docs, version } = await saved(page);
  expect(version).toBe(1);
  expect(docs).toHaveLength(1);
  expect(docs[0].markdown).toBe(welcomeMarkdown(false));
  expect(docs[0].sourceOnlyReason).toBeUndefined();

  // It is an ordinary file: edit and rename it.
  await writing.locator("p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Mine now.");
  await title(page).fill("About my book");
  await title(page).press("Enter");
  await expect(files(page)).toHaveText(["About my book"]);
  await waitForSave(page);
  await page.reload();
  await expect(writing).toContainText("Mine now.");
  await expect(files(page)).toHaveText(["About my book"]);

  // Deleting the last file leaves an empty one, now and after a reload.
  await deleteFile(page);
  await expect(files(page)).toHaveText(["Untitled"]);
  await waitForSave(page);
  await page.reload();
  await expect(title(page)).toHaveValue("Untitled");
  await expect(files(page)).toHaveText(["Untitled"]);
  await expect(writing).toHaveText("");
});

test("existing and restored writing gets no welcome document and keeps its appearance", async ({
  page,
  baseURL,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await startFollowingSystem(page, baseURL);
  await page.goto("/");
  await expect(files(page)).toHaveText(["Untitled"]);
  // Saved before light was the default: still follows the system.
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await waitForSave(page);
  const backup = await saved(page);

  // A backup restored over a first visit replaces the welcome document.
  backup.docs[0].title = "From my backup";
  backup.settings.appearance.mode = "dark";
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("keyval", "readwrite");
          tx.objectStore("keyval").clear();
          tx.oncomplete = () => {
            open.result.close();
            resolve(null);
          };
        };
      }),
  );
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(files(page)).toHaveText([WELCOME_TITLE]);
  await page
    .locator("input[type=file]")
    .nth(2)
    .setInputFiles({
      name: "backup.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(backup)),
    });
  await expect(files(page)).toHaveText(["From my backup"]);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await waitForSave(page);
  await page.reload();
  await expect(files(page)).toHaveText(["From my backup"]);
  await expect(page.locator("html")).toHaveClass(/dark/);
});

test("the page is first painted light, or dark for someone who uses dark", async ({
  page,
}) => {
  test.setTimeout(180000);
  await ensureBuilt();
  const server: Server = await startServer({ port: 0, dist: built });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    // Without its scripts, the page stays as it is first painted.
    await page.route("**/assets/*.js", (route) => route.abort());
    for (const [look, system, expected] of [
      [null, "dark", LIGHT],
      [null, "light", LIGHT],
      ["light", "dark", LIGHT],
      ["dark", "light", DARK],
      ["system", "dark", DARK],
      ["system", "light", LIGHT],
      ["damaged", "dark", LIGHT],
    ] as const) {
      await page.emulateMedia({ colorScheme: system });
      await page.goto(origin);
      await page.evaluate((look) => {
        localStorage.clear();
        if (look)
          localStorage.setItem(
            "margin.appearance.v1",
            look === "damaged"
              ? "{"
              : JSON.stringify({ settings: { mode: look }, fontSize: 20 }),
          );
      }, look);
      await page.reload();
      await animationsDone(page);
      expect(await background(page), `${look} on a ${system} system`).toBe(
        expected,
      );
    }
    // What the browser and the installed app show around the page agrees.
    const manifest = JSON.parse(
      await readFile(`${built}/manifest.webmanifest`, "utf8"),
    );
    expect(manifest.theme_color).toBe("#fcfbf8");
    expect(manifest.background_color).toBe("#fcfbf8");
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
      "content",
      "#fcfbf8",
    );
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});
