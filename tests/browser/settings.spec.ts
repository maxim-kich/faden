import {
  test,
  expect,
  type Page,
  type Download,
  startEmpty,
  startFollowingSystem,
} from "./test";
import {
  backUp,
  dialogClosed,
  followDialogs,
  holdSaveEnds,
  keepSavesQuiet,
  keys,
  keysMode,
  savedWorkspace,
  settle,
  waitForSave,
} from "./helpers";
import { defaultAppearance } from "../../src/appearance";
import { buildInfo } from "../../scripts/web-version.mjs";

async function start(page: Page) {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
}
/** Opens Settings (on Appearance) and goes to `section`. */
async function openSettings(page: Page, section = "Appearance") {
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  const tab = dialog.getByRole("tab", { name: section, exact: true });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  return dialog;
}
const cssVar = (page: Page, name: string) =>
  page.evaluate(
    (n) =>
      getComputedStyle(document.documentElement).getPropertyValue(n).trim(),
    name,
  );
async function downloaded(download: Download) {
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString();
}

/** Holds the next start's two workspace reads: each reads at once but
 *  delivers only when released. The second read starts only once the first
 *  is released. window.__release() releases all and holds no more. */
async function holdWorkspaceReads(page: Page, count = 2) {
  await page.addInitScript((count) => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key: IDBValidKey) {
      const tx = this.transaction;
      if (
        key !== "faden.format" ||
        tx.mode !== "readonly" ||
        (window as any).__released ||
        // The startup reads: React's development mode starts two, which the
        // storage runs one after the other.
        ((window as any).__holds?.length ?? 0) >= count
      )
        return get.call(this, key);
      // The read runs now (the stored workspace as it is at start); the
      // transaction's completion, which hands it to the app, waits.
      const complete = tx.oncomplete;
      const abort = tx.onabort;
      const done = new Promise<void>((resolve) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => resolve();
      });
      ((window as any).__holds ??= []).push(async (fail = false) => {
        await done;
        // A failed read reaches the app as an aborted transaction.
        (fail ? abort : complete)?.call(
          tx,
          new Event(fail ? "abort" : "complete"),
        );
      });
      (window as any).__releaseAt = async (index: number, fail = false) => {
        await (window as any).__holds[index](fail);
      };
      (window as any).__release = async () => {
        (window as any).__released = true;
        for (const hold of (window as any).__holds) {
          await hold();
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      };
      return get.call(this, key);
    } as typeof get;
  }, count);
}

test("settings open from the files panel and the keyboard, and Escape returns focus", async ({
  page,
}) => {
  await start(page);
  await followDialogs(page);
  const button = page.getByRole("button", { name: "Settings", exact: true });
  // An icon, beside the account button: its name is in its tooltip.
  await expect(button).toHaveText("");
  // From the keyboard: WebKit on macOS doesn't focus a clicked button.
  await button.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  // Settings opens on its first section, Appearance; Storage and backup
  // comes next.
  await expect(dialog.getByRole("tab")).toHaveText([
    "Appearance",
    "Storage and backup",
    "Keybindings",
    "Dictation",
    "AI",
    "About",
  ]);
  await expect(
    dialog.getByRole("tab", { name: "Appearance", selected: true }),
  ).toBeVisible();
  await dialog.getByRole("tab", { name: "Storage and backup" }).click();
  await expect(dialog.getByRole("heading", { name: "Storage" })).toBeVisible();
  await page.keyboard.press("Escape");
  // Closed all the way, focus given back included, before it opens again:
  // a new opening must not meet the old one's last step.
  await dialogClosed(page);
  // Opened again, it starts on the first section, not where it was left.
  await page.keyboard.press("ControlOrMeta+,");
  await expect(
    dialog.getByRole("tab", { name: "Appearance", selected: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();

  await page.locator(".tiptap").click();
  await openSettings(page);
  // Section tabs work from the keyboard.
  await page.getByRole("tab", { name: "Appearance" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("tab", { name: "Storage and backup", selected: true }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Storage" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".tiptap")).toBeFocused();
});

test("dark mode and a built-in theme apply live and survive a reload", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await start(page);
  expect(await cssVar(page, "--background")).toBe("#ebe9e4");
  const dialog = await openSettings(page);
  await dialog.getByRole("radio", { name: "Dark" }).check();
  await expect(page.locator("html")).toHaveClass(/dark/);
  const darkBackground = await cssVar(page, "--background");
  expect(darkBackground).not.toBe("#ebe9e4");
  await dialog.getByRole("radio", { name: "Ocean" }).check();
  await expect.poll(() => cssVar(page, "--primary")).toBe("#70b9ee");
  await page.keyboard.press("Escape");
  const body = await page.evaluate(
    () => getComputedStyle(document.body).backgroundColor,
  );
  expect(body).toBe("rgb(23, 33, 43)");
  await waitForSave(page);
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect(await cssVar(page, "--primary")).toBe("#70b9ee");

  // System follows the operating system.
  const again = await openSettings(page);
  await again.getByRole("radio", { name: "System" }).check();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveClass(/dark/);
});

test("the default theme is still called Faden", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  const dialog = await openSettings(page);
  // The theme's colors, under the name and saved id it always had.
  await expect(dialog.getByRole("radio", { name: "Faden" })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: /Stone/ })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Customize" })).toBeVisible();
  await expect(dialog.getByText("Customize Faden")).toBeVisible();
  expect(await cssVar(page, "--background")).toBe("#ebe9e4");
  // The custom theme's menu that copies colors has no trailing dots.
  await dialog.getByRole("radio", { name: /^Custom/ }).check();
  await expect(
    dialog.getByRole("combobox", { name: "Copy colors from" }),
  ).toHaveText("Copy colors from");
});

test("a custom theme derives readable colors, takes overrides and exports", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await start(page);
  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "Customize" }).click();
  // Customize puts the focus in Name a frame later.
  await expect(dialog.getByRole("textbox", { name: "Name" })).toBeFocused();
  await expect(
    dialog.getByRole("radio", { name: /Faden custom/ }),
  ).toBeChecked();
  // Typed key by key, six digits aren't cut off at their three-digit start.
  const accentField = dialog.getByRole("textbox", {
    name: "Accent (light)",
    exact: true,
  });
  await accentField.selectText();
  await accentField.pressSequentially("#aa2266");
  await expect(accentField).toHaveValue("#aa2266");
  await expect.poll(() => cssVar(page, "--primary")).toBe("#aa2266");
  // Three digits apply on Enter.
  await accentField.selectText();
  await accentField.pressSequentially("#b37");
  await page.keyboard.press("Enter");
  await expect(accentField).toHaveValue("#bb3377");
  await expect.poll(() => cssVar(page, "--primary")).toBe("#bb3377");
  await accentField.selectText();
  await accentField.pressSequentially("#aa2266");
  await expect(dialog.getByText(/All \d+ checks pass/)).toBeVisible();

  // A mid-gray canvas is adjusted and explained.
  await dialog
    .getByRole("textbox", { name: "Canvas (light)", exact: true })
    .fill("#808080");
  await expect(dialog.getByText(/between light and dark/)).toBeVisible();
  await dialog
    .getByRole("textbox", { name: "Canvas (light)", exact: true })
    .fill("#fdfcf7");
  await expect.poll(() => cssVar(page, "--background")).toBe("#fdfcf7");

  // A low-contrast override is flagged, then reset.
  await dialog
    .getByRole("button", { name: /Fine-tune individual colors/ })
    .click();
  await dialog
    .getByRole("textbox", { name: "Links", exact: true })
    .fill("#eeeeee");
  await expect.poll(() => cssVar(page, "--link")).toBe("#eeeeee");
  await expect(
    dialog.getByText(/color pairs? (is|are) hard to read/),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Reset Links" }).click();
  await expect(dialog.getByText(/All \d+ checks pass/)).toBeVisible();

  // Dark colors are edited separately.
  await dialog.getByRole("tab", { name: "Dark colors" }).click();
  await expect(
    dialog.getByRole("textbox", { name: "Canvas (dark)", exact: true }),
  ).toBeVisible();

  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Export" }).click();
  const file = JSON.parse(await downloaded(await pending));
  expect(file).toMatchObject({
    version: 1,
    name: "Faden custom",
    light: { canvas: "#fdfcf7", accent: "#aa2266" },
  });
});

test("imported themes with CSS ask before applying the CSS", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await start(page);
  const dialog = await openSettings(page);
  await page.getByLabel("Import theme file").setInputFiles({
    name: "dusk.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 1,
        name: "Dusk",
        light: { canvas: "#f4f1ff", accent: "#5b3fd1" },
        dark: { canvas: "#15121f", accent: "#a993ff" },
        css: ".brand { letter-spacing: 4px; }",
      }),
    ),
  });
  await expect(dialog.getByText(/includes custom CSS/)).toBeVisible();
  await dialog.getByRole("button", { name: "Import colors only" }).click();
  await expect(dialog.getByRole("radio", { name: /Dusk/ })).toBeChecked();
  await expect.poll(() => cssVar(page, "--primary")).toBe("#5b3fd1");
  await expect(dialog.getByRole("textbox", { name: "Styles" })).toHaveValue("");

  await page.getByLabel("Import theme file").setInputFiles({
    name: "broken.json",
    mimeType: "application/json",
    buffer: Buffer.from("{nope"),
  });
  await expect(dialog.getByText(/Couldn't import the theme/)).toBeVisible();
});

test("custom CSS, fonts and text settings apply to the editor and persist", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Some words to measure.");
  const dialog = await openSettings(page);
  await dialog
    .getByRole("textbox", { name: "Styles" })
    .fill(".brand { letter-spacing: 7px; }");
  await expect(page.locator(".brand")).toHaveCSS("letter-spacing", "7px");

  await dialog.getByRole("tab", { name: "Appearance" }).click();
  await dialog.getByRole("combobox", { name: "Writing font" }).click();
  await page.getByRole("option", { name: "Monospace" }).click();
  await expect(page.locator(".writing-editor")).toHaveCSS(
    "font-family",
    /monospace/,
  );
  // Each list hands focus back to its button as it goes; wait for that.
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await dialog.getByRole("combobox", { name: "Interface font" }).click();
  await page.getByRole("option", { name: "Custom…" }).click();
  await expect(
    dialog.getByRole("combobox", { name: "Interface font" }),
  ).toBeFocused();
  await dialog
    .getByRole("textbox", { name: /Font family/ })
    .fill("Fira Sans; color: red");
  await expect(page.locator("body")).toHaveCSS(
    "font-family",
    /^"?Fira Sans color red"?, Inter/,
  );

  await dialog.getByRole("tab", { name: "Appearance" }).click();
  const size = dialog.getByRole("slider", { name: "Text size" });
  await size.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(size).toHaveAttribute("aria-valuenow", "22");
  await expect(page.locator(".writing-editor")).toHaveCSS("font-size", "22px");
  const width = dialog.getByRole("slider", { name: "Line width" });
  await width.focus();
  await page.keyboard.press("End");
  await expect(width).toHaveAttribute("aria-valuenow", "1000");
  await page.keyboard.press("Escape");
  await waitForSave(page);

  await page.reload();
  await expect(page.locator(".tiptap")).toHaveText("Some words to measure.");
  await expect(page.locator(".brand")).toHaveCSS("letter-spacing", "7px");
  await expect(page.locator(".writing-editor")).toHaveCSS("font-size", "22px");
  await expect(page.locator(".writing-editor")).toHaveCSS(
    "font-family",
    /monospace/,
  );
  const reopened = await openSettings(page);
  await reopened.getByRole("tab", { name: "Appearance" }).click();
  await reopened.getByRole("button", { name: "Reset fonts" }).click();
  await expect(page.locator(".writing-editor")).toHaveCSS(
    "font-family",
    /Literata/,
  );
});

test("backups carry appearance, and old backups without it still restore", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await start(page);
  await page.locator(".tiptap").fill("Themed writing.");
  const dialog = await openSettings(page);
  await dialog.getByRole("radio", { name: "Ember" }).check();
  await dialog.getByRole("tab", { name: "Storage and backup" }).click();
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Back up", exact: true }).click();
  const backup = JSON.parse(await downloaded(await pending));
  expect(backup.settings.appearance.theme).toBe("ember");
  expect(backup.docs[0].markdown).toBe("Themed writing.");

  // A workspace saved before appearance settings existed.
  const old = structuredClone(backup);
  delete old.settings.appearance;
  old.settings.fontSize = 24;
  old.docs[0].markdown = "Old writing.";
  delete old.docs[0].content;
  const restoreDownload = page.waitForEvent("download");
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "old.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(old)),
  });
  await restoreDownload;
  await expect(page.locator(".tiptap")).toHaveText("Old writing.");
  await expect.poll(() => cssVar(page, "--primary")).toBe("#1f1e1b");
  await expect(page.locator(".writing-editor")).toHaveCSS("font-size", "24px");

  // A backup with a damaged theme restores the writing with default colors.
  const damaged = structuredClone(backup);
  damaged.settings.appearance = { theme: 42, custom: "x", css: ["no"] };
  damaged.docs[0].markdown = "Damaged theme writing.";
  delete damaged.docs[0].content;
  const second = page.waitForEvent("download");
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "damaged.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(damaged)),
  });
  await second;
  await expect(page.locator(".tiptap")).toHaveText("Damaged theme writing.");
  await expect.poll(() => cssVar(page, "--primary")).toBe("#1f1e1b");
});

test("settings fit a phone screen in dark mode", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await startFollowingSystem(page, baseURL);
  await page.emulateMedia({ colorScheme: "dark" });
  await start(page);
  const dialog = await openSettings(page);
  const box = await dialog.boundingBox();
  expect(box!.width).toBeLessThanOrEqual(375);
  for (const tab of [
    "Appearance",
    "Storage and backup",
    "Keybindings",
    "AI",
    "About",
  ]) {
    await dialog.getByRole("tab", { name: tab }).click();
    // Nothing drawn reaches past the panel: no element and no line of
    // text. (A switch's larger tap area, an empty ::after, may.)
    const overflow = await page.evaluate(() => {
      const panel = document.querySelector(
        '[role="tabpanel"][data-state="active"]',
      )!;
      const edge = panel.getBoundingClientRect().left + panel.clientWidth;
      let right = 0;
      for (const el of panel.querySelectorAll("*"))
        if (!el.matches(".sr-only, .sr-only *"))
          right = Math.max(right, el.getBoundingClientRect().right);
      const text = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node; (node = text.nextNode());) {
        const parent = node.parentElement!;
        if (parent.closest(".sr-only")) continue;
        // Text cut short by its box ends there.
        if (getComputedStyle(parent).overflowX !== "visible") continue;
        range.selectNodeContents(node);
        right = Math.max(right, range.getBoundingClientRect().right);
      }
      return Math.round(right - edge);
    });
    expect(overflow, tab).toBeLessThanOrEqual(0);
  }
  await expect(page.locator("html")).toHaveClass(/dark/);
  await dialog.getByRole("button", { name: "Close settings" }).first().click();
  await expect(dialog).toBeHidden();
});

test("About shows the web app's version, the one the page names, and the licenses", async ({
  page,
}) => {
  await start(page);
  const version = await page
    .locator('meta[name="version"]')
    .getAttribute("content");
  // Counted from git (scripts/web-version.mjs), not package.json's: a real
  // version where git can tell, and "dev" in a copy without git, such as
  // the one the check sends to a Mac.
  expect(version).toBe(buildInfo().version);
  const dialog = await openSettings(page, "About");
  await expect(dialog.getByText(`Version ${version}`)).toBeVisible();

  // Faden's license and the third-party notices, shown in place: the
  // offline worker would answer an address of their own with the app.
  // An answer that isn't the licenses, such as the app's page for a missing
  // file, counts as not loaded.
  await page.route("**/licenses*.txt", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Faden</title>",
    }),
  );
  const show = dialog.getByRole("button", { name: "Licenses", exact: true });
  await expect(show).toHaveAttribute("aria-expanded", "false");
  await show.click();
  const text = dialog.getByRole("region", { name: "Licenses" });
  await expect(text).toHaveText(
    "The licenses couldn’t be loaded here. You can read them online: https://github.com/maxim-kich/faden/blob/main/THIRD_PARTY_NOTICES.md",
  );
  const hide = show;
  await expect(hide).toHaveAttribute("aria-expanded", "true");
  await hide.click();
  await expect(text).toHaveCount(0);

  // The next press tries again.
  await page.unroute("**/licenses*.txt");
  await show.click();
  await expect(text).toContainText("MIT License");
  await expect(text).toContainText("Third-party notices");
  await expect(text).toContainText("prosemirror-model");
  await hide.click();
  await expect(text).toHaveCount(0);
});

test("About links to the source code, opened in a new tab", async ({
  page,
}) => {
  // Answered here, so the test doesn't reach GitHub.
  await page.context().route("https://github.com/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Source</title>",
    }),
  );
  await start(page);
  const dialog = await openSettings(page, "About");
  const link = dialog.getByRole("link", { name: "Source code", exact: true });
  await expect(link).toHaveAttribute(
    "href",
    "https://github.com/maxim-kich/faden",
  );
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  // Reached and followed from the keyboard; the app stays where it was.
  await link.focus();
  await expect(link).toBeFocused();
  const [tab] = await Promise.all([
    page.waitForEvent("popup"),
    page.keyboard.press("Enter"),
  ]);
  await expect(tab).toHaveURL("https://github.com/maxim-kich/faden");
  await tab.close();
  await expect(dialog).toBeVisible();
});

test("a reload right after a change warns first, and staying saves the change", async ({
  page,
}) => {
  await page.clock.install();
  await start(page);
  const dialog = await openSettings(page);
  const savedSize = async () => (await savedWorkspace(page))?.settings.fontSize;
  // A slider's change waits for a pause; with time stopped, none comes.
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await dialog.getByRole("slider", { name: "Text size" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("html")).toHaveAttribute("data-settings-waiting");
  expect(await savedSize()).toBe(20);
  // The browser asks before leaving, and the change's save starts as it
  // asks. The writer stays: leaving anyway can cut that save off (seen in
  // WebKit).
  const warned = page.waitForEvent("dialog").then(async (dialog) => {
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
  });
  // Leaving ends the evaluation.
  const reload = page.evaluate(() => location.reload()).catch(() => {});
  await warned;
  await reload;
  // Saved with time still stopped: not by the pause.
  await expect.poll(savedSize).toBe(21);
  await page.clock.resume();
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.reload();
  await expect(page.locator(".writing-editor")).toHaveCSS("font-size", "21px");
  const again = await openSettings(page);
  await expect(
    again.getByRole("slider", { name: "Text size" }),
  ).toHaveAttribute("aria-valuenow", "21");
});

test("a restored backup wins over a settings edit still waiting to save, and its CSS stays off", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Current writing.");
  const dialog = await openSettings(page);
  await dialog.getByRole("tab", { name: "Storage and backup" }).click();
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Back up", exact: true }).click();
  const backup = JSON.parse(await downloaded(await pending));
  backup.settings.fontSize = 24;
  backup.settings.context = "Restored context";
  backup.settings.appearance.css = ".brand { letter-spacing: 9px; }";
  backup.docs[0].markdown = "Restored writing.";
  delete backup.docs[0].content;

  // Edit, then restore before the edit is saved.
  await dialog.getByRole("tab", { name: "Appearance" }).click();
  await dialog.getByRole("slider", { name: "Text size" }).focus();
  await page.keyboard.press("ArrowLeft");
  const before = page.waitForEvent("download");
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "restore.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  // The safety copy holds the workspace as it was just before the restore.
  const safety = JSON.parse(await downloaded(await before));
  expect(safety.docs[0].markdown).toBe("Current writing.");
  // …including the text size edit that hadn't been saved yet.
  expect(safety.settings.fontSize).toBe(19);
  // No edit is still waiting to be saved over the restore.
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-settings-waiting",
  );
  await settle(page);
  await expect(
    dialog.getByRole("slider", { name: "Text size" }),
  ).toHaveAttribute("aria-valuenow", "24");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator(".tiptap")).toHaveText("Restored writing.");
  await expect(page.locator(".writing-editor")).toHaveCSS("font-size", "24px");
  await expect(page.getByText(/This backup includes custom CSS/)).toBeVisible();
  // The banner draws on the error surface the palette checks against.
  const banner = await page.locator(".error-banner").evaluate((e) => {
    const probe = document.createElement("div");
    probe.style.background = "var(--error-surface)";
    document.body.append(probe);
    const expected = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const text = e.querySelector('[data-slot="alert-description"]')!;
    return {
      bg: getComputedStyle(e).backgroundColor,
      expected,
      color: getComputedStyle(text).color,
    };
  });
  expect(banner.bg).toBe(banner.expected);
  expect(banner.color).not.toMatch(/\/ 0\.9|, 0\.9\)/);
  await expect(page.locator(".brand")).not.toHaveCSS("letter-spacing", "9px");

  // Turning it on applies it.
  const reopened = await openSettings(page);
  await reopened.getByRole("tab", { name: "Appearance" }).click();
  await reopened.getByRole("switch", { name: "Apply custom CSS" }).click();
  await expect(page.locator(".brand")).toHaveCSS("letter-spacing", "9px");
  await page.keyboard.press("Escape");
  await waitForSave(page);
  const saved = JSON.parse(await backUp(page));
  expect(saved.settings.context).toBe("Restored context");
  expect(saved.settings.appearance.cssEnabled).toBe(true);
});

test("writing shortcuts wait while settings are open", async ({ page }) => {
  await start(page);
  const dialog = await openSettings(page);
  await page.keyboard.press("ControlOrMeta+o");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(dialog).toBeVisible();
  const scroller = dialog.locator("[data-settings-scroll]");
  await expect(
    dialog.getByRole("heading", { name: "Custom CSS" }),
  ).toBeVisible();
  await scroller.evaluate((e) => (e.scrollTop = e.scrollHeight));
  await expect
    .poll(() => scroller.evaluate((e) => e.scrollTop))
    .toBeGreaterThan(0);
  await expect(
    dialog.getByRole("button", { name: "Close settings" }).last(),
  ).toBeInViewport();
  const size = await (async () => {
    await dialog.getByRole("tab", { name: "Appearance" }).click();
    return dialog.getByRole("slider", { name: "Text size" });
  })();
  await expect(size).toHaveAttribute("aria-valuetext", "20 px");
});

test("custom CSS that hides things can be switched off by shortcut or safe mode", async ({
  page,
}) => {
  await start(page);
  const dialog = await openSettings(page);
  await dialog
    .getByRole("textbox", { name: "Styles" })
    .fill(".settings-dialog, .brand { visibility: hidden; }");
  await expect(page.locator(".brand")).toBeHidden();
  await page.keyboard.press("Escape");
  await waitForSave(page);

  await page.goto("/?safe");
  await expect(page.locator(".tiptap")).toBeVisible();
  await expect(page.getByText(/Safe mode: custom CSS is off/)).toBeVisible();
  await expect(page.locator(".brand")).toBeVisible();

  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await expect(page.locator(".brand")).toBeHidden();
  await page.keyboard.press("ControlOrMeta+Shift+Comma");
  await expect(page.locator(".brand")).toBeVisible();
  await expect(page.getByText(/Custom CSS is off/)).toBeVisible();
  const again = await openSettings(page);
  await expect(
    again.getByRole("switch", { name: "Apply custom CSS" }),
  ).not.toBeChecked();
});

test("an older workspace's untouched custom theme is replaced without asking, unless it is in use", async ({
  page,
  baseURL,
}) => {
  // The custom theme it was saved with, from before Faden's colors changed.
  const appearance = defaultAppearance();
  appearance.custom.light = {
    canvas: "#fcfbf8",
    accent: "#42694a",
    colors: {},
  };
  appearance.custom.dark = {
    canvas: "#1b1d1a",
    accent: "#8fbf98",
    colors: {},
  };
  await startEmpty(page, baseURL!, appearance);
  await start(page);
  const dialog = await openSettings(page);
  // While it is the theme in use, its colors were chosen: importing asks.
  await dialog.getByRole("radio", { name: /^Custom/ }).check();
  await page.getByLabel("Import theme file").setInputFiles({
    name: "plain.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({ name: "Plain", canvas: "#ffffff", accent: "#225588" }),
    ),
  });
  await expect(
    dialog.getByText(/replaces your custom theme “Custom”/),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  // So does starting it again from another theme.
  await dialog.getByRole("combobox", { name: "Copy colors from" }).click();
  await page.getByRole("option", { name: "Iris" }).click();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  // With another theme in use, nobody chose it.
  await dialog.getByRole("radio", { name: "Faden", exact: true }).check();
  await dialog.getByRole("button", { name: "Customize" }).click();
  await expect(
    dialog.getByRole("radio", { name: /Faden custom/ }),
  ).toBeChecked();
});

test("importing over a worked-on custom theme asks first", async ({ page }) => {
  await start(page);
  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "Customize" }).click();
  // Customize puts the focus in Name a frame later.
  await expect(dialog.getByRole("textbox", { name: "Name" })).toBeFocused();
  await dialog
    .getByRole("textbox", { name: "Accent (light)", exact: true })
    .fill("#aa2266");
  const file = {
    name: "plain.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({ name: "Plain", canvas: "#ffffff", accent: "#225588" }),
    ),
  };
  await page.getByLabel("Import theme file").setInputFiles(file);
  await expect(
    dialog.getByText(/replaces your custom theme “Faden custom”/),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(
    dialog.getByRole("radio", { name: /Faden custom/ }),
  ).toBeChecked();
  await page.getByLabel("Import theme file").setInputFiles(file);
  await dialog.getByRole("button", { name: "Replace custom theme" }).click();
  await expect(dialog.getByRole("radio", { name: /Plain/ })).toBeChecked();
  await dialog
    .getByRole("textbox", { name: "Accent (light)", exact: true })
    .fill("#336699");
  await expect(dialog.getByRole("status")).toContainText("Imported “Plain”");

  // Customizing a built-in over it asks too.
  await dialog.getByRole("radio", { name: "Ocean" }).check();
  await dialog.getByRole("button", { name: "Customize" }).click();
  await expect(
    dialog.getByText(/replaces your custom theme “Plain”/),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Replace" }).click();
  await expect(
    dialog.getByRole("radio", { name: /Ocean custom/ }),
  ).toBeChecked();
});

test("replacing a worked-on custom theme from Start from asks, and focus returns", async ({
  page,
}) => {
  await start(page);
  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "Customize" }).click();
  await expect(dialog.getByRole("textbox", { name: "Name" })).toBeFocused();
  await dialog
    .getByRole("textbox", { name: "Accent (light)", exact: true })
    .fill("#aa2266");
  await expect(dialog.getByText(/All \d+ checks pass/)).toBeVisible();
  await expect(dialog.getByText(/fine-tuned/)).toHaveCount(0);

  await dialog.getByRole("combobox", { name: "Copy colors from" }).click();
  await page.getByRole("option", { name: "Iris" }).click();
  // Prompts focus Cancel, so a held Enter can't confirm a replacement.
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    dialog.getByRole("combobox", { name: "Copy colors from" }),
  ).toBeFocused();
  await expect(
    dialog.getByRole("textbox", { name: "Accent (light)", exact: true }),
  ).toHaveValue("#aa2266");

  await dialog.getByRole("combobox", { name: "Copy colors from" }).click();
  await page.getByRole("option", { name: "Iris" }).click();
  await dialog.getByRole("button", { name: "Replace" }).click();
  await expect(
    dialog.getByRole("textbox", { name: "Accent (light)", exact: true }),
  ).toHaveValue("#7253b9");

  // Reset asks with Cancel focused; holding Enter doesn't reset.
  const reset = dialog.getByRole("button", { name: "Reset" });
  await reset.focus();
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(
    dialog.getByRole("radio", { name: /Faden custom/ }),
  ).toBeChecked();
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  if (await cancel.isVisible()) await cancel.click();
  await dialog.getByRole("radio", { name: "Dark" }).check();
  await dialog.getByRole("button", { name: "Reset" }).click();
  await dialog.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Reset" })).toBeFocused();
  await expect(dialog.getByRole("radio", { name: "Faden" })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: "Light" })).toBeChecked();
});

test("on a phone, Settings opened from the file sheet closes the sheet", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await start(page);
  await page.getByRole("button", { name: "Show files" }).click();
  const files = page.getByRole("dialog", { name: "Files" });
  await expect(files).toBeVisible();
  await files.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  await expect(files).toBeHidden();
  await dialog.getByRole("tab", { name: "Storage and backup" }).click();
  await dialog.getByRole("button", { name: "Restore" }).click();
  await expect(dialog).toBeHidden();
  await expect(files).toBeHidden();
});

test("CSS switched off inside Settings stays off from the first paint", async ({
  page,
}) => {
  await start(page);
  const dialog = await openSettings(page);
  await dialog
    .getByRole("textbox", { name: "Styles" })
    .fill(".settings-dialog, .brand { visibility: hidden; }");
  await expect(dialog).toBeHidden();
  // The shortcut works while Settings is open, even when CSS hides it.
  await page.keyboard.press("ControlOrMeta+Shift+Comma");
  await expect(page.locator(".brand")).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("switch", { name: "Apply custom CSS" }),
  ).not.toBeChecked();
  await waitForSave(page);
  // Reload with Settings still open: the startup cache must not bring it back.
  const cached = await page.evaluate(() =>
    localStorage.getItem("margin.appearance.v1"),
  );
  expect(JSON.parse(cached!).settings.cssEnabled).toBe(false);
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  await expect(page.locator(".brand")).toBeVisible();
});

test("a long CSS line in an imported theme doesn't widen Settings on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await start(page);
  const dialog = await openSettings(page);
  await page.getByLabel("Import theme file").setInputFiles({
    name: "long.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        name: "Long",
        canvas: "#ffffff",
        accent: "#225588",
        css: `.x{background:url(data:image/png;base64,${"A".repeat(400)})}`,
      }),
    ),
  });
  await expect(dialog.getByRole("alertdialog")).toBeVisible();
  const overflow = await dialog
    .locator("[data-settings-scroll]")
    .evaluate((e) => e.scrollWidth - e.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

for (const width of [640, 700, 820]) {
  test(`nothing in Settings is clipped at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await start(page);
    const dialog = await openSettings(page);
    await dialog.getByRole("button", { name: "Customize" }).click();
    await dialog
      .getByRole("button", { name: /Fine-tune individual colors/ })
      .click();
    for (const tab of [
      "Appearance",
      "Storage and backup",
      "Keybindings",
      "About",
    ]) {
      await dialog.getByRole("tab", { name: tab }).click();
      const box = (await dialog.boundingBox())!;
      const close = (await dialog
        .getByRole("button", { name: "Close settings" })
        .last()
        .boundingBox())!;
      expect(close.x + close.width, tab).toBeLessThanOrEqual(box.x + box.width);
      const overflow = await dialog
        .locator("[data-settings-scroll]")
        .evaluate((e) => e.scrollWidth - e.clientWidth);
      expect(overflow, tab).toBeLessThanOrEqual(0);
    }
  });
}

test("importing CSS over your own CSS warns and offers a copy", async ({
  page,
}) => {
  await start(page);
  const dialog = await openSettings(page);
  await dialog
    .getByRole("textbox", { name: "Styles" })
    .fill(".brand { color: red; }");
  await page.getByLabel("Import theme file").setInputFiles({
    name: "css.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        name: "Styled",
        canvas: "#ffffff",
        accent: "#225588",
        css: ".brand{}",
      }),
    ),
  });
  await expect(
    dialog.getByText(/replaces your current custom CSS/),
  ).toBeVisible();
  const pending = page.waitForEvent("download");
  await dialog
    .getByRole("button", { name: "Download your current CSS" })
    .click();
  const css = await downloaded(await pending);
  expect(css).toBe(".brand { color: red; }");
  await dialog.getByRole("button", { name: "Import colors only" }).click();
  await expect(dialog.getByRole("textbox", { name: "Styles" })).toHaveValue(
    ".brand { color: red; }",
  );
});

test("highlighted delete actions in menus show a visible outline", async ({
  page,
  baseURL,
}) => {
  await startFollowingSystem(page, baseURL);
  await page.emulateMedia({ colorScheme: "dark" });
  await start(page);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByRole("button", { name: "File menu", exact: true }).click();
  const item = page.getByRole("menuitem", { name: "Delete file" });
  await keysMode(page);
  await item.focus();
  await expect(item).toHaveCSS("outline-style", "solid");
  await expect(item).toHaveCSS("outline-width", "1px");
});

test("an import that finishes reading after a new edit still asks first", async ({
  page,
}) => {
  await start(page);
  // Hold theme file reads until the test lets them go.
  await page.evaluate(() => {
    const read = File.prototype.text;
    (window as any).__release = null;
    File.prototype.text = function () {
      return new Promise((resolve) => {
        (window as any).__release = () => resolve(read.call(this));
      });
    };
  });
  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "Customize" }).click();
  await page.getByLabel("Import theme file").setInputFiles({
    name: "slow.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({ name: "Slow", canvas: "#ffffff", accent: "#222222" }),
    ),
  });
  await dialog
    .getByRole("textbox", { name: "Accent (light)", exact: true })
    .fill("#224466");
  await page.evaluate(() => (window as any).__release());
  await expect(dialog.getByText(/replaces your custom theme/)).toBeVisible();
  await expect(
    dialog.getByRole("textbox", { name: "Accent (light)", exact: true }),
  ).toHaveValue("#224466");
});

test("icon buttons show a solid focus outline from the keyboard", async ({
  page,
}) => {
  await start(page);
  const gear = page.getByRole("button", { name: "Settings" });
  await keysMode(page);
  await gear.focus();
  await expect(gear).toHaveCSS("outline-style", "solid");
  await expect(gear).toHaveCSS("outline-width", "2px");
});

test("an import still reading when you leave Appearance is dropped", async ({
  page,
}) => {
  await start(page);
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = function () {
      return new Promise((resolve) => {
        (window as any).__release = () => resolve(read.call(this));
      });
    };
  });
  const dialog = await openSettings(page);
  await page.getByLabel("Import theme file").setInputFiles({
    name: "late.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({ name: "Late", canvas: "#ffffff", accent: "#222222" }),
    ),
  });
  await dialog.getByRole("tab", { name: "About" }).click();
  await page.evaluate(() => (window as any).__release());
  await page.waitForTimeout(200);
  await dialog.getByRole("tab", { name: "Appearance" }).click();
  await expect(dialog.getByRole("radio", { name: "Faden" })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: /Late/ })).toHaveCount(0);
});

test("in forced colors, tiles and switches still show their state", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await page.emulateMedia({ forcedColors: "active" });
  await start(page);
  const dialog = await openSettings(page);
  const tile = (name: string) =>
    dialog.locator("label", { has: page.getByRole("radio", { name }) });
  const outline = (name: string) =>
    tile(name).evaluate((e) => getComputedStyle(e).outlineStyle);
  expect(await outline("Light")).toBe("solid");
  expect(await outline("System")).not.toBe("solid");
  await expect(
    dialog.getByRole("tab", { name: "Appearance", selected: true }),
  ).toHaveCSS("outline-style", "solid");
  await expect(
    dialog.getByRole("tab", { name: "Appearance", selected: true }),
  ).toHaveCSS("outline-width", "2px");
  await expect(dialog.getByRole("tab", { name: "About" })).not.toHaveCSS(
    "outline-style",
    "solid",
  );
  const toggle = dialog.getByRole("switch", { name: "Apply custom CSS" });
  // Unchecked, the track is the system canvas; keyboard focus is Highlight.
  await keysMode(page);
  await toggle.focus();
  await expect(toggle).toHaveCSS("outline-style", "solid");
  const colors = await toggle.evaluate((e) => ({
    track: getComputedStyle(e).backgroundColor,
    thumb: getComputedStyle(e.firstElementChild!).backgroundColor,
  }));
  expect(colors.thumb).not.toBe(colors.track);
  await dialog.getByRole("tab", { name: "Appearance" }).click();
  const range = dialog.locator('[data-slot="slider-range"]').first();
  const track = dialog.locator('[data-slot="slider-track"]').first();
  await expect(track).toHaveCSS("border-top-style", "solid");
  const rangeColor = await range.evaluate(
    (e) => getComputedStyle(e).backgroundColor,
  );
  const canvas = await page.evaluate(
    () => getComputedStyle(document.body).backgroundColor,
  );
  expect(rangeColor).not.toBe(canvas);
});

test("of two imports in flight, the newer one wins", async ({ page }) => {
  await start(page);
  await page.evaluate(() => {
    const read = File.prototype.text;
    (window as any).__reads = [];
    File.prototype.text = function () {
      return new Promise((resolve) => {
        (window as any).__reads.push(() => resolve(read.call(this)));
      });
    };
  });
  const dialog = await openSettings(page);
  const theme = (name: string, accent: string) => ({
    name: `${name}.json`,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ name, canvas: "#ffffff", accent })),
  });
  await page
    .getByLabel("Import theme file")
    .setInputFiles(theme("Older", "#111111"));
  await page
    .getByLabel("Import theme file")
    .setInputFiles(theme("Newer", "#222222"));
  await page.evaluate(() => (window as any).__reads[1]());
  await expect(dialog.getByRole("radio", { name: /Newer/ })).toBeChecked();
  await page.evaluate(() => (window as any).__reads[0]());
  await page.waitForTimeout(200);
  await expect(dialog.getByRole("radio", { name: /Newer/ })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: /Older/ })).toHaveCount(0);
});

test("a long theme name keeps the import warning on a phone screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await start(page);
  const dialog = await openSettings(page);
  await page.getByLabel("Import theme file").setInputFiles({
    name: "long-name.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        name: "W".repeat(40),
        canvas: "#ffffff",
        accent: "#225588",
        css: ".brand{}",
      }),
    ),
  });
  await expect(dialog.getByRole("alertdialog")).toBeVisible();
  const overflow = await dialog
    .locator("[data-settings-scroll]")
    .evaluate((e) => e.scrollWidth - e.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("a long custom theme name in its tile doesn't widen Settings", async ({
  browser,
}) => {
  for (const width of [320, 1280]) {
    // A fresh context per width, so the first import isn't saved for the next.
    const context = await browser.newContext({
      viewport: { width, height: 760 },
    });
    const page = await context.newPage();
    await start(page);
    const dialog = await openSettings(page);
    await page.getByLabel("Import theme file").setInputFiles({
      name: `wide-${width}.json`,
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          name: "W".repeat(40),
          canvas: "#ffffff",
          accent: "#225588",
        }),
      ),
    });
    await expect(dialog.getByRole("radio", { name: /WWWW/ })).toBeChecked();
    const overflow = await dialog
      .locator("[data-settings-scroll]")
      .evaluate((e) => e.scrollWidth - e.clientWidth);
    expect(overflow, `${width}px`).toBeLessThanOrEqual(0);
    await context.close();
  }
});

test("an older import that fails after a newer one shows no stray error", async ({
  page,
}) => {
  await start(page);
  await page.evaluate(() => {
    const read = File.prototype.text;
    (window as any).__reads = [];
    File.prototype.text = function () {
      return new Promise((resolve) => {
        (window as any).__reads.push(() => resolve(read.call(this)));
      });
    };
  });
  const dialog = await openSettings(page);
  await page.getByLabel("Import theme file").setInputFiles({
    name: "broken.json",
    mimeType: "application/json",
    buffer: Buffer.from("{not json"),
  });
  await page.getByLabel("Import theme file").setInputFiles({
    name: "good.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({ name: "Good", canvas: "#ffffff", accent: "#225588" }),
    ),
  });
  await page.evaluate(() => (window as any).__reads[1]());
  await expect(dialog.getByRole("status")).toContainText("Imported “Good”");
  await page.evaluate(() => (window as any).__reads[0]());
  await page.waitForTimeout(200);
  await expect(dialog.getByText(/Couldn't import/)).toHaveCount(0);
  await expect(dialog.getByRole("status")).toContainText("Imported “Good”");
});

test("a three-digit color typed just before Escape is kept", async ({
  page,
}) => {
  await start(page);
  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "Customize" }).click();
  // Customize puts the focus in Name a frame later.
  await expect(dialog.getByRole("textbox", { name: "Name" })).toBeFocused();
  const field = dialog.getByRole("textbox", {
    name: "Accent (light)",
    exact: true,
  });
  await field.selectText();
  await field.pressSequentially("#b37");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect.poll(() => cssVar(page, "--primary")).toBe("#bb3377");
  await waitForSave(page);
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  expect(await cssVar(page, "--primary")).toBe("#bb3377");
});

test("a three-digit color survives a reload while its field has focus", async ({
  page,
}) => {
  await start(page);
  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "Customize" }).click();
  // Customize puts the focus in Name a frame later.
  await expect(dialog.getByRole("textbox", { name: "Name" })).toBeFocused();
  const field = dialog.getByRole("textbox", {
    name: "Accent (light)",
    exact: true,
  });
  await field.selectText();
  await field.pressSequentially("#b37");
  await expect(field).toHaveValue("#b37");
  await expect(field).toBeFocused();
  await expect.poll(() => cssVar(page, "--primary")).toBe("#bb3377");
  // The field still has focus; the value saves without leaving it.
  await waitForSave(page);
  await expect(field).toBeFocused();
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  expect(await cssVar(page, "--primary")).toBe("#bb3377");
});

test("in forced colors, section marks and color tabs stay visible", async ({
  page,
  browserName,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  await start(page);
  await page.locator(".tiptap").click();
  await page.keyboard.type("# First");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Text.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("## Second");
  const mark = page.locator(".section-mark").first();
  await expect(mark).toBeVisible();
  const colors = await mark.evaluate((e) => ({
    mark: getComputedStyle(e.firstElementChild!).backgroundColor,
    canvas: getComputedStyle(document.body).backgroundColor,
  }));
  expect(colors.mark).not.toBe(colors.canvas);
  // The system's colors, not the theme's: the current section's mark stands
  // out from the rest.
  const system = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.cssText = "forced-color-adjust: none";
    document.body.append(probe);
    const [text, highlight] = ["CanvasText", "Highlight"].map((color) => {
      probe.style.backgroundColor = color;
      return getComputedStyle(probe).backgroundColor;
    });
    probe.remove();
    return { text, highlight };
  });
  await expect(
    page.locator(".section-mark:not([aria-current]) > span"),
  ).toHaveCSS("background-color", system.text);
  await expect(page.locator(".section-mark[aria-current] > span")).toHaveCSS(
    "background-color",
    system.highlight,
  );
  // Firefox doesn't treat focus() after a click as :focus-visible.
  if (browserName === "chromium") {
    await keysMode(page);
    await mark.focus();
    await expect(mark).toHaveCSS("outline-style", "solid");
  }

  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "Customize" }).click();
  await expect(
    dialog.getByRole("tab", { name: "Light colors", selected: true }),
  ).toHaveCSS("outline-style", "solid");
  await expect(dialog.getByRole("tab", { name: "Dark colors" })).not.toHaveCSS(
    "outline-style",
    "solid",
  );
});

test("ghost buttons and inactive section marks stay readable", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await start(page);
  await page.locator(".tiptap").click();
  await page.keyboard.type("# First");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Text.");
  await page.keyboard.press("Enter");
  await page.keyboard.type("## Second");
  const ratio = await page.evaluate(() => {
    const rgb = (c: string) => c.match(/\d+/g)!.slice(0, 3).map(Number);
    const lum = (c: string) => {
      const [r, g, b] = rgb(c).map((v) => {
        v /= 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const marks = [
      ...document.querySelectorAll(".section-mark:not([aria-current]) > span"),
    ];
    const bg = getComputedStyle(
      document.querySelector(".main")!,
    ).backgroundColor;
    const page = getComputedStyle(document.body).backgroundColor;
    const fill = marks.length
      ? getComputedStyle(marks[0]).backgroundColor
      : page;
    const [a, b] = [lum(fill), lum(bg === "rgba(0, 0, 0, 0)" ? page : bg)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  expect(ratio).toBeGreaterThanOrEqual(3);

  const dialog = await openSettings(page);
  const exportButton = dialog.getByRole("button", { name: "Export" });
  await exportButton.hover();
  // The hovered label is the full accent-foreground color, no transparency.
  const colors = await exportButton.evaluate((e) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--accent-foreground)";
    document.body.append(probe);
    const expected = getComputedStyle(probe).color;
    probe.remove();
    return { actual: getComputedStyle(e).color, expected };
  });
  await expect
    .poll(() => exportButton.evaluate((e) => getComputedStyle(e).color))
    .toBe(colors.expected);
});

test("cached custom CSS can't hide the recovery screen", async ({ page }) => {
  await start(page);
  // Let the first autosave finish so it can't overwrite the broken workspace.
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  // A cached style that hides everything, and writing that can't load: its
  // settings record is gone.
  await page.evaluate(async () => {
    localStorage.setItem(
      "margin.appearance.v1",
      JSON.stringify({
        settings: {
          css: "main { display: none !important; }",
          cssEnabled: true,
        },
        fontSize: 20,
      }),
    );
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("keyval-store");
      open.onsuccess = () => {
        const tx = open.result.transaction("keyval", "readwrite");
        tx.objectStore("keyval").delete("faden.w.test-workspace.settings");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      };
      open.onerror = () => reject(open.error);
    });
  });
  await page.reload();
  await expect(page.locator("main.recovery")).toBeVisible();
  const cached = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("margin.appearance.v1")!),
  );
  expect(cached.settings.cssEnabled).toBe(false);
});

test("turning off CSS while the workspace loads sticks", async ({ page }) => {
  await start(page);
  const dialog = await openSettings(page);
  await dialog
    .getByRole("textbox", { name: "Styles" })
    .fill(".brand { visibility: hidden; }");
  await page.keyboard.press("Escape");
  await waitForSave(page);
  await holdWorkspaceReads(page);
  await page.reload();
  await expect(page.getByText("Opening your writing…")).toBeVisible();
  // The line shows before the first read starts, which is then held.
  await page.waitForFunction(() => !!(window as any).__release);
  await page.keyboard.press("ControlOrMeta+Shift+Comma");
  await page.evaluate(() => (window as any).__release());
  await expect(page.locator(".tiptap")).toBeVisible();
  await expect(page.locator(".brand")).toBeVisible();
  await expect(page.getByText(/Custom CSS is off/)).toBeVisible();
  await waitForSave(page);
  const cached = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("margin.appearance.v1")!),
  );
  expect(cached.settings.cssEnabled).toBe(false);
});

test("links in the writing are underlined", async ({ page }) => {
  await start(page);
  await page.evaluate(() => {
    const link = document.createElement("a");
    link.href = "https://example.com";
    link.textContent = "probe";
    document.querySelector(".tiptap")!.append(link);
  });
  await expect(page.locator(".tiptap a").last()).toHaveCSS(
    "text-decoration-line",
    "underline",
  );
});

test("the active section is marked and each section opens at its top", async ({
  page,
}) => {
  // Short enough that Fonts overflows, so a missing reset would show.
  await page.setViewportSize({ width: 1280, height: 400 });
  await start(page);
  const dialog = await openSettings(page);
  const active = dialog.getByRole("tab", {
    name: "Appearance",
    selected: true,
  });
  // Filled, in the panels' medium weight.
  await expect(active).toHaveCSS("font-weight", "500");
  await expect(active).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const scroller = dialog.locator("[data-settings-scroll]");
  await expect(
    dialog.getByRole("heading", { name: "Custom CSS" }),
  ).toBeVisible();
  await scroller.evaluate((e) => (e.scrollTop = e.scrollHeight));
  await expect
    .poll(() => scroller.evaluate((e) => e.scrollTop))
    .toBeGreaterThan(0);
  await dialog.getByRole("tab", { name: "About" }).click();
  await expect.poll(() => scroller.evaluate((e) => e.scrollTop)).toBe(0);
});

test("in forced colors, selected table cells use the selection colors", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  await start(page);
  const colors = await page.evaluate(() => {
    const cell = document.createElement("td");
    cell.className = "selectedCell";
    cell.innerHTML = 'cell <a href="#x">link</a> <code>code</code>';
    const table = document.createElement("table");
    table.append(document.createElement("tr"));
    table.firstElementChild!.append(cell);
    document.querySelector(".tiptap")!.append(table);
    const result = {
      cell: getComputedStyle(cell).backgroundColor,
      canvas: getComputedStyle(document.body).backgroundColor,
      text: getComputedStyle(cell).color,
      link: getComputedStyle(cell.querySelector("a")!).color,
      code: getComputedStyle(cell.querySelector("code")!).color,
      codeFill: getComputedStyle(cell.querySelector("code")!).backgroundColor,
    };
    table.remove();
    return result;
  });
  expect(colors.cell).not.toBe(colors.canvas);
  expect(colors.text).not.toBe(colors.cell);
  expect(colors.link).toBe(colors.text);
  expect(colors.code).toBe(colors.text);
  expect(colors.codeFill).toBe("rgba(0, 0, 0, 0)");
});

test("turning off CSS between two startup reads sticks", async ({ page }) => {
  await start(page);
  const dialog = await openSettings(page);
  await dialog
    .getByRole("textbox", { name: "Styles" })
    .fill(".brand { visibility: hidden; }");
  await page.keyboard.press("Escape");
  await waitForSave(page);
  await holdWorkspaceReads(page);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => (window as any).__holds?.length))
    .toBe(1);
  await page.evaluate(() => (window as any).__releaseAt(0));
  await expect(page.locator(".tiptap")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+Comma");
  await expect(page.locator(".brand")).toBeVisible();
  // Newer writing is saved: the second startup load reuses the first and
  // reads nothing again.
  await page.locator(".tiptap").fill("Written after the first read.");
  await waitForSave(page);
  expect(await page.evaluate(() => (window as any).__holds.length)).toBe(1);
  await expect(page.locator(".tiptap")).toHaveText(
    "Written after the first read.",
  );
  await expect(page.locator(".brand")).toBeVisible();
  const stored = (await savedWorkspace(page)).docs[0].markdown;
  expect(stored).toBe("Written after the first read.");
  const cached = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("margin.appearance.v1")!),
  );
  expect(cached.settings.cssEnabled).toBe(false);
});

test("a second startup load reads nothing again and changes nothing on screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await start(page);
  const dialog = await openSettings(page);
  await dialog.getByRole("tab", { name: "Appearance" }).click();
  await dialog
    .getByRole("switch", { name: "Open to the file list on phones" })
    .click();
  await dialog.getByRole("button", { name: "Close settings" }).first().click();
  await waitForSave(page);
  await holdWorkspaceReads(page);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => (window as any).__holds?.length))
    .toBe(1);
  await page.evaluate(() => (window as any).__releaseAt(0));
  const files = page.getByRole("dialog", { name: "Files" });
  await expect(files).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(files).toBeHidden();
  await page.locator(".tiptap").fill("A draft in progress.");
  // The second load reuses the first, so no late read can reopen the files
  // or show the recovery screen. Waits to show that nothing reads again.
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as any).__holds.length)).toBe(1);
  await expect(files).toBeHidden();
  await expect(page.locator("main.recovery")).toHaveCount(0);
  await expect(page.locator(".tiptap")).toHaveText("A draft in progress.");
});

// The writing opened after it is older than what is stored. The tab takes
// the newer over by itself: an edit made before that is refused, and one made
// after it changes the newer writing, which the page then shows.
for (const taken of [false, true])
  test(`a download from the recovery screen never lets the writing opened after it save over newer writing${taken ? ", which this tab then takes over" : ""}`, async ({
    page,
    context,
  }) => {
    await keepSavesQuiet(context);
    await start(page);
    await page.locator(".tiptap").fill("Older.");
    await waitForSave(page);
    await holdWorkspaceReads(page);
    // Kept from taking it over, so that the edit comes first.
    if (!taken) await page.route(/\/otherTabs\b/, (route) => route.abort());
    await page.reload();
    await expect
      .poll(() => page.evaluate(() => (window as any).__holds?.length))
      .toBe(1);
    // The first startup read fails; the second reads "Older." and waits.
    await page.evaluate(() => (window as any).__releaseAt(0, true));
    await expect(page.locator("main.recovery")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => (window as any).__holds?.length))
      .toBe(2);
    // Another tab saves newer writing meanwhile.
    const other = await context.newPage();
    await start(other);
    await other.locator(".tiptap").fill("Newer.");
    await waitForSave(other);
    await other.close();
    // The download reads what is saved now, after the held read opens.
    const download = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Download saved workspace" })
      .click();
    await page.evaluate(() => (window as any).__releaseAt(1));
    await download;
    if (taken) {
      const writing = page.locator(".tiptap");
      await expect(writing).toHaveText("Newer.");
      await writing.fill("Newer, edited.");
      await waitForSave(page);
      const text = async () => (await savedWorkspace(page)).docs[0].markdown;
      expect(await text()).toBe("Newer, edited.");
      // Undo brings back what the other tab wrote.
      await page.keyboard.press("ControlOrMeta+z");
      await expect(writing).toHaveText("Newer.");
      await waitForSave(page);
      expect(await text()).toBe("Newer.");
      return;
    }
    await expect(page.locator(".tiptap")).toHaveText("Older.");
    await page.locator(".tiptap").fill("Older, edited.");
    await expect(page.locator(".save-indicator")).toHaveText("Not saved");
    await expect(page.getByRole("alert")).toContainText(
      "newer writing was saved in another tab or window",
    );
    const stored = (await savedWorkspace(page)).docs[0].markdown;
    expect(stored).toBe("Newer.");
  });

test("a failed first startup read followed by a good one opens the writing", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Saved writing.");
  await waitForSave(page);
  await holdWorkspaceReads(page);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => (window as any).__holds?.length))
    .toBe(1);
  await page.evaluate(() => (window as any).__releaseAt(0, true));
  await expect(page.locator("main.recovery")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as any).__holds?.length))
    .toBe(2);
  await page.evaluate(() => (window as any).__releaseAt(1));
  await expect(page.locator(".tiptap")).toHaveText("Saved writing.");
  await expect(page.locator("main.recovery")).toHaveCount(0);
});

test("of two restores in flight, the later one wins", async ({ page }) => {
  await start(page);
  await page.locator(".tiptap").fill("Current.");
  const backup = JSON.parse(await backUp(page));
  const variant = (markdown: string) => {
    const copy = structuredClone(backup);
    copy.docs[0].markdown = markdown;
    delete copy.docs[0].content;
    return Buffer.from(JSON.stringify(copy));
  };
  // Hold file reads so the first restore finishes last.
  await page.evaluate(() => {
    const read = File.prototype.text;
    (window as any).__reads = [];
    File.prototype.text = function () {
      return new Promise((resolve) => {
        (window as any).__reads.push(() => resolve(read.call(this)));
      });
    };
  });
  const input = page.locator('input[accept=".json"]');
  await input.setInputFiles({
    name: "a.json",
    mimeType: "application/json",
    buffer: variant("Backup A."),
  });
  await input.setInputFiles({
    name: "b.json",
    mimeType: "application/json",
    buffer: variant("Backup B."),
  });
  await page.evaluate(() => (window as any).__reads[1]());
  await expect(page.locator(".tiptap")).toHaveText("Backup B.");
  await page.evaluate(() => (window as any).__reads[0]());
  await page.waitForTimeout(300);
  await expect(page.locator(".tiptap")).toHaveText("Backup B.");
});

test("a slow Markdown import adds to a backup restored meanwhile", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Before restore.");
  const backup = JSON.parse(await backUp(page));
  backup.docs[0].markdown = "Restored writing.";
  backup.docs[0].title = "Restored";
  delete backup.docs[0].content;
  // Hold the Markdown file read until the restore has finished.
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      return new Promise((resolve) => {
        (window as any).__releaseImport = () => resolve(read.call(this));
      });
    };
  });
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "Imported.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("Imported text."),
    });
  const safety = page.waitForEvent("download");
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "restore.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await safety;
  await expect(page.locator(".tiptap")).toHaveText("Restored writing.");
  await page.evaluate(() => (window as any).__releaseImport());
  await expect(page.locator(".tiptap")).toHaveText("Imported text.");
  // The restored document is still there next to the imported one.
  await expect(
    page.getByRole("navigation", { name: "Documents" }).getByText("Restored"),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Documents" }).getByText("Untitled"),
  ).toHaveCount(0);
});

// Both reads finish in the same moment. Whichever applies last, the restored
// workspace must be there and the pre-restore document must not come back
// (an import applied before the restore is replaced, as a restore should,
// and kept in faden-before-restore.json).
test("an import and a restore finishing together never lose the restore", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Before restore.");
  const backup = JSON.parse(await backUp(page));
  backup.docs[0].markdown = "Restored writing.";
  backup.docs[0].title = "Restored";
  delete backup.docs[0].content;
  // Hold both reads, then let them finish in the same moment.
  await page.evaluate(() => {
    const text = File.prototype.text;
    const buffer = File.prototype.arrayBuffer;
    (window as any).__held = [];
    File.prototype.text = function () {
      return new Promise((resolve) =>
        (window as any).__held.push(() => resolve(text.call(this))),
      );
    };
    File.prototype.arrayBuffer = function () {
      return new Promise((resolve) =>
        (window as any).__held.push(() => resolve(buffer.call(this))),
      );
    };
  });
  const safety = page.waitForEvent("download");
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "restore.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "Imported.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("Imported text."),
    });
  await expect
    .poll(() => page.evaluate(() => (window as any).__held.length))
    .toBe(2);
  await page.evaluate(() =>
    (window as any).__held.forEach((go: () => void) => go()),
  );
  await safety;
  const documents = page.getByRole("navigation", { name: "Documents" });
  await expect(documents.getByText("Restored")).toBeVisible();
  await expect(documents.getByText("Untitled")).toHaveCount(0);
});

test("a good restore clears an earlier restore's error", async ({ page }) => {
  await start(page);
  const input = page.locator('input[accept=".json"]');
  await input.setInputFiles({
    name: "bad.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await expect(
    page.getByText(/invalid or unsupported workspace/),
  ).toBeVisible();
  const backup = await backUp(page);
  const safety = page.waitForEvent("download");
  await input.setInputFiles({
    name: "good.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  await safety;
  await expect(page.getByText(/invalid or unsupported workspace/)).toHaveCount(
    0,
  );
});

test("an edit made as an import or restore finishes isn't lost", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Start.");
  await waitForSave(page);
  const backup = JSON.parse(await backUp(page));
  await page.evaluate(() => {
    const text = File.prototype.text;
    const buffer = File.prototype.arrayBuffer;
    File.prototype.text = function () {
      return new Promise((resolve) => {
        (window as any).__release = () => resolve(text.call(this));
      });
    };
    File.prototype.arrayBuffer = function () {
      return new Promise((resolve) => {
        (window as any).__release = () => resolve(buffer.call(this));
      });
    };
  });
  const typeAndRelease = () =>
    page.evaluate(() => {
      // The edit and the finished read land in the same browser task.
      // Through the editor's API, like an edit outside a discrete DOM event.
      const editor = (document.querySelector(".tiptap") as any).editor;
      // At the text's end, wherever the caret is: the test is about the edit
      // surviving, not about where a click left the caret.
      editor.commands.insertContentAt(
        editor.state.doc.content.size - 1,
        " Late edit.",
      );
      (window as any).__release();
    });

  // Import: the edited document keeps the edit.
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({
      name: "Imported.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("Imported text."),
    });
  await typeAndRelease();
  await expect(page.locator(".tiptap")).toHaveText("Imported text.");
  await page
    .getByRole("navigation", { name: "Documents" })
    .getByText("Untitled")
    .click();
  await expect(page.locator(".tiptap")).toHaveText("Start. Late edit.");

  // Restore: the safety copy includes an edit made as the read finishes.
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  const safety = page.waitForEvent("download");
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "restore.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await typeAndRelease();
  const copy = JSON.parse(await downloaded(await safety));
  const untitled = copy.docs.find((d: any) => d.title === "Untitled");
  expect(untitled.markdown).toContain("Late edit. Late edit.");
});

test("the restore safety copy includes an edit React hasn't rendered yet", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Start.");
  await waitForSave(page);
  const backup = JSON.parse(await backUp(page));
  // Read the backup at once, but hand it over only when released.
  await page.evaluate(() => {
    const text = File.prototype.text;
    File.prototype.text = function () {
      const read = text.call(this);
      return new Promise((resolve) => {
        (window as any).__release = () => resolve(read);
      });
    };
  });
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  const safety = page.waitForEvent("download");
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "restore.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await page.evaluate(async () => {
    // Hold React's scheduled renders (they run through MessageChannel) so the
    // edit below is still queued when the restore runs.
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (...args: any[]) {
      setTimeout(() => post.apply(this, args as any), 150);
    };
    const editor = (document.querySelector(".tiptap") as any).editor;
    editor.commands.insertContent(" Queued edit.");
    (window as any).__release();
    await new Promise((resolve) => setTimeout(resolve, 400));
    MessagePort.prototype.postMessage = post;
  });
  const copy = JSON.parse(await downloaded(await safety));
  expect(copy.docs[0].markdown).toContain("Queued edit.");
});

test("two quick restores keep the copy of the workspace before both", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Original writing.");
  await waitForSave(page);
  const backup = JSON.parse(await backUp(page));
  const variant = (markdown: string) => {
    const copy = structuredClone(backup);
    copy.docs[0].markdown = markdown;
    delete copy.docs[0].content;
    return Buffer.from(JSON.stringify(copy));
  };
  await page.evaluate(() => {
    const text = File.prototype.text;
    (window as any).__reads = [];
    File.prototype.text = function () {
      const read = text.call(this);
      return new Promise((resolve) =>
        (window as any).__reads.push(() => resolve(read)),
      );
    };
  });
  const downloads: string[] = [];
  page.on("download", async (d) => downloads.push(await downloaded(d)));
  const input = page.locator('input[accept=".json"]');
  await input.setInputFiles({
    name: "a.json",
    mimeType: "application/json",
    buffer: variant("Backup A."),
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).__reads.length))
    .toBe(1);
  // Hold React's renders, accept restore A, then start and accept B before
  // anything renders.
  await page.evaluate(async () => {
    const post = MessagePort.prototype.postMessage;
    (window as any).__post = post;
    MessagePort.prototype.postMessage = function (...args: any[]) {
      setTimeout(() => post.apply(this, args as any), 2000);
    };
    (window as any).__reads[0]();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await input.setInputFiles({
    name: "b.json",
    mimeType: "application/json",
    buffer: variant("Backup B."),
  });
  await page.evaluate(async () => {
    while ((window as any).__reads.length < 2)
      await new Promise((resolve) => setTimeout(resolve, 5));
    (window as any).__reads[1]();
    await new Promise((resolve) => setTimeout(resolve, 20));
    MessagePort.prototype.postMessage = (window as any).__post;
  });
  await expect(page.locator(".tiptap")).toHaveText("Backup B.");
  await expect.poll(() => downloads.length).toBeGreaterThan(0);
  const copies = downloads.map((d) => JSON.parse(d).docs[0].markdown);
  expect(copies).toContain("Original writing.");
});

test("the CSS shortcut pressed as a restore lands keeps CSS off", async ({
  page,
}) => {
  await start(page);
  const dialog = await openSettings(page);
  await dialog
    .getByRole("textbox", { name: "Styles" })
    .fill(".brand { letter-spacing: 6px; }");
  await page.keyboard.press("Escape");
  await waitForSave(page);
  // A backup with the same CSS, so a restore alone would keep it on.
  const backup = await backUp(page);
  await page.evaluate(() => {
    const text = File.prototype.text;
    File.prototype.text = function () {
      const read = text.call(this);
      return new Promise((resolve) => {
        (window as any).__release = () => resolve(read);
      });
    };
  });
  const safety = page.waitForEvent("download");
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "same.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  await page.evaluate(() => {
    // The shortcut and the finished read land in the same moment.
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "<",
        code: "Comma",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    (window as any).__release();
  });
  await safety;
  await expect(page.locator(".brand")).not.toHaveCSS("letter-spacing", "6px");
  await waitForSave(page);
  const cached = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("margin.appearance.v1")!),
  );
  expect(cached.settings.cssEnabled).toBe(false);
});

test("text selection in Settings fields uses the theme's selection color", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Reads ::selection styles");
  await start(page);
  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "Customize" }).click();
  const colors = await dialog
    .getByRole("textbox", { name: "Name" })
    .evaluate((e) => {
      // The page's own selection, as the writing shows it.
      const probe = document.createElement("span");
      document.body.append(probe);
      const expected = getComputedStyle(probe, "::selection").backgroundColor;
      probe.remove();
      return {
        actual: getComputedStyle(e, "::selection").backgroundColor,
        expected,
      };
    });
  expect(colors.actual).toBe(colors.expected);
});

/** Makes reading a chosen file wait for window.__readFile(). */
/** Counts the next start's finished file reads in window.__filesRead.
 *  Once one is counted, the restore that read the file has gone on as far
 *  as it can: waiting for storage. */
async function countFileReads(page: Page) {
  await page.addInitScript(() => {
    const text = Blob.prototype.text;
    Blob.prototype.text = async function () {
      const read = await text.call(this);
      (window as any).__filesRead = ((window as any).__filesRead ?? 0) + 1;
      return read;
    };
  });
}
async function holdFileReads(page: Page) {
  await page.addInitScript(() => {
    const text = Blob.prototype.text;
    Blob.prototype.text = function () {
      return new Promise<string>((resolve) => {
        (window as any).__readFile = () => resolve(text.call(this));
      });
    };
  });
}

test("a restore whose safety copy can't be saved keeps the writing", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Backed up.");
  const backup = await backUp(page);
  await page.locator(".tiptap").fill("Written since.");
  await page.evaluate(() => {
    URL.createObjectURL = () => {
      throw new Error("Downloads are blocked.");
    };
  });
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  await expect(page.getByText(/backup wasn’t restored/)).toBeVisible();
  await expect(page.locator(".tiptap")).toHaveText("Written since.");
  await waitForSave(page);
  await page.reload();
  await expect(page.locator(".tiptap")).toHaveText("Written since.");
});

test("a bad backup chosen on the recovery screen doesn't hide writing that opened meanwhile", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Saved writing.");
  await waitForSave(page);
  await holdWorkspaceReads(page);
  await holdFileReads(page);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => (window as any).__holds?.length))
    .toBe(1);
  await page.evaluate(() => (window as any).__releaseAt(0, true));
  await expect(page.locator("main.recovery")).toBeVisible();
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "bad.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).__holds?.length))
    .toBe(2);
  await page.evaluate(() => (window as any).__releaseAt(1));
  await expect(page.locator(".tiptap")).toHaveText("Saved writing.");
  await page.evaluate(() => (window as any).__readFile());
  await expect(
    page.getByText(/invalid or unsupported workspace/),
  ).toBeVisible();
  await expect(page.locator(".tiptap")).toHaveText("Saved writing.");
  await expect(page.locator("main.recovery")).toHaveCount(0);
});

test("a restore from the recovery screen copies the writing that opened meanwhile, once", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Backed up.");
  const backup = await backUp(page);
  await page.locator(".tiptap").fill("Saved writing.");
  await waitForSave(page);
  // Both startup reads, then the read of what the restore replaces.
  await holdWorkspaceReads(page, 3);
  await countFileReads(page);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => (window as any).__holds?.length))
    .toBe(1);
  await page.evaluate(() => (window as any).__releaseAt(0, true));
  await expect(page.locator("main.recovery")).toBeVisible();
  const copies: string[] = [];
  page.on("download", async (d) => copies.push(await downloaded(d)));
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).__holds?.length))
    .toBe(2);
  // The restore has read the backup and waits to read what is saved, behind
  // the second startup read.
  await expect
    .poll(() => page.evaluate(() => (window as any).__filesRead))
    .toBe(1);
  // The writing opens while the restore waits for its copy.
  await page.evaluate(() => (window as any).__releaseAt(1));
  await page.locator(".tiptap").fill("Written meanwhile.");
  await expect
    .poll(() => page.evaluate(() => (window as any).__holds?.length))
    .toBe(3);
  await page.evaluate(() => (window as any).__releaseAt(2));
  await expect(page.locator(".tiptap")).toHaveText("Backed up.");
  await page.waitForTimeout(500);
  expect(copies).toHaveLength(1);
  expect(JSON.parse(copies[0]).docs[0].markdown).toBe("Written meanwhile.");
});

test("added text in a version comparison is underlined in a color that shows", async ({
  page,
}) => {
  await start(page);
  const writing = page.locator(".tiptap");
  await writing.fill("The first draft.");
  const panel = page.getByRole("dialog", { name: "Version history" });
  await page.keyboard.press("ControlOrMeta+Alt+Shift+KeyH");
  await panel.getByRole("button", { name: "Save version" }).click();
  await page.getByRole("textbox", { name: "Version title" }).fill("Draft");
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await writing.fill("The second draft.");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await panel
    .getByRole("button", { name: /^Draft/ })
    .first()
    .click();
  await panel.getByRole("switch", { name: "Show changes" }).click();
  const added = page.locator(".version-diff ins").first();
  await expect(added).toBeVisible();
  const style = await added.evaluate((e) => {
    const s = getComputedStyle(e);
    return [s.textDecorationLine, s.textDecorationColor];
  });
  expect(style[0]).toBe("underline");
  expect(style[1]).toBe(
    await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.color = "var(--accent-visible)";
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    }),
  );
});

test("a safety copy that fails as it downloads replaces nothing, on screen or saved", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Backed up.");
  const backup = await backUp(page);
  await page.locator(".tiptap").fill("Written since.");
  await waitForSave(page);
  // Fails after the blob URL is made, as the download starts.
  await page.evaluate(() => {
    HTMLAnchorElement.prototype.click = () => {
      throw new Error("Downloads are blocked.");
    };
  });
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  await expect(page.getByText(/backup wasn’t restored/)).toBeVisible();
  await page.waitForTimeout(500);
  // Still the visual editor, with the writing as it was.
  await expect(page.locator(".tiptap")).toHaveText("Written since.");
  const stored = (await savedWorkspace(page)).docs[0].markdown;
  expect(stored).toBe("Written since.");
});

test("a recovery copy that can't be read doesn't ask when the writing opened meanwhile", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Backed up.");
  const backup = await backUp(page);
  await page.locator(".tiptap").fill("Saved writing.");
  await waitForSave(page);
  await holdWorkspaceReads(page, 3);
  await countFileReads(page);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => (window as any).__holds?.length))
    .toBe(1);
  await page.evaluate(() => (window as any).__releaseAt(0, true));
  await expect(page.locator("main.recovery")).toBeVisible();
  const prompts: string[] = [];
  page.on("dialog", (d) => {
    prompts.push(d.message());
    void d.dismiss();
  });
  const copies: string[] = [];
  page.on("download", async (d) => copies.push(await downloaded(d)));
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).__holds?.length))
    .toBe(2);
  // The restore has read the backup and waits to read what is saved, behind
  // the second startup read.
  await expect
    .poll(() => page.evaluate(() => (window as any).__filesRead))
    .toBe(1);
  await page.evaluate(() => (window as any).__releaseAt(1));
  await expect(page.locator(".tiptap")).toHaveText("Saved writing.");
  await expect
    .poll(() => page.evaluate(() => (window as any).__holds?.length))
    .toBe(3);
  await page.evaluate(() => (window as any).__releaseAt(2, true));
  await expect(page.locator(".tiptap")).toHaveText("Backed up.");
  await page.waitForTimeout(500);
  expect(prompts).toEqual([]);
  expect(copies).toHaveLength(1);
  expect(JSON.parse(copies[0]).docs[0].markdown).toBe("Saved writing.");
});

test("typing as a restore lands never writes the old text over the backup", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Backed up.");
  const backup = await backUp(page);
  await page.locator(".tiptap").fill("Written since.");
  await waitForSave(page);
  await holdFileReads(page);
  await page.reload();
  await expect(page.locator(".tiptap")).toHaveText("Written since.");
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  const safety = page.waitForEvent("download");
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  const oldEditorText = await page.evaluate(async () => {
    // React's scheduled work runs through MessageChannel; slowed down, the
    // restore's render and anything after it leave a gap for typing.
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (...args: any[]) {
      setTimeout(() => post.apply(this, args as any), 150);
    };
    const old = (document.querySelector(".tiptap") as any).editor;
    (window as any).__readFile();
    for (let i = 0; i < 8; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const editor = (document.querySelector(".tiptap") as any)?.editor;
      editor?.commands.insertContent(" Late.");
    }
    await new Promise((resolve) => setTimeout(resolve, 600));
    MessagePort.prototype.postMessage = post;
    // Whatever the old editor ended with; a destroyed editor still reports
    // its last document.
    return old.getMarkdown();
  });
  const copy = JSON.parse(await downloaded(await safety));
  expect(copy.docs[0].markdown).toContain("Written since.");
  // Nothing reached the old editor after its writing was copied.
  expect(copy.docs[0].markdown.trim()).toBe(oldEditorText.trim());
  await expect(page.locator(".tiptap")).toContainText("Backed up.");
  await expect(page.locator(".tiptap")).not.toContainText("Written since.");
  await waitForSave(page);
  await page.reload();
  await expect(page.locator(".tiptap")).toContainText("Backed up.");
  await expect(page.locator(".tiptap")).not.toContainText("Written since.");
});

test("a recovery restore overtaken by another downloads no copy for itself", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Saved writing.");
  const backup = await backUp(page);
  await waitForSave(page);
  await holdWorkspaceReads(page);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => (window as any).__holds?.length))
    .toBe(1);
  await page.evaluate(() => (window as any).__releaseAt(0, true));
  await expect
    .poll(() => page.evaluate(() => (window as any).__holds?.length))
    .toBe(2);
  await page.evaluate(() => (window as any).__releaseAt(1, true));
  await expect(page.locator("main.recovery")).toBeVisible();
  const copies: string[] = [];
  page.on("download", async (d) => copies.push(await downloaded(d)));
  // Hold React's scheduled renders, so the first restore is still staged
  // when the second is chosen.
  await page.evaluate(() => {
    const post = MessagePort.prototype.postMessage;
    (window as any).__unhold = () => (MessagePort.prototype.postMessage = post);
    MessagePort.prototype.postMessage = function (...args: any[]) {
      setTimeout(() => post.apply(this, args as any), 400);
    };
  });
  const input = page.locator('input[accept=".json"]');
  await input.setInputFiles({
    name: "good.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  await page.waitForTimeout(150);
  await input.setInputFiles({
    name: "bad.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await page.evaluate(() => (window as any).__unhold());
  await expect(page.locator("main.recovery")).toBeVisible();
  await expect(
    page.getByText(/invalid or unsupported workspace/),
  ).toBeVisible();
  await page.waitForTimeout(800);
  expect(copies).toEqual([]);
});

function withText(backup: any, markdown: string) {
  const copy = structuredClone(backup);
  copy.docs[0].markdown = markdown;
  delete copy.docs[0].content;
  return {
    name: "restore.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(copy)),
  };
}
/** Drops every download without telling the page, as a blocker does. */
async function blockDownloads(page: Page) {
  await page.evaluate(() => {
    const click = HTMLAnchorElement.prototype.click;
    (window as any).__unblockDownloads = () =>
      (HTMLAnchorElement.prototype.click = click);
    HTMLAnchorElement.prototype.click = function () {
      if (this.hasAttribute("download")) return;
      click.call(this);
    };
  });
}
async function restoreCopies(page: Page) {
  const dialog = await openSettings(page);
  await dialog.getByRole("tab", { name: "Storage and backup" }).click();
  return dialog;
}

test("a restore keeps the writing it replaces in the app, even when the download is blocked", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("My only draft.");
  const backup = JSON.parse(await backUp(page));
  await blockDownloads(page);
  await page
    .locator('input[accept=".json"]')
    .setInputFiles(withText(backup, "Restored writing."));
  await expect(page.locator(".tiptap")).toHaveText("Restored writing.");
  await waitForSave(page);

  // Still there after a reload, and it can be downloaded…
  await page.reload();
  await expect(page.locator(".tiptap")).toHaveText("Restored writing.");
  await page.evaluate(() => (window as any).__unblockDownloads?.());
  let dialog = await restoreCopies(page);
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: /^Download the copy from/ }).click();
  const copy = JSON.parse(await downloaded(await download));
  expect(copy.docs[0].markdown).toBe("My only draft.");

  // …or brought back, which keeps the writing it replaces in turn.
  const safety = page.waitForEvent("download");
  await dialog
    .getByRole("button", { name: /^Bring back the copy from/ })
    .click();
  await safety;
  await expect(dialog).toBeHidden();
  await expect(page.locator(".tiptap")).toHaveText("My only draft.");
  dialog = await restoreCopies(page);
  await expect(
    dialog.getByRole("button", { name: /^Bring back the copy from/ }),
  ).toHaveCount(2);
});

test("a restore whose in-app copy can't be saved doesn't happen", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Keep me.");
  const backup = JSON.parse(await backUp(page));
  await waitForSave(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: any, key?: IDBValidKey) {
      if (typeof key === "string" && key.startsWith("margin.beforeRestore"))
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      return put.call(this, value, key);
    } as typeof put;
  });
  let downloads = 0;
  page.on("download", () => downloads++);
  await page
    .locator('input[accept=".json"]')
    .setInputFiles(withText(backup, "Restored writing."));
  await expect(
    page.getByText(
      /The backup wasn’t restored because Faden couldn’t save a copy/,
    ),
  ).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.locator(".tiptap")).toHaveText("Keep me.");
  expect(downloads).toBe(0);
  await page.reload();
  await expect(page.locator(".tiptap")).toHaveText("Keep me.");
});

/** Holds the save of the next restore's copy until `__releaseCopy()`. */
const holdCopy = (page: Page) =>
  page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    let held = false;
    IDBObjectStore.prototype.put = function (value: any, key?: IDBValidKey) {
      const request = put.call(this, value, key);
      if (
        !held &&
        typeof key === "string" &&
        key.startsWith("margin.beforeRestore")
      ) {
        held = true;
        const tx = this.transaction;
        const complete = tx.oncomplete;
        let finished = false;
        let released = false;
        tx.oncomplete = () => {
          finished = true;
          if (released) complete?.call(tx, new Event("complete"));
        };
        (window as any).__releaseCopy = () => {
          released = true;
          if (finished) complete?.call(tx, new Event("complete"));
        };
      }
      return request;
    } as typeof put;
  });

test("a restore overtaken by another leaves no copy behind", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Draft");
  const backup = JSON.parse(await backUp(page));
  await holdCopy(page);
  const input = page.locator('input[accept=".json"]');
  await input.setInputFiles(withText(backup, "The first."));
  await page.waitForFunction(() => !!(window as any).__releaseCopy);
  await input.setInputFiles(withText(backup, "The second."));
  await expect(page.locator(".tiptap")).toHaveText("The second.");
  await waitForSave(page);
  await page.evaluate(() => (window as any).__releaseCopy());
  // Also one that no list shows yet.
  const copies = () =>
    page.evaluate(async () => {
      const db: IDBDatabase = await new Promise((done) => {
        const asked = indexedDB.open("keyval-store");
        asked.onsuccess = () => done(asked.result);
      });
      const all: IDBValidKey[] = await new Promise((done) => {
        const s = db.transaction("keyval").objectStore("keyval");
        const asked = s.getAllKeys();
        asked.onsuccess = () => done(asked.result);
      });
      db.close();
      return all.filter((key) =>
        String(key).startsWith("margin.beforeRestore.v1."),
      ).length;
    });
  await expect.poll(copies).toBe(1);
  await expect(page.locator(".tiptap")).toHaveText("The second.");
});

test("where sync was never on, a restore goes ahead though the browser can't tell and nothing of sync loads", async ({
  page,
}) => {
  await page.route(/\/sync\//, (route) => route.abort());
  await start(page);
  await page.locator(".tiptap").fill("Draft");
  const backup = JSON.parse(await backUp(page));
  for (const how of ["missing", "failing", "silent"]) {
    await page.evaluate((how) => {
      (IDBFactory.prototype as any).databases = {
        failing: () => Promise.reject(new Error("Not now.")),
        silent: () => new Promise(() => {}),
      }[how];
    }, how);
    await page
      .locator('input[accept=".json"]')
      .setInputFiles(withText(backup, `Restored, ${how}.`));
    await expect(page.locator(".tiptap")).toHaveText(`Restored, ${how}.`);
    await expect(page.getByRole("alert")).toHaveCount(0);
  }
});

test("an edit made while the in-app copy saves is in the copy", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Draft");
  const backup = JSON.parse(await backUp(page));
  await holdCopy(page);
  // Each pass looks once more whether there is sync to switch off.
  await page.evaluate(() => {
    const { databases } = IDBFactory.prototype;
    (window as any).looks = 0;
    IDBFactory.prototype.databases = function () {
      (window as any).looks++;
      return databases.call(this);
    };
  });
  const safety = page.waitForEvent("download");
  await page
    .locator('input[accept=".json"]')
    .setInputFiles(withText(backup, "Restored writing."));
  await page.waitForFunction(() => !!(window as any).__releaseCopy);
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type("ed more.");
  // The edit is in the editor before the copy finishes saving; if it isn't
  // in the copy below, the restore missed it.
  await expect(page.locator(".tiptap")).toHaveText("Drafted more.");
  await page.evaluate(() => (window as any).__releaseCopy());
  const downloaded_ = JSON.parse(await downloaded(await safety));
  expect(downloaded_.docs[0].markdown).toBe("Drafted more.");
  await expect(page.locator(".tiptap")).toHaveText("Restored writing.");
  expect(await page.evaluate(() => (window as any).looks)).toBe(2);
  const dialog = await restoreCopies(page);
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: /^Download the copy from/ }).click();
  const kept = JSON.parse(await downloaded(await pending));
  expect(kept.docs[0].markdown).toBe("Drafted more.");
  // One copy, saved again with the edit, not two.
  await expect(
    dialog.getByRole("button", { name: /^Download the copy from/ }),
  ).toHaveCount(1);
});

test("the last three restores' copies are kept", async ({ page }) => {
  await start(page);
  await page.locator(".tiptap").fill("Version 0.");
  const backup = JSON.parse(await backUp(page));
  const input = page.locator('input[accept=".json"]');
  for (let i = 1; i <= 4; i++) {
    const safety = page.waitForEvent("download");
    await input.setInputFiles(withText(backup, `Version ${i}.`));
    await safety;
    await expect(page.locator(".tiptap")).toHaveText(`Version ${i}.`);
  }
  const dialog = await restoreCopies(page);
  const rows = dialog.getByRole("button", { name: /^Download the copy from/ });
  await expect(rows).toHaveCount(3);
  // Newest first: the writing replaced by restores 4, 3 and 2.
  for (const [index, text] of [
    "Version 3.",
    "Version 2.",
    "Version 1.",
  ].entries()) {
    const pending = page.waitForEvent("download");
    await rows.nth(index).click();
    expect(JSON.parse(await downloaded(await pending)).docs[0].markdown).toBe(
      text,
    );
  }
});

const restoredBanner = (page: Page) =>
  page.getByRole("status").filter({ hasText: "Backup restored." });

test("a restore shows an Undo restore banner next to its notices, until closed or another restore starts", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Before.");
  const backup = JSON.parse(await backUp(page));
  // Custom CSS in the backup: its held-back notice shows as well.
  backup.settings.appearance.css = ".brand { letter-spacing: 9px; }";
  backup.settings.appearance.cssEnabled = true;
  const input = page.locator('input[accept=".json"]');
  await input.setInputFiles(withText(backup, "Restored writing."));
  await expect(page.locator(".tiptap")).toHaveText("Restored writing.");
  await expect(restoredBanner(page)).toHaveText(
    /Backup restored\. Your previous writing was kept\./,
  );
  await expect(
    restoredBanner(page).getByRole("button", { name: "Undo restore" }),
  ).toBeVisible();
  await expect(page.getByText(/This backup includes custom CSS/)).toBeVisible();

  // Closing it keeps the copy.
  await page.getByRole("button", { name: "Dismiss restore message" }).click();
  await expect(restoredBanner(page)).toHaveCount(0);
  await expect(page.locator(".tiptap")).toHaveText("Restored writing.");
  const dialog = await restoreCopies(page);
  await expect(
    dialog.getByRole("button", { name: /^Bring back the copy from/ }),
  ).toHaveCount(1);
  await page.keyboard.press("Escape");

  // Another restore starting (even one that fails) takes it away.
  await input.setInputFiles(withText(backup, "Again."));
  await expect(restoredBanner(page)).toBeVisible();
  await input.setInputFiles({
    name: "bad.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await expect(
    page.getByText(/invalid or unsupported workspace/),
  ).toBeVisible();
  await expect(restoredBanner(page)).toHaveCount(0);
});

test("dialogs share Settings' shell with quiet buttons and a calm red Delete, and the messages are cards as wide as the sheet with a × without a tooltip", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await page.locator(".tiptap").fill("Before.");

  // A delete: the shell, a 15px title, Cancel quiet text, Delete red words
  // on a tint, all 28px tall, with no line over them.
  await page.getByRole("button", { name: "File menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete file" }).click();
  const dialog = page.getByRole("dialog", { name: "Move to Trash?" });
  await expect(dialog).toHaveCSS("border-radius", "2px");
  await expect(dialog).not.toHaveCSS("box-shadow", "none");
  await expect(dialog.getByRole("heading")).toHaveCSS("font-size", "15px");
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  const remove = dialog.getByRole("button", { name: "Move to Trash" });
  await expect(cancel).toHaveCSS("height", "28px");
  await expect(cancel).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(remove).toHaveCSS("height", "28px");
  const colors = await remove.evaluate((button) => {
    const probe = document.createElement("div");
    probe.style.color = "var(--destructive)";
    document.body.append(probe);
    const red = getComputedStyle(probe).color;
    probe.remove();
    const style = getComputedStyle(button);
    return { red, color: style.color, bg: style.backgroundColor };
  });
  expect(colors.color).toBe(colors.red);
  expect(colors.bg).not.toBe(colors.red);
  await expect(page.locator(".panel-footer")).toHaveCSS(
    "border-top-width",
    "0px",
  );
  await cancel.click();
  await expect(dialog).toHaveCount(0);

  // A restore with custom CSS: both messages, as wide as the sheet.
  const backup = JSON.parse(await backUp(page));
  backup.settings.appearance.css = ".brand { letter-spacing: 9px; }";
  backup.settings.appearance.cssEnabled = true;
  await page
    .locator('input[accept=".json"]')
    .setInputFiles(withText(backup, "Restored writing."));
  await expect(restoredBanner(page)).toBeVisible();
  const sheet = await page.locator(".document").boundingBox();
  for (const banner of [
    page.locator(".error-banner"),
    page.locator(".restore-banner"),
  ]) {
    const box = (await banner.boundingBox())!;
    expect(Math.round(box.x)).toBe(Math.round(sheet!.x));
    expect(Math.round(box.width)).toBe(Math.round(sheet!.width));
    await expect(banner).toHaveCSS("border-radius", "2px");
  }
  const undo = restoredBanner(page).getByRole("button", {
    name: "Undo restore",
  });
  await expect(undo).toHaveCSS("height", "28px");
  await expect(undo).toHaveCSS("border-top-width", "0px");
  // The × keeps its name but shows no tooltip.
  const close = page.getByRole("button", { name: "Dismiss restore message" });
  await close.hover();
  // Past the tooltip's delay (400ms), none has shown: once one shows, this
  // never passes.
  const tooltip = page.getByRole("tooltip");
  const since = Date.now();
  let shown = false;
  await expect
    .poll(
      async () => {
        if (await tooltip.count()) shown = true;
        return shown ? "shown" : Date.now() - since > 800 ? "quiet" : "waiting";
      },
      { intervals: [100] },
    )
    .toBe("quiet");
  await close.click();
  await expect(restoredBanner(page)).toHaveCount(0);

  // On a phone the message is a card too, inside the screen's edges, with
  // its × 44px to tap.
  await page.setViewportSize({ width: 390, height: 740 });
  const error = page.locator(".error-banner");
  await expect(error).not.toHaveCSS("box-shadow", "none");
  await expect(error).toHaveCSS("border-radius", "2px");
  const card = (await error.boundingBox())!;
  expect(Math.round(card.x)).toBe(12);
  expect(Math.round(card.width)).toBe(366);
  await expect(error.locator(":scope > .icon-button")).toHaveCSS(
    "height",
    "44px",
  );
  // …and the dialogs share the shell, on the theme's shade, in 15px text
  // with buttons 44px tall.
  await page.keyboard.press("ControlOrMeta+o");
  const open = page.getByRole("dialog", { name: "Open a file" });
  await expect(open).toBeVisible();
  const backdrop = await page
    .locator('[data-slot="dialog-overlay"]')
    .evaluate((overlay) => {
      const probe = document.createElement("div");
      probe.className = "bg-black/50";
      document.body.append(probe);
      const today = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { today, shown: getComputedStyle(overlay).backgroundColor };
    });
  expect(backdrop.shown).not.toBe(backdrop.today);
  await expect(open).not.toHaveCSS("box-shadow", "none");
  await expect(open).toHaveCSS("border-radius", "2px");
  await expect(open).toHaveCSS("font-size", "15px");
  for (const each of await open
    .locator('.panel-footer [data-slot="button"]')
    .all())
    await expect(each).toHaveCSS("height", "44px");
});

test("Undo restore brings back the previous writing and keeps the restored one", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("My draft.");
  const backup = JSON.parse(await backUp(page));
  await page
    .locator('input[accept=".json"]')
    .setInputFiles(withText(backup, "Restored writing."));
  await expect(page.locator(".tiptap")).toHaveText("Restored writing.");
  // An edit after the restore goes into the undo's own copy. (No leading
  // space: WebKit can drop a typed space at the end of a paragraph.)
  await page.locator(".tiptap").click();
  await page.keyboard.press("End");
  await page.keyboard.type("Edited.");
  const safety = page.waitForEvent("download");
  await restoredBanner(page)
    .getByRole("button", { name: "Undo restore" })
    .click();
  await safety;
  await expect(page.locator(".tiptap")).toHaveText("My draft.");
  // Undoing is a restore too: it shows the banner again.
  await expect(restoredBanner(page)).toBeVisible();

  const dialog = await restoreCopies(page);
  const rows = dialog.getByRole("button", { name: /^Download the copy from/ });
  await expect(rows).toHaveCount(2);
  const pending = page.waitForEvent("download");
  await rows.first().click();
  expect(JSON.parse(await downloaded(await pending)).docs[0].markdown).toBe(
    "Restored writing.Edited.",
  );
});

/** Three restores: copies of "Version 0." to "Version 2.", "Version 3." open. */
async function threeRestores(page: Page) {
  await start(page);
  await page.locator(".tiptap").fill("Version 0.");
  const backup = JSON.parse(await backUp(page));
  const input = page.locator('input[accept=".json"]');
  for (let i = 1; i <= 3; i++) {
    const safety = page.waitForEvent("download");
    await input.setInputFiles(withText(backup, `Version ${i}.`));
    await safety;
    await expect(page.locator(".tiptap")).toHaveText(`Version ${i}.`);
  }
  return { backup, input };
}
/** The text of each kept copy, newest first. */
async function copyTexts(page: Page) {
  const dialog = await restoreCopies(page);
  const rows = dialog.getByRole("button", { name: /^Download the copy from/ });
  await expect(rows.first()).toBeVisible();
  const texts: string[] = [];
  for (let i = 0; i < (await rows.count()); i++) {
    const pending = page.waitForEvent("download");
    await rows.nth(i).click();
    texts.push(JSON.parse(await downloaded(await pending)).docs[0].markdown);
  }
  await page.keyboard.press("Escape");
  return texts;
}
/**
 * Waits until the newest restore's copy is marked kept (its restored
 * workspace was saved) and the copies are pruned to the last three: what a
 * tab does after its save, in the background. One quick read of the app's
 * storage per try. Polling copyTexts instead can't work on a busy machine:
 * opening Settings and downloading every copy once can take longer than
 * the poll waits in all.
 */
async function newestCopyKept(page: Page) {
  await expect
    .poll(() => copyMarks(page))
    .toEqual({ newestKept: true, counted: 3 });
}
/** Whether the newest restore's copy is marked kept, and how many copies
 *  are: read straight from the app's storage. */
function copyMarks(page: Page) {
  return page.evaluate(
    () =>
      new Promise<{ newestKept: boolean; counted: number }>(
        (resolve, reject) => {
          const open = indexedDB.open("keyval-store");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const keys = db
              .transaction("keyval")
              .objectStore("keyval")
              .getAllKeys();
            keys.onsuccess = () => {
              db.close();
              const ids = (prefix: string) =>
                keys.result
                  .map(String)
                  .filter((k) => k.startsWith(prefix))
                  .map((k) => k.slice(prefix.length));
              const pending = new Set(ids("margin.beforeRestorePending.v1."));
              // Ids sort by when the copy was made.
              const copies = ids("margin.beforeRestore.v1.").sort();
              resolve({
                newestKept: !pending.has(copies[copies.length - 1]),
                counted: copies.filter((id) => !pending.has(id)).length,
              });
            };
          };
        },
      ),
  );
}

test("a restore that fails after saving its copy doesn't push out an older copy", async ({
  page,
}) => {
  const { backup, input } = await threeRestores(page);
  // The safety download fails as the restore is about to apply.
  await page.evaluate(() => {
    const create = URL.createObjectURL;
    (window as any).__restoreDownloads = () => (URL.createObjectURL = create);
    URL.createObjectURL = () => {
      throw new Error("Download failed");
    };
  });
  await input.setInputFiles(withText(backup, "Never applied."));
  await expect(
    page.getByText(
      /The backup wasn’t restored because Faden couldn’t save a copy/,
    ),
  ).toBeVisible();
  await expect(page.locator(".tiptap")).toHaveText("Version 3.");
  await page.evaluate(() => (window as any).__restoreDownloads());
  await expect
    .poll(() => copyTexts(page))
    .toEqual(["Version 2.", "Version 1.", "Version 0."]);
});

test("a restore overtaken while its copy saves drops that copy and pushes out nothing extra", async ({
  page,
}) => {
  const { backup, input } = await threeRestores(page);
  // Hold the next copy's save until released.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    let held = false;
    IDBObjectStore.prototype.put = function (value: any, key?: IDBValidKey) {
      const request = put.call(this, value, key);
      if (
        !held &&
        typeof key === "string" &&
        key.startsWith("margin.beforeRestore")
      ) {
        held = true;
        const tx = this.transaction;
        const complete = tx.oncomplete;
        let finished = false;
        let released = false;
        tx.oncomplete = () => {
          finished = true;
          if (released) complete?.call(tx, new Event("complete"));
        };
        (window as any).__releaseCopy = () => {
          released = true;
          if (finished) complete?.call(tx, new Event("complete"));
        };
      }
      return request;
    } as typeof put;
  });
  await input.setInputFiles(withText(backup, "Overtaken."));
  await page.waitForFunction(() => !!(window as any).__releaseCopy);
  const safety = page.waitForEvent("download");
  await input.setInputFiles(withText(backup, "Latest."));
  await safety;
  await expect(page.locator(".tiptap")).toHaveText("Latest.");
  await page.evaluate(() => (window as any).__releaseCopy());
  await page.waitForTimeout(300);
  await expect(page.locator(".tiptap")).toHaveText("Latest.");
  // The restore that went ahead kept "Version 3."; the oldest copy made
  // room for it, and the overtaken one left nothing behind.
  await expect
    .poll(() => copyTexts(page))
    .toEqual(["Version 3.", "Version 2.", "Version 1."]);
});

test("a copy still saving in one tab isn't listed or pruned away by a restore in another", async ({
  page,
  context,
}) => {
  const { backup, input } = await threeRestores(page);
  await waitForSave(page);
  // Tab A: the next copy's save is held, and its safety download will fail.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    let held = false;
    IDBObjectStore.prototype.put = function (value: any, key?: IDBValidKey) {
      const request = put.call(this, value, key);
      if (
        !held &&
        typeof key === "string" &&
        key.startsWith("margin.beforeRestore.v1.")
      ) {
        held = true;
        const tx = this.transaction;
        const complete = tx.oncomplete;
        let finished = false;
        let released = false;
        tx.oncomplete = () => {
          finished = true;
          if (released) complete?.call(tx, new Event("complete"));
        };
        (window as any).__releaseCopy = () => {
          released = true;
          if (finished) complete?.call(tx, new Event("complete"));
        };
      }
      return request;
    } as typeof put;
    URL.createObjectURL = () => {
      throw new Error("Download failed");
    };
  });
  await input.setInputFiles(withText(backup, "Never applied."));
  await page.waitForFunction(() => !!(window as any).__releaseCopy);

  // Tab B doesn't list A's copy, and its own restore doesn't count it.
  const other = await context.newPage();
  await start(other);
  await expect(other.locator(".tiptap")).toHaveText("Version 3.");
  const listed = await restoreCopies(other);
  await expect(
    listed.getByRole("button", { name: /^Download the copy from/ }),
  ).toHaveCount(3);
  await other.keyboard.press("Escape");
  const safety = other.waitForEvent("download");
  await other
    .locator('input[accept=".json"]')
    .setInputFiles(withText(backup, "From tab B."));
  await safety;
  await expect(other.locator(".tiptap")).toHaveText("From tab B.");
  await waitForSave(other);

  // A's restore then fails and drops its copy: three copies are left.
  await page.evaluate(() => (window as any).__releaseCopy());
  await expect(
    page.getByText(
      /The backup wasn’t restored because Faden couldn’t save a copy/,
    ),
  ).toBeVisible();
  await page.close();
  await expect
    .poll(() => copyTexts(other))
    .toEqual(["Version 3.", "Version 2.", "Version 1."]);
});

test("older copies are pruned only once the restored workspace is saved, including by Retry save", async ({
  page,
}) => {
  const { backup, input } = await threeRestores(page);
  await waitForSave(page);
  // Saving the workspace fails until allowed again.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    (window as any).__failWorkspace = true;
    IDBObjectStore.prototype.put = function (value: any, key?: IDBValidKey) {
      if ((window as any).__failWorkspace && key === "margin.saveId.v1")
        throw new DOMException("Save failure fixture", "QuotaExceededError");
      return put.call(this, value, key);
    } as typeof put;
  });
  const safety = page.waitForEvent("download");
  await input.setInputFiles(withText(backup, "Not saved yet."));
  await safety;
  await expect(page.locator(".tiptap")).toHaveText("Not saved yet.");
  await expect(page.locator(".save-indicator")).toHaveText("Not saved");
  // Nothing pruned: a reload would bring back "Version 3.". Its copy stays
  // pending (not listed) until the restored workspace is saved.
  await expect
    .poll(() => copyTexts(page))
    .toEqual(["Version 2.", "Version 1.", "Version 0."]);
  await page.evaluate(() => ((window as any).__failWorkspace = false));
  await page.getByRole("button", { name: "Retry save" }).click();
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await expect
    .poll(() => copyTexts(page))
    .toEqual(["Version 3.", "Version 2.", "Version 1."]);
});

/** Restores the backup with this text while saves are held, and waits until
 *  the restore's copy is saved, still pending. */
async function restoreWhileSaving(page: Page, backup: unknown, text: string) {
  const safety = page.waitForEvent("download");
  await page
    .locator('input[accept=".json"]')
    .setInputFiles(withText(backup, text));
  await safety;
  await expect(page.locator(".tiptap")).toHaveText(text);
  await expect
    .poll(() => copyMarks(page))
    .toEqual({ newestKept: false, counted: 3 });
}

test("a save begun before a restore, ending after it, doesn't count as saving the restored workspace", async ({
  page,
}) => {
  const { backup } = await threeRestores(page);
  await newestCopyKept(page);
  // From now on the app hears of each save only when let.
  const saves = await holdSaveEnds(page);
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.insertText(" Typed.");
  await saves.reached("Version 3. Typed.");
  // A restore while that save is under way. Its own save waits for it.
  await restoreWhileSaving(page, backup, "Restored.");
  await saves.reached("Version 3. Typed.");

  // The earlier save ends: it didn't include the restored workspace, so the
  // restore's copy stays pending. The restore's own save starts after it.
  await saves.letEnd("Version 3. Typed.");
  await saves.reached("Restored.");
  expect(await copyMarks(page)).toEqual({ newestKept: false, counted: 3 });

  // The restore's own save ends: now the copy is kept, and older ones go.
  await expect(page.locator(".save-indicator")).toHaveText("Saving…");
  await saves.letEnd("Restored.");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await newestCopyKept(page);
});

test("a save asked for before a restore, still waiting for the one before it, doesn't count as saving the restored workspace", async ({
  page,
}) => {
  const { backup } = await threeRestores(page);
  await newestCopyKept(page);
  const saves = await holdSaveEnds(page);
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.insertText(" One.");
  await saves.reached("Version 3. One.");
  // A save of more is asked for (Ctrl/⌘+S saves at once): it waits for the
  // one before it, and hasn't begun when the restore applies.
  await page.keyboard.insertText(" Two.");
  await expect(page.locator(".tiptap")).toHaveText("Version 3. One. Two.");
  await page.keyboard.press("ControlOrMeta+s");
  await restoreWhileSaving(page, backup, "Restored.");

  // Both saves from before the restore end; its copy stays pending.
  await saves.letEnd("Version 3. One.");
  await saves.reached("Version 3. One. Two.");
  await saves.letEnd("Version 3. One. Two.");
  await saves.reached("Restored.");
  expect(await copyMarks(page)).toEqual({ newestKept: false, counted: 3 });

  await expect(page.locator(".save-indicator")).toHaveText("Saving…");
  await saves.letEnd("Restored.");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await newestCopyKept(page);
});

test("a copy that couldn't be marked kept is never removed for it, and is listed after an hour", async ({
  page,
}) => {
  await start(page);
  await page.locator(".tiptap").fill("Original.");
  const backup = JSON.parse(await backUp(page));
  await waitForSave(page);
  // Marking the next copy kept fails.
  await page.evaluate(() => {
    const remove = IDBObjectStore.prototype.delete;
    (window as any).__failMark = true;
    IDBObjectStore.prototype.delete = function (key: any) {
      if (
        (window as any).__failMark &&
        typeof key === "string" &&
        key.startsWith("margin.beforeRestorePending")
      )
        throw new DOMException("Mark failure fixture", "UnknownError");
      return remove.call(this, key);
    } as typeof remove;
  });
  const input = page.locator('input[accept=".json"]');
  let safety = page.waitForEvent("download");
  await input.setInputFiles(withText(backup, "First."));
  await safety;
  await expect(page.locator(".tiptap")).toHaveText("First.");
  await waitForSave(page);
  // Two hours on, another restore prunes: the copy is counted, not removed.
  await page.evaluate(() => {
    (window as any).__failMark = false;
    const now = Date.now;
    Date.now = () => now() + 2 * 60 * 60_000;
  });
  safety = page.waitForEvent("download");
  await input.setInputFiles(withText(backup, "Second."));
  await safety;
  await expect(page.locator(".tiptap")).toHaveText("Second.");
  await waitForSave(page);
  await expect.poll(() => copyTexts(page)).toEqual(["First.", "Original."]);
});

test("a restore whose save failed in one tab doesn't count when another tab's restore prunes", async ({
  page,
  context,
}) => {
  const { backup, input } = await threeRestores(page);
  await waitForSave(page);
  // Tab A: saving the workspace fails.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: any, key?: IDBValidKey) {
      if (key === "margin.saveId.v1")
        throw new DOMException("Save failure fixture", "QuotaExceededError");
      return put.call(this, value, key);
    } as typeof put;
  });
  let safety = page.waitForEvent("download");
  await input.setInputFiles(withText(backup, "Never saved."));
  await safety;
  await expect(page.locator(".save-indicator")).toHaveText("Not saved");

  // Tab B restores and saves: only its own restore counts.
  const other = await context.newPage();
  await start(other);
  await expect(other.locator(".tiptap")).toHaveText("Version 3.");
  safety = other.waitForEvent("download");
  await other
    .locator('input[accept=".json"]')
    .setInputFiles(withText(backup, "From tab B."));
  await safety;
  await expect(other.locator(".tiptap")).toHaveText("From tab B.");
  await waitForSave(other);
  await newestCopyKept(other);
  expect(await copyTexts(other)).toEqual([
    "Version 3.",
    "Version 2.",
    "Version 1.",
  ]);
});

test("Settings has square controls, underlined fields and quiet fills", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  const dialog = await openSettings(page);
  await expect(dialog).toHaveCSS("border-radius", "2px");
  // The section shown has the on fill, not a ring.
  const tab = dialog.getByRole("tab", { name: "Appearance", exact: true });
  await expect(tab).toHaveCSS("box-shadow", "none");
  expect(
    await tab.evaluate((el) => getComputedStyle(el).backgroundColor),
  ).not.toBe("rgba(0, 0, 0, 0)");
  // Every switch is the square one from version history.
  const hyper = dialog.getByRole("switch", { name: "Hyper focus" });
  await expect(hyper).toHaveCSS("width", "28px");
  await expect(hyper).toHaveCSS("border-radius", "2px");
  // Lists and fields are underlined only.
  const font = dialog.getByRole("combobox", { name: "Writing font" });
  await expect(font).toHaveCSS("border-top-width", "0px");
  await expect(font).toHaveCSS("border-bottom-width", "1px");
  // The sliders' thumbs are square.
  await expect(dialog.getByRole("slider", { name: "Text size" })).toHaveCSS(
    "border-radius",
    "1px",
  );
  // Buttons that open a further step have no trailing dots.
  await expect(
    dialog.getByRole("button", { name: "Import", exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Reset", exact: true }),
  ).toBeVisible();
  // The theme chosen has the on fill and an ink edge, not a white tile.
  const themes = dialog.getByRole("group", { name: "Theme" });
  const chosen = themes.locator("label").filter({
    has: page.getByRole("radio", { name: "Faden", checked: true }),
  });
  // The on fill and the ink, resolved the way the page resolves them.
  const expected = await chosen.evaluate((tile) => {
    const probe = document.createElement("span");
    probe.style.background = "var(--toggle-on)";
    probe.style.borderColor = "var(--foreground)";
    tile.parentElement!.append(probe);
    const style = getComputedStyle(probe);
    const colors = { fill: style.backgroundColor, ink: style.borderTopColor };
    probe.remove();
    return colors;
  });
  expect(expected.fill).not.toBe("rgba(0, 0, 0, 0)");
  await expect(chosen).toHaveCSS("background-color", expected.fill);
  await expect(chosen).toHaveCSS("border-top-color", expected.ink);
  await expect(chosen).toHaveCSS("border-left-color", expected.ink);

  const search = (await openSettings(page, "Keybindings")).getByRole(
    "searchbox",
    { name: "Search keybindings" },
  );
  await expect(search).toHaveCSS("border-top-width", "0px");
  await expect(search).toHaveCSS("padding-left", "22px");
});

test("Settings keeps versions under space used, puts switches on their title's line and shows providers and links plainly", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  const top = async (text: string) =>
    (await dialog.getByText(text, { exact: true }).boundingBox())!.y;

  // A switch sits on its title's line, not centred against the help.
  let dialog = await openSettings(page);
  const middle = (box: { y: number; height: number } | null) =>
    box!.y + box!.height / 2;
  const title = dialog.getByText("Hyper focus", { exact: true });
  const typewriter = dialog.getByRole("switch", { name: "Hyper focus" });
  await typewriter.scrollIntoViewIfNeeded();
  expect(
    Math.abs(
      middle(await typewriter.boundingBox()) -
        middle(await title.boundingBox()),
    ),
  ).toBeLessThanOrEqual(2);
  // Also where the other rows still stack their controls under the text.
  await page.setViewportSize({ width: 700, height: 800 });
  await typewriter.scrollIntoViewIfNeeded();
  await expect
    .poll(async () =>
      Math.abs(
        middle(await typewriter.boundingBox()) -
          middle(await title.boundingBox()),
      ),
    )
    .toBeLessThanOrEqual(2);
  await page.setViewportSize({ width: 1280, height: 720 });

  // The font samples are in boxes, in the text's own color, and none
  // strings words together with dots.
  const samples = dialog.locator(".font-sample");
  await expect(samples).toHaveCount(3);
  for (const sample of await samples.all()) {
    await expect(sample).toHaveCSS("border-top-width", "1px");
    await expect(sample).toHaveCSS("border-radius", "2px");
    await expect(sample).not.toContainText("·");
  }
  expect(
    await samples
      .first()
      .evaluate(
        (el) =>
          getComputedStyle(el).color === getComputedStyle(document.body).color,
      ),
  ).toBe(true);

  // On a phone too.
  await page.setViewportSize({ width: 390, height: 800 });
  await samples.first().scrollIntoViewIfNeeded();
  await expect(samples.first()).toHaveCSS("border-top-width", "1px");
  await page.setViewportSize({ width: 1280, height: 720 });

  // No dots between pieces of information anywhere in Settings. A restore
  // of a backup with old versions fills a safety copy and gives the
  // cleanup something to free, so those layouts are on screen too.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  const backup = JSON.parse(await backUp(page));
  backup.docs[0].markdown = "Restored writing.";
  delete backup.docs[0].content;
  backup.docs[0].revisions = [20, 10, 5].map((days) => ({
    markdown: `Taken ${days} days ago.`,
    at: new Date(Date.now() - days * 86_400_000).toISOString(),
  }));
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "restore.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await expect(page.locator(".tiptap")).toHaveText("Restored writing.");
  for (const section of [
    "Appearance",
    "Storage and backup",
    "Keybindings",
    "AI",
    "About",
  ]) {
    const panel = (await openSettings(page, section)).getByRole("tabpanel");
    // The safety copy is listed: its date and its count of files.
    if (section === "Storage and backup") {
      await expect(panel).toContainText("1 file");
      // Saved says when, not the browser it always is.
      await expect(panel.locator('[data-row="Saved"]')).toContainText(
        /ago|just now/,
      );
      await expect(panel.locator('[data-row="Saved"]')).not.toContainText(
        "In this browser",
      );
    }
    await expect(panel).not.toContainText("·");
  }
  await openSettings(page, "Storage and backup");
  await page.getByRole("combobox", { name: "Keep automatic versions" }).click();
  await page.getByRole("option", { name: "7 days", exact: true }).click();
  const cleanup = page.getByRole("dialog", {
    name: "Keep automatic versions for 7 days?",
  });
  await expect(cleanup.locator('[data-row="Frees"]')).toContainText(
    "2 versions",
  );
  await expect(cleanup).not.toContainText("·");
  await cleanup.getByRole("button", { name: "Cancel" }).click();
  await expect(cleanup).toHaveCount(0);

  // How long versions are kept comes right under the space they take.
  dialog = await openSettings(page, "Storage and backup");
  expect(await top("Keep automatic versions")).toBeGreaterThan(
    await top("Space used"),
  );

  // Each AI provider is a card with a hairline edge.
  dialog = await openSettings(page, "AI");
  await dialog.getByRole("switch", { name: "Use AI proofreading" }).click();
  const provider = dialog.locator("li[data-provider]").first();
  await expect(provider).toHaveCSS("border-top-width", "1px");
  await expect(provider).toHaveCSS("border-left-style", "solid");
  await expect(provider).toHaveCSS("border-radius", "2px");
  // Tooltips only for icon buttons: the eye has one, Connect and Add
  // provider don't, and close buttons are the exception, with none.
  await expect(
    dialog.getByRole("button", { name: "Show key" }),
  ).toHaveAttribute("title", "Show key");
  await expect(
    dialog.getByRole("button", { name: "Close settings" }).last(),
  ).not.toHaveAttribute("title");
  for (const name of ["Connect", "Add provider"])
    await expect(
      dialog.getByRole("button", { name, exact: true }),
    ).not.toHaveAttribute("title");
  await expect(dialog.locator("[data-handle]").first()).toHaveAttribute(
    "title",
    /.+/,
  );

  // About: the browser's app section is "PWA App", and the source code,
  // the licenses and the privacy and legal notice are plain links under it.
  dialog = await openSettings(page, "About");
  await expect(
    dialog.getByRole("heading", { name: "PWA App", exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("heading", { name: "Links", exact: true }),
  ).toBeVisible();
  // The values on the right share the version's small, muted style.
  const style = (text: RegExp) =>
    dialog
      .getByText(text)
      .first()
      .evaluate((el) => {
        const s = getComputedStyle(el);
        return {
          size: s.fontSize,
          lineHeight: s.lineHeight,
          weight: s.fontWeight,
          color: s.color,
        };
      });
  const version = await style(/^Version /);
  expect(version).toMatchObject({
    size: "12px",
    lineHeight: "16px",
    weight: "400",
  });
  expect(
    await style(/^Ready$|^Not yet$|^Off in development$|^Not in this browser$/),
  ).toEqual(version);
  await expect(
    dialog.getByRole("link", { name: "Source code", exact: true }),
  ).toHaveAttribute("href", "https://github.com/maxim-kich/faden");
  const legal = dialog.getByRole("link", {
    name: "Privacy and legal notice",
    exact: true,
  });
  await expect(legal).toHaveAttribute(
    "href",
    "https://github.com/maxim-kich/faden/blob/main/PRIVACY.md",
  );
  await expect(legal).toHaveAttribute("target", "_blank");
  await expect(
    dialog.getByRole("link", { name: "Open on GitHub" }),
  ).toHaveCount(0);
  const licenses = dialog.getByRole("button", {
    name: "Licenses",
    exact: true,
  });
  await licenses.click();
  await expect(licenses).toHaveAttribute("aria-expanded", "true");
  await expect(dialog.getByRole("region", { name: "Licenses" })).toContainText(
    "MIT License",
  );
});
