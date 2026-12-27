// A folder of three files, or more, to make a Scroll of.
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, type Page } from "./test";
import { savedWorkspace } from "./helpers";

export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
/** The Scroll switch in the open ⋯ menu of a folder. */
export const scrollSwitch = (page: Page) =>
  page.getByRole("menuitemcheckbox", { name: /^Scroll/ });
/** Switches a folder on or off as a Scroll in its ⋯ menu (`words`: what its
 *  menu button says before). */
export async function switchScroll(
  page: Page,
  folder: string,
  words = "Folder",
) {
  await button(page, `${words} actions: ${folder}`).click();
  await scrollSwitch(page).click();
  await page.keyboard.press("Escape");
  await expect(scrollSwitch(page)).toHaveCount(0);
}

/** Imports "Novel" (importNovel) and makes it a Scroll. */
export async function importScroll(
  page: Page,
  extra: Record<string, string> = {},
) {
  await importNovel(page, extra);
  await switchScroll(page, "Novel");
  await expect(button(page, "Scroll actions: Novel")).toBeVisible();
}

/** Imports a folder "Novel" with a nested folder "Later". */
export async function importNovel(
  page: Page,
  extra: Record<string, string> = {},
) {
  const root = await mkdtemp(path.join(os.tmpdir(), "faden-scroll-"));
  const folder = path.join(root, "Novel");
  await mkdir(path.join(folder, "Later"), { recursive: true });
  const files: Record<string, string> = {
    "Beginning.md": "It was a dark night.\n",
    "Middle.md": "# Storm\n\nRain fell.\n",
    "Later/Ending.md": "Dawn came.\n",
    ...extra,
  };
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await writeFile(path.join(folder, name), text);
  }
  await page.locator("input[webkitdirectory]").setInputFiles(folder);
  await expect(
    page.getByRole("button", { name: "Ending", exact: true }),
  ).toBeVisible();
  await rm(root, { recursive: true, force: true });
}
export const folderName = (page: Page, name: string) =>
  page.locator(".folder-name", {
    has: page.locator("span", { hasText: new RegExp(`^${name}$`) }),
  });
/** The stored files of the folder, by title. */
export async function stored(page: Page) {
  const w = await savedWorkspace(page);
  return Object.fromEntries(
    w.docs
      .filter((d: any) => d.folder.startsWith("Novel"))
      .map((d: any) => [d.title, { markdown: d.markdown, content: d.content }]),
  );
}
