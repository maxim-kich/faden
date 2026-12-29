import { test, expect, type Page } from "./test";
import { appOnMac, switchSource, waitForSave } from "./helpers";

/** How the app shows keys: ⌘⇧L on a Mac, Ctrl+Shift+L elsewhere. */
let mac = false;
const label = (keys: string) =>
  mac
    ? keys.replace("Mod+", "⌘").replace("Alt+", "⌥").replace("Shift+", "⇧")
    : keys.replace("Mod+", "Ctrl+");

async function start(page: Page) {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  mac = await appOnMac(page);
}
async function openKeybindings(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("tab", { name: "Keybindings" }).click();
  return dialog;
}
const row = (page: Page, command: string) =>
  page.locator(`[data-keybinding="${command}"]`);
const pill = (page: Page, command: string) =>
  row(page, command).getByRole("button", { name: /^Change shortcut for/ });
const field = (page: Page, command: string) =>
  row(page, command).getByRole("textbox", { name: /^New shortcut for/ });
async function closeSettings(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Close settings" }).last().click();
  await expect(dialog).toHaveCount(0);
}
const findBar = (page: Page) =>
  page.getByRole("form", { name: "Find and replace" });

test("a recorded shortcut saves, works at once and after a reload, and shows in menus; Esc cancels", async ({
  page,
}) => {
  await start(page);
  const dialog = await openKeybindings(page);
  // The shortcuts moved here from About.
  await expect(pill(page, "replace")).toHaveText(mac ? "⌘⌥F" : "Ctrl+H");

  // Esc cancels recording and leaves Settings open.
  await pill(page, "replace").click();
  await expect(field(page, "replace")).toBeFocused();
  await expect(field(page, "replace")).toHaveAttribute(
    "placeholder",
    "Press shortcut",
  );
  await page.keyboard.press("Escape");
  await expect(field(page, "replace")).toHaveCount(0);
  await expect(pill(page, "replace")).toBeFocused();
  await expect(dialog).toBeVisible();

  // A modifier on its own doesn't end recording; the combination does.
  await pill(page, "replace").click();
  await page.keyboard.down("Shift");
  await page.keyboard.up("Shift");
  await expect(field(page, "replace")).toHaveAttribute(
    "placeholder",
    "Press shortcut",
  );
  await page.keyboard.press("ControlOrMeta+j");
  await expect(field(page, "replace")).toHaveValue(label("Mod+J"));
  // Nothing is saved until Save.
  await expect(row(page, "replace").getByText("Custom")).toHaveCount(0);
  await row(page, "replace").getByRole("button", { name: "Save" }).click();
  await expect(pill(page, "replace")).toHaveText(label("Mod+J"));
  await expect(pill(page, "replace")).toBeFocused();
  await expect(row(page, "replace").getByText("Custom")).toBeVisible();

  // It works at once; menus show no shortcuts.
  await closeSettings(page);
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(findBar(page)).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Replace with", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(findBar(page)).toHaveCount(0);
  await page.getByRole("button", { name: "File menu" }).click();
  await expect(page.getByRole("menuitem", { name: /^Export/ })).toHaveText(
    "Export",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  // And after a reload.
  await waitForSave(page);
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  await openKeybindings(page);
  await expect(pill(page, "replace")).toHaveText(label("Mod+J"));
  await closeSettings(page);
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(findBar(page)).toBeVisible();
});

test("keys another command uses swap, refused keys can't be saved, and changed rows reset", async ({
  page,
}) => {
  await start(page);
  const dialog = await openKeybindings(page);
  const historyKeys = label("Mod+Alt+Shift+H");
  const quickOpenKeys = label("Mod+O");
  await expect(pill(page, "history")).toHaveText(historyKeys);
  // Typewriter mode and full screen are focus mode's choices now, in
  // Settings → Appearance, without shortcuts of their own.
  await expect(pill(page, "typewriter")).toHaveCount(0);
  await expect(pill(page, "fullscreen")).toHaveCount(0);
  // No row menu, and nothing to reset yet.
  await expect(dialog.getByRole("button", { name: /^More for/ })).toHaveCount(
    0,
  );
  await expect(
    dialog.getByRole("button", { name: /to its default$/ }),
  ).toHaveCount(0);

  // Version history's keys, given to Go to file, swap with its ⌘O.
  await pill(page, "quickOpen").click();
  await page.keyboard.press("ControlOrMeta+Alt+Shift+H");
  await expect(row(page, "quickOpen").getByRole("status")).toHaveText(
    `${historyKeys} is the shortcut for Version history. Saving swaps them: Version history gets ${quickOpenKeys}.`,
  );
  await row(page, "quickOpen").getByRole("button", { name: "Save" }).click();
  await expect(pill(page, "quickOpen")).toHaveText(historyKeys);
  await expect(pill(page, "history")).toHaveText(quickOpenKeys);
  await expect(row(page, "quickOpen").getByText("Custom")).toBeVisible();
  await expect(row(page, "history").getByText("Custom")).toBeVisible();

  // The editor's own keys and keys that type are refused.
  await pill(page, "link").click();
  await page.keyboard.press("ControlOrMeta+b");
  await expect(row(page, "link").getByRole("status")).toContainText(
    `The editor uses ${label("Mod+B")} for bold.`,
  );
  const save = row(page, "link").getByRole("button", { name: "Save" });
  await expect(save).toBeDisabled();
  await page.keyboard.press("j");
  await expect(row(page, "link").getByRole("status")).toContainText(
    "types or moves the caret",
  );
  await expect(save).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(pill(page, "link")).toHaveText(label("Mod+K"));
  await expect(dialog).toBeVisible();

  // Both swapped shortcuts work at once.
  await closeSettings(page);
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+Alt+Shift+H");
  await expect(
    page.getByRole("combobox", { name: "Find file", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".history-panel")).toHaveCount(0);
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+o");
  await expect(page.locator(".history-panel")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+o");
  await expect(page.locator(".history-panel")).toHaveCount(0);

  // Resetting one swaps the keys back, so both are defaults again.
  await openKeybindings(page);
  const reset = row(page, "history").getByRole("button", {
    name: "Reset Version history to its default",
  });
  await reset.hover();
  await expect(page.getByRole("tooltip")).toHaveText(`Reset to ${historyKeys}`);
  await reset.click();
  await expect(pill(page, "history")).toHaveText(historyKeys);
  await expect(pill(page, "history")).toBeFocused();
  await expect(pill(page, "quickOpen")).toHaveText(quickOpenKeys);
  await expect(dialog.getByText("Custom", { exact: true })).toHaveCount(0);

  // Reset all brings back every default.
  await pill(page, "focusMode").click();
  await page.keyboard.press("ControlOrMeta+j");
  await row(page, "focusMode").getByRole("button", { name: "Save" }).click();
  await expect(pill(page, "focusMode")).toHaveText(label("Mod+J"));
  await dialog.getByRole("button", { name: "Reset all" }).click();
  await expect(pill(page, "focusMode")).toHaveText(label("Mod+Shift+F"));
  await expect(dialog.getByText("Custom", { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Reset all" })).toHaveCount(
    0,
  );

  // Search narrows the list; Esc clears it first, then closes Settings.
  const search = dialog.getByRole("searchbox", { name: "Search keybindings" });
  await search.fill("version history");
  await expect(dialog.locator("[data-keybinding]")).toHaveCount(1);
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[data-keybinding]")).not.toHaveCount(1);
  await search.press("Escape");
  await expect(dialog).toHaveCount(0);

  // The defaults work again.
  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(page.getByRole("button", { name: /Exit focus/ })).toBeVisible();
});

test("on a Mac ⌥← stays with the caret and ⌘[ goes back, in Markdown too", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    Object.defineProperty(navigator, "userAgentData", { value: undefined });
  });
  await start(page);
  expect(mac).toBe(true);
  const title = page.getByRole("textbox", { name: "Document title" });
  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.getByRole("textbox", { name: "File name" }).fill("Second");
  await page.keyboard.press("Enter");
  await expect(title).toHaveValue("Second");
  // Go back returns from a file that was opened, not from a new one.
  const open = async (name: string) => {
    await page.keyboard.press("Meta+o");
    await page
      .getByRole("combobox", { name: "Find file", exact: true })
      .fill(name);
    await expect(
      page.getByRole("option").filter({ hasText: name }),
    ).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(title).toHaveValue(name);
  };
  await open("Untitled");
  await page.locator(".tiptap").click();
  await page.keyboard.type("one two");
  // Whether the app took the key from the browser, which moves the caret.
  const taken = page.evaluate(
    () =>
      new Promise((done) =>
        window.addEventListener("keydown", (event) => {
          if (event.key === "ArrowLeft") done(event.defaultPrevented);
        }),
      ),
  );
  await page.keyboard.press("Alt+ArrowLeft");
  expect(await taken).toBe(false);
  await expect(title).toHaveValue("Untitled");
  await page.keyboard.press("Meta+[");
  await expect(title).toHaveValue("Second");

  await open("Untitled");
  await switchSource(page);
  await page.locator(".cm-content").click();
  await page.keyboard.press("Meta+[");
  await expect(title).toHaveValue("Second");
});

test("Markdown has no programmer's keys: none of them changes the text or the selection", async ({
  page,
}) => {
  await start(page);
  await switchSource(page);
  const source = page.locator(".cm-content");
  await source.click();
  await page.keyboard.type("one two\nthree four\nfive six");
  await page.keyboard.press("ArrowUp");
  const lines = () => source.locator(".cm-line").allTextContents();
  const text = ["one two", "three four", "five six"];
  await expect.poll(lines).toEqual(text);
  for (const key of [
    "Alt+ArrowUp",
    "Alt+ArrowDown",
    "Alt+Shift+ArrowUp",
    "Alt+Shift+ArrowDown",
    "ControlOrMeta+b",
    "ControlOrMeta+i",
    "ControlOrMeta+u",
    "ControlOrMeta+/",
    "ControlOrMeta+]",
  ]) {
    await page.keyboard.press(key);
    expect(await lines(), key).toEqual(text);
  }
  // Nothing was selected on the way: a letter replaces nothing. On a Mac
  // the arrows with ⌥ move and select by paragraph, so not there.
  if (!mac) {
    await page.keyboard.type("!");
    await expect
      .poll(async () => (await lines()).join("").replace("!", ""))
      .toBe(text.join(""));
  }
  // The usual keys still work.
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("new");
  await expect.poll(lines).toEqual(["new"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await lines()).length).toBe(3);
});
