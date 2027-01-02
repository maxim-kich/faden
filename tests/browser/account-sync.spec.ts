import type { Left, Round, SyncNews } from "../../src/syncNews";
import {
  account,
  ADA,
  another,
  dialog,
  invited,
  keysCall,
  press as pressNow,
  pressRead as press,
  readIt,
  signInLater,
} from "./accounts";
import { site } from "../locked-files-site.js";
import { waitForSave } from "./helpers";
import { test, expect, type Page } from "./test";

// What sync asks and has to say. Most of it with news made up here, which the
// windows, the card in the file list and the account menu show; one test joins
// for real.
test.use({ flags: "accounts" });
test.setTimeout(90_000);
const SOON = { timeout: 20_000 };

const many = ["Salt", "Low water", "Nine boats"].map((title, i) => ({
  id: `m${i}`,
  title,
  folder: "Stories",
}));
const JOIN = { is: "join", here: 5, there: 14, same: 1, later: false } as const;
const MANY = { is: "many-deleted", files: many, later: false } as const;
const ON = { is: "on" } as const;
const joined = {
  came: 13,
  renamed: [{ id: "r", title: "Ferry 2", folder: "Novel", was: "Ferry" }],
  differed: [{ id: "d", title: "Island people", folder: "" }],
  back: [],
};
const TOGETHER = "Put your files together?";
const DELETED = "3 files deleted on another device";
const CHANGED = "Your files are together";

/** Signed in with keys, and sync's own code stays away. */
async function alone(page: Page) {
  const { w } = await invited(page);
  await page.route("**/src/syncWriting.ts*", (route) => route.abort());
  await signInLater(page, w);
  await keysCall(page, "make");
  await expect(account(page)).toHaveText("Aada");
}
/** Sync says `news`. After an answer it says what `next` has for that;
 *  "refused": it can't be stored. "no": it isn't asked like this any more. */
const tell = (
  page: Page,
  news: SyncNews,
  next: Record<string, SyncNews | "refused" | "no"> = {},
) =>
  page.evaluate(
    async ([news, next]) => {
      const path = "/src/syncNews.ts";
      const sync = await import(/* @vite-ignore */ path);
      const given: string[] = [];
      Object.assign(window, { given });
      const answer = (name: string) => async (what?: string) => {
        given.push(what ? `${name} ${what}` : name);
        if (next[name] === "refused") throw new Error("Full.");
        if (next[name] === "no") return false;
        if (next[name]) sync.tellNews(next[name]);
        return true;
      };
      const names =
        "join deletions later closeJoined leaveOff switchOn switchOff tryAgain";
      sync.answerWith(
        Object.fromEntries(names.split(" ").map((n) => [n, answer(n)])),
      );
      sync.tellNews(news);
    },
    [news, next] as const,
  );
const given = (page: Page) =>
  page.evaluate(() => (window as unknown as { given: string[] }).given);
const card = (page: Page) => page.locator(".panel-news");
const trash = (page: Page) =>
  page.locator(".sidebar").getByRole("button", { name: /^Trash/ });
/** Deletes the open file, so that there is something in Trash. */
async function fillTrash(page: Page) {
  await page.locator(".tiptap").fill("Not needed.");
  await waitForSave(page);
  await page.getByRole("button", { name: "File menu" }).click();
  await page.getByRole("menuitem", { name: "Delete file" }).click();
  await pressNow(page, "Move to Trash?", "Move to Trash");
  await expect(trash(page)).toBeVisible();
}

test("before joining: a window by itself, which a key that is just pressed doesn't answer", async ({
  page,
}) => {
  await alone(page);
  await tell(page, { standing: JOIN }, { join: { standing: ON } });
  const window = dialog(page, TOGETHER);
  await expect(window).toBeVisible(SOON);
  await expect(window.locator("img")).toHaveCount(0);
  await expect(window.locator("dt")).toHaveText([
    "On this device",
    `In your account${ADA}`,
  ]);
  await expect(window.locator("dd")).toHaveText(["5 files", "14 files"]);
  await expect(window.getByRole("heading")).toBeFocused();
  await page.keyboard.press("Enter");
  await pressNow(page, TOGETHER, "Put together");
  expect(await given(page)).toEqual([]);
  await press(page, TOGETHER, "Put together");
  await expect(window).toHaveCount(0);
  await expect(account(page)).toBeFocused();
  expect(await given(page)).toEqual(["join"]);
});

test("without the number in the account there are no numbers; put off, the account says so", async ({
  page,
}) => {
  await alone(page);
  const standing = { is: "join", here: 5 } as const;
  const put = { standing: { ...standing, later: true } };
  await tell(
    page,
    { standing: { ...standing, later: false } },
    { later: put, join: "refused" },
  );
  const window = dialog(page, TOGETHER);
  await expect(window).toBeVisible(SOON);
  await expect(window.locator("dl")).toHaveCount(0);
  await expect(window).toContainText("First, Faden saves a safety copy");
  await readIt(page);
  await page.keyboard.press("Escape");
  await expect(window).toHaveCount(0);
  expect(await given(page)).toEqual(["later"]);
  await expect(account(page)).toHaveText("AadaNot put together yet");

  await account(page).click();
  await expect(page.getByRole("menu")).toContainText(
    "Not put together yetUntil you decide, this device gets and sends no changes.",
  );
  await page.getByRole("menuitem", { name: "Put together" }).click();
  // What can't be stored leaves the question open.
  await press(page, TOGETHER, "Put together");
  await expect(window.getByRole("alert")).toHaveText(
    "That didn’t work. Try again later.",
  );
  await press(page, TOGETHER, "Not now");
  await expect(window).toHaveCount(0);
});

test("a window that comes by itself waits for dictation and focus mode, and gives the caret back", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("faden.dictation.on", "on"),
  );
  await alone(page);
  await page.goto("/?voice=test");
  const text = page.locator(".tiptap");
  await text.click();
  await page.keyboard.insertText("The old boat.");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
  await page.locator(".dictation-mic").click();
  await expect(page.locator(".dictating")).toHaveCount(1);
  await page.clock.install();
  await tell(page, { standing: JOIN }, { later: { standing: ON } });
  await page.clock.runFor(10_000);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(page.locator(".app")).toHaveClass(/focus-mode/);
  await page.locator(".dictation-mic").click();
  await expect(page.locator(".dictating")).toHaveCount(0);
  await page.clock.runFor(10_000);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await page.clock.runFor(10_000);
  await press(page, TOGETHER, "Not now");
  await expect(text).toBeFocused();
  await page.keyboard.type("little ");
  await expect(text).toHaveText("The old little boat.");
});

test("a key held since before answers nothing; an answer that isn't asked any more leaves the window usable, and a file without a title is Untitled", async ({
  page,
}) => {
  await alone(page);
  const bare = { ...many[0], title: "" };
  const news = { standing: { ...MANY, files: [bare, many[1], many[2]] } };
  await tell(page, news, { deletions: "no" });
  const window = dialog(page, DELETED);
  await card(page).getByRole("button", { name: "Decide" }).focus();
  await page.keyboard.down("Enter");
  await expect(window).toBeVisible();
  await readIt(page);
  // The key repeats.
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  expect(await given(page)).toEqual([]);
  await expect(window.getByRole("listitem").first()).toHaveText(
    "UntitledStories",
  );
  await page.keyboard.press("Enter");
  await expect.poll(() => given(page)).toEqual(["deletions back"]);
  await expect(window).toBeVisible();
  await window.getByRole("button", { name: "Delete here too" }).focus();
  await page.keyboard.press("Space");
  await expect
    .poll(() => given(page))
    .toEqual(["deletions back", "deletions delete"]);
  const renamed = [{ ...joined.renamed[0], title: "", was: "" }];
  await tell(page, { standing: ON, joined: { ...joined, renamed } });
  await expect(window).toHaveCount(0);
  await card(page).getByRole("button", { name: "Show" }).click();
  await expect(dialog(page, CHANGED).getByRole("listitem").first()).toHaveText(
    "UntitledWas “Untitled”, in Novel",
  );
});

test("answered in another tab, the window goes by itself", async ({ page }) => {
  await alone(page);
  await tell(page, { standing: JOIN });
  await expect(dialog(page, TOGETHER)).toBeVisible(SOON);
  await tell(page, { standing: { ...JOIN, later: true } });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await given(page)).toEqual([]);
});

test("what came in: a card in the file list that covers Trash, and its window", async ({
  page,
}) => {
  await alone(page);
  await fillTrash(page);
  await tell(page, { standing: ON, joined }, { closeJoined: { standing: ON } });
  await expect(card(page)).toContainText("13 files came from your account");
  await expect(card(page)).toHaveRole("status");
  await expect(trash(page)).toHaveCount(0);
  const [its, row] = await Promise.all([
    card(page).boundingBox(),
    account(page).boundingBox(),
  ]);
  expect(its!.y + its!.height).toBeLessThan(row!.y);

  // Not saved yet: that goes first, in the same place.
  await page.evaluate(() => {
    const note = document.createElement("p");
    note.className = "sidebar-update-note";
    note.textContent = "Your latest changes aren't saved yet.";
    document.querySelector(".sidebar-footer")!.append(note);
  });
  await expect(card(page)).toBeHidden();
  await page.evaluate(() =>
    document.querySelector(".sidebar-update-note")!.remove(),
  );
  await expect(card(page)).toBeVisible();

  await card(page).getByRole("button", { name: "Show" }).focus();
  await page.keyboard.press("Enter");
  const window = dialog(page, CHANGED);
  await expect(window.getByRole("list", { name: "New names" })).toHaveText(
    "Ferry 2Was “Ferry”, in Novel",
  );
  await expect(
    window.getByRole("list", { name: "Different here and in your account" }),
  ).toHaveText("Island peopleBoth texts are in its version history");
  await expect(window.getByRole("list")).toHaveCount(2);
  await press(page, CHANGED, "Done");
  await expect(window).toHaveCount(0);
  await expect(card(page)).toHaveCount(0);
  await expect(trash(page)).toBeVisible();
  await expect(account(page)).toBeFocused();
  expect(await given(page)).toEqual(["closeJoined"]);
});

test("many deletions go first; each answer, and putting it off", async ({
  page,
}) => {
  await alone(page);
  const later = { standing: { ...MANY, later: true }, joined };
  await tell(
    page,
    { standing: MANY, joined },
    { later, deletions: { standing: ON } },
  );
  await expect(card(page)).toContainText(DELETED);
  await expect(account(page)).toHaveText("Aada");
  await card(page).getByRole("button", { name: "Decide" }).click();
  const window = dialog(page, DELETED);
  await expect(window.getByRole("listitem")).toHaveText(
    many.map(({ title }) => `${title}Stories`),
  );
  await expect(window.locator(".panel-footer button")).toHaveText([
    "Not now",
    "Delete here too",
    "Bring back",
  ]);
  // More was deleted: what is asked now has to be read first.
  await readIt(page);
  const more = [...many, { id: "m3", title: "Fog", folder: "" }];
  const now = "4 files deleted on another device";
  await tell(
    page,
    { standing: { ...MANY, files: more }, joined },
    { later, deletions: { standing: ON } },
  );
  await expect(dialog(page, now)).toBeVisible();
  await page.evaluate(() =>
    document.querySelector<HTMLElement>(".panel-footer [type=submit]")!.click(),
  );
  expect(await given(page)).toEqual([]);
  await press(page, now, "Not now");
  await expect(window).toHaveCount(0);
  await expect(account(page)).toHaveText("AadaNeeds your answer");
  // What came in was waiting behind it.
  await expect(card(page)).toContainText("13 files came");

  await account(page).click();
  await page.getByRole("menuitem", { name: "Decide" }).click();
  await press(page, DELETED, "Delete here too");
  await expect(window).toHaveCount(0);
  await tell(page, { standing: MANY });
  await card(page).getByRole("button", { name: "Decide" }).click();
  await press(page, DELETED, "Bring back");
  await expect(window).toHaveCount(0);
  expect(await given(page)).toEqual(["deletions back"]);
  await card(page).getByRole("button", { name: "Not now" }).click();
  await expect.poll(() => given(page)).toEqual(["deletions back", "later"]);
});

test("the button that opens the closed file list says that there is a message", async ({
  page,
}) => {
  await alone(page);
  await page.getByRole("button", { name: "Hide files" }).click();
  const button = page.getByRole("button", { name: /^Show files/ });
  await expect(button).toHaveAccessibleName("Show files");
  await tell(page, { standing: ON, joined });
  await expect(button).toHaveAccessibleName("Show files, there is a message");
  await expect(button).toHaveClass(/has-news/);
  await page.setViewportSize({ width: 390, height: 700 });
  await expect(button).toHaveAccessibleName("Show files, there is a message");
  await button.click();
  await expect(card(page)).toBeVisible();
  await card(page).getByRole("button", { name: "Show" }).click();
  await expect(dialog(page, CHANGED)).toBeVisible();
});

test("the list doesn't jump when the card goes", async ({ page }) => {
  await alone(page);
  await page.setViewportSize({ width: 1280, height: 420 });
  await tell(page, { standing: MANY }, { later: { standing: ON } });
  await expect(card(page)).toBeVisible();
  const list = page.locator(".sidebar .file-tree-root");
  const view = page.locator('.file-tree [data-slot="scroll-area-viewport"]');
  // Long enough to be scrolled, whatever is in it.
  await list.evaluate((list) => {
    const more = document.createElement("div");
    more.style.height = "600px";
    list.append(more);
  });
  const top = () => view.evaluate((view) => view.scrollTop);
  await view.evaluate((view) => view.scrollTo(0, 9999));
  const before = await top();
  await card(page).getByRole("button", { name: "Not now" }).click();
  await expect(card(page)).toHaveCount(0);
  expect(await top()).toBe(before);
  await view.evaluate((view) => view.scrollTo(0, 0));
  await expect(list).toHaveCSS("padding-bottom", "0px");
});

test("after a restore: a window that says sync is off, and the switch in Settings", async ({
  page,
}) => {
  await alone(page);
  const told = { standing: { is: "off", restored: "told" } } as const;
  const news = { standing: { is: "off", restored: "new" } } as const;
  const next = { leaveOff: told, switchOn: { standing: ON } };
  await tell(page, news, next);
  const window = dialog(page, "Sync is off on this device");
  await expect(window).toBeVisible(SOON);
  await press(page, "Sync is off on this device", "Leave it off");
  await expect(account(page)).toHaveText("AadaSync is off");
  await account(page).click();
  await expect(page.getByRole("menuitem", { name: "Switch on" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Account", exact: true }).click();
  const settings = page.locator(".account-settings");
  await expect(settings).toContainText("You restored a backup.");
  await expect(settings.getByRole("button", { name: "Switch on" })).toHaveCount(
    0,
  );
  const sync = settings.getByRole("switch", { name: "Sync" });
  await expect(sync).not.toBeChecked();
  await sync.click();
  await expect(sync).toBeChecked();
  await expect(settings).not.toContainText("You restored a backup.");
  expect(await given(page)).toEqual(["leaveOff", "switchOn"]);
  await tell(page, { standing: ON }, { switchOff: "refused" });
  await sync.click();
  await expect(settings.getByRole("alert")).toHaveText(
    "That didn’t work. Try again later.",
  );
  await expect(sync).toBeChecked();
});

test("while the files are put together, only the menu and Settings say so", async ({
  page,
}) => {
  await alone(page);
  await tell(page, { standing: { is: "joining" } });
  const words = "Putting your files togetherYou can go on writing.";
  await account(page).click();
  await expect(page.getByRole("menu")).toContainText(words);
  await expect(account(page)).toHaveText("Aada");
  await page.getByRole("menuitem", { name: "Account", exact: true }).click();
  await expect(page.locator(".account-settings")).toContainText(words);
});

test("what stopped sync is in the account menu, with what helps", async ({
  page,
}) => {
  await alone(page);
  for (const [why, line] of [
    ["no-copy", "Faden couldn’t save the safety copy"],
    ["no-room-to-join", "This device has no room left for sync."],
    ["no-room", "This device has no room left for sync."],
  ] as const) {
    await tell(page, { standing: { is: "stopped", why } });
    await expect(account(page)).toHaveText("AadaStopped");
    await account(page).click();
    await expect(page.getByRole("menu")).toContainText(line);
    await page.getByRole("menuitem", { name: "Try again" }).click();
    expect(await given(page)).toEqual(["tryAgain"]);
  }
  await tell(page, { standing: { is: "stopped", why: "old-storage" } });
  await account(page).click();
  await expect(page.getByRole("menu")).toContainText(
    "It is safe on this device. Reload Faden to try again.",
  );
  const loaded = page.waitForEvent("load");
  await page.getByRole("menuitem", { name: "Reload" }).click();
  await loaded;
});

test("how the rounds go is in the account menu, and under the name only what needs the writer", async ({
  page,
}) => {
  await alone(page);
  const at = new Date(2027, 0, 2, 14, 20).getTime();
  const menu = page.getByRole("menu");
  const says = async (words: string | RegExp, under = "") => {
    await expect(menu).toContainText(words);
    await expect(account(page)).toHaveText(`Aada${under}`);
  };
  await account(page).click();
  const HERE = "Can’t sync here";
  const cases: [Round, string | RegExp, under?: string][] = [
    [{ is: "done", checked: at }, /Up to date \((2|14):20/],
    [
      { is: "no-answer" },
      "Our server doesn’t answerFaden tries again by itself.",
    ],
    [{ is: "other-tab" }, "Syncing in another tabAccount"],
    [
      { is: "wait", until: at },
      /Sent enough for nowGoes on by itself at (2|14):20/,
    ],
    [
      { is: "full", used: 99_990_000, limit: 100_000_000 },
      "Your space is full100 MB of 100 MB used. New files stay on this device only.",
      "Your space is full",
    ],
    [
      { is: "not-kept" },
      `${HERE}This browser can’t keep what sync needs. It may be a private window.`,
      HERE,
    ],
    [
      { is: "no-crypto" },
      `${HERE}This browser can’t lock your writing. Try a newer one.`,
      HERE,
    ],
    [{ is: "newer" }, "StoppedFaden needs an update to go on.", "Stopped"],
    [
      { is: "damaged" },
      "StoppedFaden can’t go on by itself. Your writing is safe on this device.",
      "Stopped",
    ],
  ];
  for (const [round, words, under] of cases) {
    await tell(page, { standing: ON, round });
    await says(words, under);
  }

  const online = (is: boolean) =>
    page.evaluate((is) => {
      Object.defineProperty(navigator, "onLine", {
        configurable: true,
        value: is,
      });
      window.dispatchEvent(new Event(is ? "online" : "offline"));
    }, is);
  // What can't go on by itself is still said offline.
  await online(false);
  await says("Faden can’t go on by itself.", "Stopped");
  const offline = "OfflineGoes on when you’re online again.";
  await tell(page, { standing: ON, round: { is: "no-answer" } });
  await says(offline);
  await tell(page, { standing: { is: "joining" } });
  await says(offline);
  await online(true);
  await says("Putting your files together");
  await tell(page, {
    standing: { is: "joining" },
    round: { is: "done", checked: at },
  });
  await says("Putting your files together");
  // Nothing is said before the first round.
  await tell(page, { standing: ON });
  await expect(menu).toHaveText(`${ADA}AccountSign out`);
});

test("a round is said to send only once it lasts", async ({ page }) => {
  await page.clock.install();
  await alone(page);
  await account(page).click();
  const menu = page.getByRole("menu");
  const done = { is: "done", checked: Date.now() } as const;
  const round = (round: Round) => tell(page, { standing: ON, round });
  await page.clock.pauseAt(Date.now() + 60_000);
  // Its line has its place before there is one.
  await tell(page, { standing: ON });
  await expect(menu).toHaveText(`${ADA}AccountSign out`);
  const height = () => menu.evaluate((e) => (e as HTMLElement).offsetHeight);
  const before = await height();
  await round(done);
  await expect(menu).toContainText("Up to date");
  expect(await height()).toBe(before);
  await round({ is: "sending" });
  await page.clock.runFor(1500);
  await round({ is: "sending", sent: 1, of: 12 });
  await expect(menu).toContainText("Up to date");
  await round(done);
  await page.clock.runFor(1500);
  await round({ is: "sending" });
  await page.clock.runFor(1500);
  await expect(menu).toContainText("Up to date");
  await page.clock.runFor(600);
  await expect(menu).toContainText(/Syncing$|SyncingAccount/);
  await round({ is: "sending", sent: 3, of: 12 });
  await expect(menu).toContainText("Syncing 3 of 12Account");
  expect(await height()).toBe(before);
  await round({ is: "other-tab" });
  await expect(menu).toContainText("Syncing in another tab");
  expect(await height()).toBe(before);
  await round(done);
  await expect(menu).toContainText("Up to date");
  // Signed out, or off: that round is nothing any more.
  await round({ is: "sending" });
  await tell(page, { standing: { is: "off" } });
  await page.clock.runFor(3000);
  await expect(menu).toContainText("Sync is off");
});

test("what can't be sent is counted in the menu and named in Settings", async ({
  page,
}) => {
  await alone(page);
  const round = { is: "done", checked: Date.now() } as const;
  const file = (title: string, why: Left["why"], what: Left["what"]) => ({
    id: title || "none",
    title,
    folder: "",
    why,
    what,
  });
  const version = file("Ferry", "too-large", "version");
  await tell(page, { standing: ON, round, left: [version] });
  await expect(account(page)).toHaveText("Aada");
  await account(page).click();
  await expect(page.getByRole("menu")).toContainText("Up to date");
  await page.getByRole("menuitem", { name: "Account", exact: true }).click();
  const settings = page.locator(".account-settings");
  const row = settings.locator(".settings-row", { hasText: "Can’t be sent" });
  await expect(row).toHaveText(
    "Can’t be sentA named version of Ferry can’t be sent. It is safe on this device.",
  );
  await expect(settings).toContainText("Up to date");

  const one = file("The harbour", "too-large", "file");
  await tell(page, { standing: ON, round, left: [one, version] });
  const rest = "Everything else is up to date.";
  await expect(settings).toContainText(`1 file can’t be sent${rest}`);
  await expect(account(page)).toHaveText("Aada1 file can’t be sent");
  const left = [
    one,
    file("Old opening", "refused", "file"),
    file("", "unreadable", "file"),
  ];
  await tell(page, { standing: ON, round, left });
  await expect(settings).toContainText(`3 files can’t be sent${rest}`);
  await expect(row).toHaveText(
    "Can’t be sentThe harbour is too large. Old opening wasn’t accepted by our server. Our server’s copy of Untitled can’t be read. Your text is safe on this device.",
  );
  await tell(page, { standing: ON, round });
  await expect(row).toHaveCount(0);
});

test("a second device joins for real, and is told once what came in", async ({
  page,
  browser,
}) => {
  const { w } = await invited(page, await site());
  await signInLater(page, w);
  await page.locator(".tiptap").fill("Written on the first device.");
  await waitForSave(page);
  const sent = page.waitForResponse(
    (answer) =>
      new URL(answer.url()).pathname.startsWith("/api/sync") &&
      answer.request().method() !== "GET" &&
      answer.ok(),
  );
  // Once the keys are ready, sync goes on by itself.
  const code = await keysCall(page, "make");
  await sent;

  const fresh = await another(browser, w);
  await expect(dialog(fresh, "Add this device")).toBeVisible(SOON);
  await press(fresh, "Add this device", "Close dialog");
  await fresh.locator(".tiptap").fill("Written here.");
  await waitForSave(fresh);
  expect(await keysCall(fresh, "open", code)).toMatchObject({ keys: "ready" });
  await expect(account(fresh)).toHaveText("Aada");
  await expect(dialog(fresh, TOGETHER)).toBeVisible({ timeout: 40_000 });
  await press(fresh, TOGETHER, "Put together");
  await expect(card(fresh)).toBeVisible({ timeout: 40_000 });
  await fresh.reload();
  await expect(card(fresh)).toBeVisible(SOON);
  await card(fresh).getByRole("button", { name: "Show" }).click();
  await press(fresh, CHANGED, "Done");
  await expect(card(fresh)).toHaveCount(0);
  await fresh.reload();
  await expect(account(fresh)).toHaveText("Aada");
  await fresh.context().close();
});
