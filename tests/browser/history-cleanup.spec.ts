// Settings → Storage and backup: version history by file, removing old automatic
// versions, and "Keep automatic versions". What is saved is read back from
// IndexedDB, so each case checks what is really kept, not just the labels.
import { test, expect, type Page } from "./test";
import { savedWorkspace } from "./helpers";

const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

type Version = { markdown: string; at: string; name?: string };
const doc = (id: string, title: string, revisions: Version[]) => ({
  id,
  title,
  folder: "",
  markdown: `${title} today`,
  updated: new Date().toISOString(),
  revisions,
  comments: [],
  proposals: [],
  translations: {},
  chat: [],
});
/** A version of about `size` bytes, taken `days` days ago. */
const version = (days: number, size = 100, name?: string): Version => ({
  markdown: `Taken ${days} days ago. `.padEnd(size, "x"),
  at: ago(days * DAY),
  ...(name ? { name } : {}),
});
/**
 * Novel: a large history, mostly automatic, with one named version from
 * long ago. Notes: a small one.
 */
const novel = () => [
  version(60, 100, "First draft"),
  ...[25, 20, 15, 10, 5, 3, 2].map((days) => version(days, 10_000)),
  version(1 / 24, 10_000),
];
const notes = () => [version(20), version(9), version(1 / 24)];

async function restore(page: Page, settings: Record<string, unknown> = {}) {
  await page.goto("/");
  await expect(page.locator(".tiptap")).toBeVisible();
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        version: 1,
        docs: [doc("notes", "Notes", notes()), doc("novel", "Novel", novel())],
        folders: [],
        sources: [],
        settings: {
          context: "",
          style: "",
          instructions: "",
          language: "",
          openToLibrary: false,
          fontSize: 20,
          ...settings,
        },
        activeId: "notes",
        chat: [],
      }),
    ),
  });
  await expect(page.locator(".tiptap")).toHaveText("Notes today");
}
async function openStorage(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(
    dialog.getByRole("tab", { name: "Appearance", selected: true }),
  ).toBeVisible();
  await dialog.getByRole("tab", { name: "Storage and backup" }).click();
  await expect(
    dialog.getByRole("tab", { name: "Storage and backup", selected: true }),
  ).toBeVisible();
  return dialog;
}
const row = (page: Page, label: string) =>
  page
    .getByRole("dialog", { name: "Settings" })
    .locator(`[data-row="${label}"]`);
async function showFiles(page: Page) {
  const history = row(page, "Version history");
  await history
    .getByRole("button", { name: "Show version history by file" })
    .click();
  return history.getByRole("list", { name: "Version history by file" });
}
/** Each file's saved versions: a name, or "auto". */
const saved = async (page: Page) =>
  Object.fromEntries(
    (await savedWorkspace(page)).docs.map(
      (d: { title: string; revisions?: { name?: string }[] }) => [
        d.title,
        (d.revisions ?? []).map((v) => v.name ?? "auto"),
      ],
    ),
  ) as Record<string, string[]>;
async function choose(page: Page, select: string, option: string) {
  await page.getByRole("combobox", { name: select }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
}

test("version history by file, largest first; old versions go from one file, then all", async ({
  page,
}) => {
  await restore(page);
  await expect
    .poll(() => saved(page))
    .toEqual({
      Notes: ["auto", "auto", "auto"],
      Novel: ["First draft", ...Array(8).fill("auto")],
    });
  await openStorage(page);
  const files = await showFiles(page);
  await expect(files.getByRole("listitem")).toHaveText([
    /^Novel\s*\d+ KB/,
    /^Notes\s*\d+ bytes/,
  ]);

  await files.getByRole("button", { name: "Clean up “Novel”" }).click();
  const confirm = page.getByRole("dialog", { name: "Remove old versions" });
  await expect(confirm).toContainText("Novel");
  // The same dialog as the others, guarded against a double-click.
  await expect(confirm).toHaveClass(/dialog-panel/);
  await expect(
    confirm.getByRole("button", { name: "Remove", exact: true }),
  ).toHaveAttribute("data-confirm");
  await expect(
    confirm.getByRole("combobox", { name: "Older than" }),
  ).toHaveText("7 days");
  // 25, 20, 15 and 10 days old: four automatic versions.
  const frees = confirm.locator('[data-row="Frees"]');
  await expect(frees).toHaveText(/^Frees40 KB · 4 versions$/);
  await choose(page, "Older than", "1 day");
  await expect(frees).toHaveText(/^Frees\d+ KB · 7 versions$/);
  await expect(confirm).toContainText(
    "Named versions and each file’s newest version stay. This can’t be undone.",
  );
  // A backup first, with every version in it.
  const download = page.waitForEvent("download");
  await confirm.getByRole("button", { name: "Back up first" }).click();
  const backup = JSON.parse(
    await (await download).createReadStream().then(async (stream) => {
      let text = "";
      for await (const chunk of stream) text += chunk;
      return text;
    }),
  );
  expect(
    backup.docs.find((d: { title: string }) => d.title === "Novel").revisions,
  ).toHaveLength(9);
  await expect(
    confirm.getByRole("button", { name: "Backed up" }),
  ).toBeDisabled();
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(confirm).toHaveCount(0);
  await expect
    .poll(() => saved(page))
    .toEqual({
      Notes: ["auto", "auto", "auto"],
      Novel: ["First draft", "auto"],
    });
  // Settings stays open, its list updated.
  await expect(files.getByRole("listitem")).toHaveText([
    /^Novel\s*10 KB/,
    /^Notes/,
  ]);

  // Cancel changes nothing; then all files at once.
  await page.getByRole("button", { name: "Clean up all files…" }).click();
  const all = page.getByRole("dialog", { name: "Remove old versions" });
  await expect(all).toContainText("All files");
  // Notes: 20 and 9 days old.
  await expect(all.locator('[data-row="Frees"]')).toContainText("2 versions");
  await all.getByRole("button", { name: "Cancel" }).click();
  await expect(all).toHaveCount(0);
  await page.getByRole("button", { name: "Clean up all files…" }).click();
  await expect(all.locator('[data-row="Frees"]')).toContainText("2 versions");
  await all.getByRole("button", { name: "Remove" }).click();
  await expect(all).toHaveCount(0);
  await expect
    .poll(() => saved(page))
    .toEqual({ Notes: ["auto"], Novel: ["First draft", "auto"] });
  // Nothing left to remove: the button says so and does nothing.
  await files.getByRole("button", { name: "Clean up “Notes”" }).click();
  const none = page.getByRole("dialog", { name: "Remove old versions" });
  await expect(none.locator('[data-row="Frees"]')).toHaveText(
    /Nothing to remove/,
  );
  await expect(none.getByRole("button", { name: "Remove" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(none).toHaveCount(0);
  // Escape closed only the cleanup, not Settings.
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
});

test("a shorter keep period asks first and frees space; it stays after a reload and in backups", async ({
  page,
}) => {
  await restore(page);
  await openStorage(page);
  const keep = row(page, "Keep automatic versions");
  await expect(keep.getByRole("combobox")).toHaveText("30 days");
  // Nothing older than 90 days: a longer period applies without asking.
  await choose(page, "Keep automatic versions", "90 days");
  await expect(keep.getByRole("combobox")).toHaveText("90 days");

  await choose(page, "Keep automatic versions", "7 days");
  const confirm = page.getByRole("dialog", {
    name: "Keep automatic versions for 7 days?",
  });
  // Novel: 25, 20, 15 and 10 days; Notes: 20 and 9 days.
  await expect(confirm.locator('[data-row="Frees"]')).toContainText(
    "6 versions",
  );
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(keep.getByRole("combobox")).toHaveText("90 days");
  expect((await saved(page)).Novel).toHaveLength(9);

  await choose(page, "Keep automatic versions", "7 days");
  await confirm.getByRole("button", { name: "Keep 7 days" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(keep.getByRole("combobox")).toHaveText("7 days");
  await expect
    .poll(() => saved(page))
    .toEqual({
      Notes: ["auto"],
      Novel: ["First draft", "auto", "auto", "auto", "auto"],
    });
  // Older than options stop at the kept period.
  await page
    .getByRole("button", { name: "Show version history by file" })
    .click();
  await page.getByRole("button", { name: "Clean up “Novel”" }).click();
  await page.getByRole("combobox", { name: "Older than" }).click();
  await expect(page.getByRole("option")).toHaveText(["1 day"]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("dialog", { name: "Remove old versions" }),
  ).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  await openStorage(page);
  await expect(
    row(page, "Keep automatic versions").getByRole("combobox"),
  ).toHaveText("7 days");
  const download = page.waitForEvent("download");
  await row(page, "Last backup")
    .getByRole("button", { name: "Back up", exact: true })
    .click();
  const stream = await (await download).createReadStream();
  let text = "";
  for await (const chunk of stream) text += chunk;
  expect(JSON.parse(text).settings.keepVersionsDays).toBe(7);
});

test("restoring a backup brings its keep period with it", async ({ page }) => {
  await restore(page, { keepVersionsDays: 365 });
  await openStorage(page);
  await expect(
    row(page, "Keep automatic versions").getByRole("combobox"),
  ).toHaveText("1 year");
});
