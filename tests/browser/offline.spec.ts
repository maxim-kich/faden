// The installable, offline web app. These tests serve a copy of the built app,
// because the development server never registers a service worker.
import { test, expect, type Page } from "@playwright/test";
import {
  cp,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
// @ts-expect-error The server is plain JavaScript.
import { startServer } from "../../server/index.js";
import { writeServiceWorker } from "../../pwa/vite-plugin";
import { built, ensureBuilt, root } from "./built";
import {
  focusWithoutFullScreen,
  keys,
  switchSource,
  viewButton,
} from "./helpers";
import { button, folderName, importScroll } from "./novel";
import { NEWEST_WAIT, TAKE_OVER_WAIT } from "../../src/platform/newestUpdate";

let dist = "";
let server: Server | undefined;
let origin = "";

test.beforeAll(async () => {
  test.setTimeout(180000);
  await ensureBuilt();
});
test.beforeEach(async () => {
  dist = await mkdtemp(path.join(os.tmpdir(), "faden-offline-"));
  await cp(built, dist, { recursive: true });
  server = await startServer({ port: 0, dist });
  origin = `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
});
async function stopServer() {
  const running = server;
  server = undefined;
  if (!running) return;
  running.closeAllConnections();
  await new Promise((done) => running.close(done));
}
test.afterEach(async () => {
  await stopServer();
  await rm(dist, { recursive: true, force: true });
});

async function firstVisit(page: Page, address = "/") {
  await page.goto(origin + address);
  await expect(page.locator(".tiptap")).toBeVisible();
  // The worker installs after the page loads and takes over this page.
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, {
    timeout: 20000,
  });
}
async function type(page: Page, text: string) {
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type(text);
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
}
/** Deploys a new version, a changed page and so a new sw.js, and checks. */
async function deploy(page: Page) {
  const index = path.join(dist, "index.html");
  await writeFile(
    index,
    (await readFile(index, "utf8")).replace(
      "<head>",
      '<head><meta name="faden-build" content="next" />',
    ),
  );
  await writeServiceWorker(dist);
  await page.evaluate(() =>
    navigator.serviceWorker.getRegistration().then((r) => r!.update()),
  );
}
/** Waits until a new version is installed and waiting. (Not with
 *  waitForFunction, which takes a promise itself for a yes.) */
const installed = (page: Page) =>
  expect
    .poll(
      () =>
        page.evaluate(() =>
          navigator.serviceWorker
            .getRegistration()
            .then((r) => r?.waiting?.state),
        ),
      { timeout: 20000 },
    )
    .toBe("installed");
/** The update button beside Writing statistics, at the foot of the file
 *  panel; its name says when it tries again. */
const updateButton = (page: Page) =>
  page.getByRole("button", {
    name: /^(Update to the new version|Try the update again)$/,
  });
/** The line above it when the writing couldn't be saved first. */
const notSaved = (page: Page) =>
  page.locator(".sidebar-update-note", {
    hasText: "Your latest changes aren't saved yet.",
  });

test("after one visit the app opens and edits with no network", async ({
  page,
  context,
}) => {
  // Comments are behind a flag; a reload keeps it, with or without network.
  await firstVisit(page, "/?flags=comments&remember");
  await expect(page).toHaveURL(origin + "/");
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
  await type(page, " Written online.");

  // No server and no network at all.
  await stopServer();
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(".tiptap")).toContainText("Written online.");
  await expect(page.getByText("Offline", { exact: true })).toBeVisible();
  await type(page, " Written offline.");

  // Every built file, including each part loaded on demand, comes from the
  // cache.
  const files: string[] = JSON.parse(
    (await readFile(path.join(dist, "sw.js"), "utf8")).match(
      /const FILES = (\[.*?\]);/,
    )![1],
  );
  for (const part of [
    "Comments-",
    "CommentsUI",
    "HistoryPanel",
    "SearchList",
    "ProjectReplaceDialog",
  ])
    expect(files.some((f) => f.includes(part))).toBe(true);
  expect(
    await page.evaluate(
      (files) =>
        Promise.all(
          files.map((f) =>
            fetch(f).then(
              (r) => (r.ok ? "" : `${f} ${r.status}`),
              () => `${f} failed`,
            ),
          ),
        ).then((all) => all.filter(Boolean)),
      files,
    ),
  ).toEqual([]);

  // Parts loaded on demand open and work.
  await switchSource(page);
  await expect(page.locator(".cm-content")).toContainText("Written offline.");
  await switchSource(page);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await settings.getByRole("tab", { name: "About" }).click();
  await expect(settings.locator('[data-row="Works offline"]')).toContainText(
    "Ready",
  );
  // No new version: just the number, with nothing to update.
  await expect(settings.getByText(/^Version \S+$/)).toBeVisible();
  await expect(settings.getByRole("button", { name: /update/i })).toHaveCount(
    0,
  );
  await settings.getByRole("tab", { name: "Storage and backup" }).click();
  // The offline copy of the app counts in the space used.
  await settings.getByRole("button", { name: "Show details" }).click();
  await expect(settings.locator('[data-row="Space used"]')).toContainText(
    /Offline app\s*[1-9][\d.,]* MB/,
  );
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);

  await page.locator(".tiptap").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+Alt+KeyM");
  const note = page.getByRole("textbox", { name: "Comment", exact: true });
  await expect(note).toBeFocused();
  await note.fill("Noted offline.");
  await note.press("ControlOrMeta+Enter");
  await expect(note).toHaveCount(0);
  await expect(page.locator(".tiptap .comment-anchor")).not.toHaveCount(0);

  await page.getByRole("button", { name: "File menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Export" }).click();
  const exporting = page.getByRole("dialog", { name: "Export" });
  await expect(exporting).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(exporting).toHaveCount(0);

  await page.keyboard.press("ControlOrMeta+Shift+h");
  const replace = page.getByRole("dialog", { name: "Replace in all files" });
  await replace
    .getByRole("textbox", { name: "Find in all files" })
    .fill("offline");
  await expect(replace.locator(".project-replace-title")).not.toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(replace).toHaveCount(0);

  await page.keyboard.press("ControlOrMeta+o");
  const find = page.getByRole("combobox", { name: "Find file", exact: true });
  await expect(find).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(find).toHaveCount(0);

  await viewButton(page, "Version history");
  const history = page.getByRole("dialog", { name: "Version history" });
  await expect(history.getByText("Current version")).toBeVisible();
  await history.getByRole("button", { name: "Close version history" }).click();
  await expect(history).toHaveCount(0);

  // The rest, after another start without a network.
  await page.reload();
  await expect(page.locator(".tiptap")).toContainText("Written offline.");
  await page.getByRole("button", { name: "Join", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("textbox")).not.toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: /^Writing statistics/ }).click();
  const statistics = page.getByRole("dialog", { name: "Writing statistics" });
  await expect(statistics.getByRole("heading")).not.toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(statistics).toHaveCount(0);

  // A Scroll, in both views.
  await importScroll(page);
  await folderName(page, "Novel").click();
  await expect(page.locator(".scroll-editor .tiptap")).toContainText(
    "Rain fell.",
  );
  await switchSource(page);
  await expect(page.locator(".cm-content").first()).toBeVisible();
  await switchSource(page);
  await expect(page.locator(".scroll-editor .tiptap")).toBeVisible();
  await button(page, "Middle").click();
  await page.getByRole("button", { name: "File menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete file" }).click();
  await page.getByRole("button", { name: "Move to Trash" }).click();
  await page.getByRole("button", { name: /^Trash/ }).click();
  const trash = page.getByRole("dialog", { name: "Trash" });
  await expect(trash).toContainText("Middle");
  await page.keyboard.press("Escape");
  await expect(trash).toHaveCount(0);
  await expect(page.getByText(/couldn’t be opened/)).toHaveCount(0);
});

test("the licenses load only when asked, from this build's own file, and say where they are when they can't load", async ({
  page,
  context,
}) => {
  const asked: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("licenses")) asked.push(r.url());
  });
  await firstVisit(page);
  // The offline worker doesn't download them with the app.
  expect(await readFile(path.join(dist, "sw.js"), "utf8")).not.toContain(
    "licenses",
  );
  expect(asked).toEqual([]);

  const openLicenses = async () => {
    await page.keyboard.press("ControlOrMeta+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("tab", { name: "About" }).click();
    await settings
      .getByRole("button", { name: "Licenses", exact: true })
      .click();
    return settings.getByRole("region", { name: "Licenses" });
  };

  // The first press with no network: a sentence, never an empty box.
  const port = (server!.address() as { port: number }).port;
  await stopServer();
  await context.setOffline(true);
  const licenses = await openLicenses();
  await expect(licenses).toContainText("couldn’t be loaded here");
  await expect(licenses).toContainText(
    "github.com/maxim-kich/faden/blob/main/THIRD_PARTY_NOTICES.md",
  );

  // Online again, the next press loads them, from the build's own file.
  await context.setOffline(false);
  server = await startServer({ port, dist });
  await page.getByRole("button", { name: "Licenses", exact: true }).click();
  await expect(licenses).toHaveCount(0);
  await page.getByRole("button", { name: "Licenses", exact: true }).click();
  await expect(licenses).toContainText("Third-party notices");
  expect(asked.at(-1)).toMatch(/\/assets\/licenses-[^/]+\.txt$/);
});

test("a new deploy waits for the writer, then reloads into it with the writing kept", async ({
  page,
}) => {
  await firstVisit(page);
  await type(page, " Kept across the update.");
  await page.evaluate(() => ((window as any).sameDocument = true));

  // Deploy a new version: a changed page, so a new sw.js.
  const index = path.join(dist, "index.html");
  await writeFile(
    index,
    (await readFile(index, "utf8")).replace(
      "<head>",
      '<head><meta name="faden-build" content="next" />',
    ),
  );
  await writeServiceWorker(dist);
  await page.evaluate(() =>
    navigator.serviceWorker.getRegistration().then((r) => r!.update()),
  );

  // An icon at the foot of the file panel, right of Writing statistics; the
  // floating notice isn't needed while the panel is in view.
  const notice = updateButton(page);
  await expect(notice).toBeVisible({ timeout: 20000 });
  await expect(notice).toHaveAccessibleName("Update to the new version");
  await expect(
    page.locator(".sidebar-footer .stats-trigger + .sidebar-update"),
  ).toHaveCount(1);
  // In the colour of Writing statistics beside it, dot included, so it is
  // as readable as its neighbours in any theme.
  const colours = await page.evaluate(() => {
    const stats = document.querySelector(".stats-trigger")!;
    const update = document.querySelector(".sidebar-update")!;
    return [
      getComputedStyle(stats).color,
      getComputedStyle(update).color,
      getComputedStyle(update, "::after").backgroundColor,
    ];
  });
  expect(new Set(colours).size).toBe(1);
  await expect(page.locator(".update-notice")).toHaveCount(0);
  // Settings → About offers it too, above the version number.
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("tab", { name: "About" }).click();
  const update = settings.getByRole("button", {
    name: "Update to the new version",
  });
  await expect(update).toBeVisible();
  const version = settings.getByText(/^Version \S+$/);
  expect((await update.boundingBox())!.y).toBeLessThan(
    (await version.boundingBox())!.y,
  );
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  // A pause on purpose: nothing reloads by itself, the same page stays open.
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as any).sameDocument)).toBe(true);
  await expect(page.locator('meta[name="faden-build"]')).toHaveCount(0);

  await updateButton(page).click();
  await expect(page.locator('meta[name="faden-build"]')).toHaveCount(1, {
    timeout: 20000,
  });
  await expect(page.locator(".tiptap")).toContainText(
    "Kept across the update.",
  );
  await expect(notice).toHaveCount(0);
});

test("a first visit offers no update, also when the browser tells of the install late; the next version is offered", async ({
  page,
}) => {
  // As Safari sometimes does: "installed" is heard once the first worker
  // already controls the page.
  await page.addInitScript(() => {
    const sw = navigator.serviceWorker;
    sw.addEventListener(
      "controllerchange",
      () => {
        const worker = sw.controller!;
        Object.defineProperty(worker, "state", {
          value: "installed",
          configurable: true,
        });
        worker.dispatchEvent(new Event("statechange"));
        delete (worker as { state?: string }).state;
        (window as any).toldLate = true;
      },
      { once: true },
    );
  });
  await firstVisit(page);
  await page.waitForFunction(() => (window as any).toldLate);
  await type(page, " Kept.");
  await expect(updateButton(page)).toHaveCount(0);

  await deploy(page);
  await expect(updateButton(page)).toBeVisible({ timeout: 20000 });
  await updateButton(page).click();
  await expect(page.locator('meta[name="faden-build"]')).toHaveCount(1, {
    timeout: 20000,
  });
  await expect(page.locator(".tiptap")).toContainText(" Kept.");
});

test("on a wide window, the update shows as the file panel's button or, closed, above Settings in its strip, never as a note", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await firstVisit(page, "/");
  await deploy(page);
  const notice = page.locator(".update-notice");
  // With the file list open, its own button.
  await expect(updateButton(page)).toBeVisible({ timeout: 20000 });
  await expect(notice).toHaveCount(0);

  // Closed: the button above Settings in the strip, its tooltip to the
  // right, and still no note.
  await page.getByRole("button", { name: "Hide files" }).click();
  const strip = page.getByRole("navigation", { name: "Files" });
  const update = strip.getByRole("button", {
    name: "Update to the new version",
  });
  const settings = strip.getByRole("button", { name: "Settings" });
  await expect(update).toBeVisible();
  const [above, gear] = [
    (await update.boundingBox())!,
    (await settings.boundingBox())!,
  ];
  expect(above.y + above.height).toBeLessThanOrEqual(gear.y);
  expect(Math.round(above.x + above.width / 2)).toBe(
    Math.round(gear.x + gear.width / 2),
  );
  await update.hover();
  await expect(page.getByRole("tooltip")).toHaveText(
    "Update to the new version",
  );
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveAttribute(
    "data-side",
    "right",
  );
  await expect(notice).toHaveCount(0);

  // Focus mode shows only the writing; the button is back as it ends.
  await focusWithoutFullScreen(page);
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(page.locator(".app.focus-mode")).toBeVisible();
  await expect(update).toHaveCount(0);
  await expect(notice).toHaveCount(0);
  await page.getByRole("button", { name: "Exit focus" }).click();
  await expect(update).toBeVisible();

  // Phones keep the note.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(notice).toContainText("Update available");
  // …as today's rounded note.
  await expect(notice).toHaveCSS("border-radius", "999px");
});

test("on a phone, with the file panel closed, the update shows as a notice clear of the formatting bar", async ({
  page,
}) => {
  await firstVisit(page);
  await deploy(page);
  const notice = page.locator(".update-notice");
  await expect(updateButton(page)).toBeVisible({ timeout: 20000 });
  await expect(notice).toHaveCount(0);

  // On a phone the file panel is closed: the notice sits above the
  // formatting bar, not over it.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(notice).toBeVisible();
  const bar = (await page.locator(".formatbar").boundingBox())!;
  const box = (await notice.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
  // On a small phone the bar still fits on one row; narrower still, it
  // wraps onto two. Either way the notice clears it.
  for (const { width, rows } of [
    { width: 320, rows: 1 },
    { width: 230, rows: 2 },
  ]) {
    await page.setViewportSize({ width, height: 700 });
    await expect
      .poll(async () => {
        const bar = (await page.locator(".formatbar").boundingBox())!;
        const box = (await notice.boundingBox())!;
        return box.y + box.height <= bar.y && bar.height > 60 === rows > 1;
      })
      .toBe(true);
  }
  // Opened, the file panel shows the button.
  await page.getByRole("button", { name: "Show files" }).click();
  await expect(
    page.getByRole("dialog").locator(".sidebar-update"),
  ).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test("an update started from the file panel carries over to the notice when the window narrows to a phone's", async ({
  page,
}) => {
  test.setTimeout(60000);
  // Once told to, holds every save of the writing for good.
  await page.addInitScript(() => {
    const saves = ((window as any).saves = { holding: false });
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: any,
      key?: IDBValidKey,
    ) {
      if (!saves.holding || !/^faden\.w\.[^.]+\.body\.[^.]+$/.test(String(key)))
        return put.call(this, value, key);
      const wait = () => {
        const request = this.count(key);
        request.onsuccess = () => wait();
        return request;
      };
      return wait();
    };
  });
  page.on("dialog", (dialog) => dialog.dismiss());
  await firstVisit(page);
  await deploy(page);
  await expect(updateButton(page)).toBeVisible({ timeout: 20000 });
  await page.evaluate(() => ((window as any).saves.holding = true));
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type(" Held.");
  await expect(page.locator(".save-indicator")).not.toHaveText("Saved");

  await updateButton(page).click();
  // On a phone, where the file panel closes, the notice takes over.
  await page.setViewportSize({ width: 390, height: 844 });
  // The same attempt, still under way: Reload can't start a second one.
  const notice = page.locator(".update-notice");
  await expect(
    notice.getByRole("button", { name: "Updating…" }),
  ).toBeDisabled();
  // When it gives up, the notice says why, and can try again.
  await expect(notice).toContainText("Your latest changes aren't saved yet.", {
    timeout: 20000,
  });
  await expect(notice.getByRole("button", { name: "Try again" })).toBeEnabled();
  await expect(page.locator('meta[name="faden-build"]')).toHaveCount(0);
  await expect(page.locator(".tiptap")).toContainText(" Held.");
});

for (const outcome of ["works", "fails"])
  test(`when more is typed while an update takes over, and saving it ${outcome}, ${outcome === "works" ? "the page reloads after that" : "the page stays and says so"}`, async ({
    page,
  }) => {
    // Types as the app tells the new version to take over: later, on a busy
    // machine, the page could have reloaded first, with nothing to save.
    // From then on, holds each save of the writing just before it is written.
    await page.addInitScript(() => {
      // The app gives up on a save after 10 seconds. Not here, however slow
      // the machine is; the next test is about that.
      const timeout = window.setTimeout;
      window.setTimeout = ((run: () => void, ms?: number, ...args: any[]) =>
        ms === 10_000
          ? 0
          : timeout(run, ms, ...args)) as typeof window.setTimeout;
      const test = ((window as any).updateTest = {
        holding: false,
        held: [] as string[],
        tookOver: false,
        outcome: "" as "" | "works" | "fails",
      });
      const post = ServiceWorker.prototype.postMessage;
      ServiceWorker.prototype.postMessage = function (
        this: ServiceWorker,
        message: any,
        ...rest: any[]
      ) {
        // Other messages, such as the question which version a worker
        // runs, go through as they are, with their reply port.
        if (message === "margin:activate") {
          test.holding = true;
          document.querySelector<HTMLElement>(".tiptap")!.focus();
          document.execCommand("insertText", false, " Two.");
        }
        (post as any).call(this, message, ...rest);
      };
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (
        this: IDBObjectStore,
        value: any,
        key?: IDBValidKey,
      ) {
        if (
          !test.holding ||
          !/^faden\.w\.[^.]+\.body\.[^.]+$/.test(String(key))
        )
          return put.call(this, value, key);
        test.held.push(value.markdown);
        // Each request keeps the transaction open until the next one.
        const wait = () => {
          const request = this.count(key);
          request.onsuccess = () => {
            if (!test.outcome) wait();
            else if (test.outcome === "works") put.call(this, value, key);
            else this.transaction.abort();
          };
          return request;
        };
        return wait();
      };
    });
    const dialogs: string[] = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      return dialog.dismiss();
    });
    await firstVisit(page);
    await type(page, " One.");
    const index = path.join(dist, "index.html");
    await writeFile(
      index,
      (await readFile(index, "utf8")).replace(
        "<head>",
        '<head><meta name="faden-build" content="next" />',
      ),
    );
    await writeServiceWorker(dist);
    await page.evaluate(() =>
      navigator.serviceWorker.getRegistration().then((r) => r!.update()),
    );
    await installed(page);
    await page.evaluate(() => {
      navigator.serviceWorker.addEventListener(
        "controllerchange",
        () => ((window as any).updateTest.tookOver = true),
      );
    });
    await updateButton(page).click();
    await page.waitForFunction(() => (window as any).updateTest.tookOver);
    await page.waitForFunction(() =>
      (window as any).updateTest.held.at(-1)?.endsWith(" One. Two."),
    );
    // A pause on purpose, longer than the app waits for the new version:
    // the page neither reloads nor asks whether to leave.
    await page.waitForTimeout(4500);
    expect(dialogs).toEqual([]);
    await expect(page.locator('meta[name="faden-build"]')).toHaveCount(0);

    await page.evaluate((outcome) => {
      (window as any).updateTest.outcome = outcome;
    }, outcome);
    if (outcome === "fails") {
      await expect(notSaved(page)).toBeVisible();
      await expect(page.getByRole("alert")).toContainText("couldn’t be saved");
      await expect(page.locator(".tiptap")).toContainText(" One. Two.");
      await expect(page.locator('meta[name="faden-build"]')).toHaveCount(0);
      // Once saving works again, so does the update.
      await page.evaluate(() => {
        (window as any).updateTest.outcome = "works";
      });
      await page.getByRole("button", { name: "Try the update again" }).click();
    }
    await expect(page.locator('meta[name="faden-build"]')).toHaveCount(1, {
      timeout: 20000,
    });
    await expect(page.locator(".tiptap")).toContainText(" One. Two.");
    expect(dialogs).toEqual([]);
  });

test("when saving never finishes, Reload can be used again and says why", async ({
  page,
}) => {
  test.setTimeout(90000);
  // Once told to, holds each save of the writing, until enough may go.
  await page.addInitScript(() => {
    const saves = ((window as any).saves = {
      holding: false,
      held: [] as string[],
      go: 0,
    });
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: any,
      key?: IDBValidKey,
    ) {
      if (!saves.holding || !/^faden\.w\.[^.]+\.body\.[^.]+$/.test(String(key)))
        return put.call(this, value, key);
      const number = saves.held.push(value.markdown);
      const wait = () => {
        const request = this.count(key);
        request.onsuccess = () => {
          if (number > saves.go) wait();
          else put.call(this, value, key);
        };
        return request;
      };
      return wait();
    };
    const post = ServiceWorker.prototype.postMessage;
    ServiceWorker.prototype.postMessage = function (
      this: ServiceWorker,
      message: any,
      ...rest: any[]
    ) {
      // Typed as the new version takes over, as above; other messages go
      // through as they are.
      if (message === "margin:activate") {
        saves.holding = true;
        document.querySelector<HTMLElement>(".tiptap")!.focus();
        document.execCommand("insertText", false, " Two.");
      }
      (post as any).call(this, message, ...rest);
    };
  });
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.type());
    return dialog.dismiss();
  });
  await firstVisit(page);
  await type(page, " One.");
  const index = path.join(dist, "index.html");
  await writeFile(
    index,
    (await readFile(index, "utf8")).replace(
      "<head>",
      '<head><meta name="faden-build" content="next" />',
    ),
  );
  await writeServiceWorker(dist);
  await page.evaluate(() =>
    navigator.serviceWorker.getRegistration().then((r) => r!.update()),
  );
  await installed(page);
  await updateButton(page).click();

  // Once after the new version took over, once as Reload is first pressed.
  for (let i = 0; i < 2; i++) {
    const again = page.getByRole("button", { name: "Try the update again" });
    await expect(again).toBeEnabled({ timeout: 25000 });
    await expect(notSaved(page)).toBeVisible();
    if (!i) {
      await again.click();
      // Busy, under its own name, until it gives up again.
      await expect(
        page.getByRole("button", { name: "Updating…" }),
      ).toBeDisabled();
    }
  }
  await expect(page.locator(".tiptap")).toContainText(" One. Two.");
  await expect(page.locator('meta[name="faden-build"]')).toHaveCount(0);

  // An older save finishing says nothing about the newest text.
  const held = (text: string) =>
    page.waitForFunction(
      (text) => (window as any).saves.held.at(-1)?.endsWith(text),
      text,
    );
  await held(" One. Two.");
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.insertText(" Three.");
  await expect(page.locator(".tiptap")).toContainText(" Two. Three.");
  await page.evaluate(() => (window as any).saves.go++);
  await held(" One. Two. Three.");
  await page.waitForTimeout(500); // On purpose: the line stays.
  await expect(notSaved(page)).toBeVisible();

  // Once that is saved, the line goes, and nothing reloads by itself.
  await page.evaluate(() => {
    (window as any).saves.go = Infinity;
  });
  await expect(updateButton(page)).toHaveAccessibleName(
    "Update to the new version",
  );
  await expect(notSaved(page)).toHaveCount(0);
  await page.waitForTimeout(500); // On purpose, as above.
  await expect(page.locator('meta[name="faden-build"]')).toHaveCount(0);
  await updateButton(page).click();
  await expect(page.locator('meta[name="faden-build"]')).toHaveCount(1, {
    timeout: 20000,
  });
  await expect(page.locator(".tiptap")).toContainText(" Two. Three.");
  expect(dialogs).toEqual([]);
});

test("Reload moves to the new version even if the browser offers it a moment late", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const { get } = Object.getOwnPropertyDescriptor(
      ServiceWorkerRegistration.prototype,
      "waiting",
    )!;
    let clicked = -Infinity;
    addEventListener("click", () => (clicked = performance.now()), true);
    Object.defineProperty(ServiceWorkerRegistration.prototype, "waiting", {
      get() {
        return performance.now() - clicked < 25 ? null : get!.call(this);
      },
    });
  });
  await firstVisit(page);
  await type(page, " Kept.");
  const index = path.join(dist, "index.html");
  await writeFile(
    index,
    (await readFile(index, "utf8")).replace(
      "<head>",
      '<head><meta name="faden-build" content="next" />',
    ),
  );
  await writeServiceWorker(dist);
  await page.evaluate(() =>
    navigator.serviceWorker.getRegistration().then((r) => r!.update()),
  );
  // A phone's floating notice, with the file panel closed, works the same
  // way.
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .locator(".update-notice")
    .getByRole("button", { name: "Reload" })
    .click();
  await expect(page.locator('meta[name="faden-build"]')).toHaveCount(1, {
    timeout: 20000,
  });
  await expect(page.locator(".tiptap")).toContainText(" Kept.");
});

/**
 * Deploys a version named `name`, without telling the open page. Each
 * version has a file of its own, loaded only when asked (`loadOwnFile`),
 * as the app's chunks are, which the next version no longer has.
 */
async function deployAs(name: string) {
  const assets = path.join(dist, "assets");
  for (const file of await readdir(assets))
    if (/^only-.+\.js$/.test(file)) await rm(path.join(assets, file));
  await writeFile(
    path.join(assets, `only-${name}.js`),
    `window.ownFile = ${JSON.stringify(name)};`,
  );
  const index = path.join(dist, "index.html");
  const page = (await readFile(index, "utf8")).replace(
    /<meta name="faden-build" content="[^"]*" \/>/,
    "",
  );
  await writeFile(
    index,
    page.replace(
      "<head>",
      `<head><meta name="faden-build" content="${name}" />`,
    ),
  );
  await writeServiceWorker(dist);
}
/** Loads the file only version `name` has; resolves to what it says. */
const loadOwnFile = (page: Page, name: string) =>
  page.evaluate(
    (name) =>
      new Promise<string>((done, fail) => {
        const script = document.createElement("script");
        script.src = `/assets/only-${name}.js`;
        script.onload = () => done((window as any).ownFile);
        script.onerror = () => fail(new Error(`only-${name}.js didn't load`));
        document.head.append(script);
      }),
    name,
  );
/** Which deploy the page runs, by the name `deployAs` gave it. */
const build = (page: Page) => page.locator('meta[name="faden-build"]');
/** A version found by the page's own check, installed and waiting. */
async function waitingFound(page: Page) {
  await page.evaluate(() =>
    navigator.serviceWorker.getRegistration().then((r) => r!.update()),
  );
  await installed(page);
  await expect(updateButton(page)).toBeVisible();
}
/** The server goes away: its port refuses, or takes connections and never
 *  answers. Resolves to what brings nothing back. */
async function serverGone(how: "refuses" | "never answers") {
  const port = Number(new URL(origin).port);
  await stopServer();
  const held = new Set<net.Socket>();
  const silent = net.createServer((socket) => {
    held.add(socket);
    socket.on("error", () => {});
  });
  if (how === "never answers")
    await new Promise<void>((done) =>
      silent.listen(port, "127.0.0.1", () => done()),
    );
  return async () => {
    held.forEach((socket) => socket.destroy());
    await new Promise((done) => silent.close(done));
  };
}
/** The workers as this page sees them: which one was last asked to take
 *  over, and whether it is the active one, the waiting one or the
 *  controller. Attached to the test, so a failure explains itself. */
async function logWorkers(page: Page, title: string) {
  const workers = await page.evaluate(async () => {
    const r = (await navigator.serviceWorker.getRegistration())!;
    const asked: ServiceWorker | undefined = (window as any).asked?.at(-1);
    const controller = navigator.serviceWorker.controller;
    return {
      asked: asked?.state ?? null,
      askedIsActive: !!asked && asked === r.active,
      askedIsWaiting: !!asked && asked === r.waiting,
      askedIsController: !!asked && asked === controller,
      active: r.active?.state ?? null,
      waiting: r.waiting?.state ?? null,
      installing: r.installing?.state ?? null,
      controllerIsActive: !!controller && controller === r.active,
    };
  });
  await test.info().attach(title, {
    body: JSON.stringify(workers, null, 2),
    contentType: "application/json",
  });
}

test("one press of Update moves to the newest version, not the older one that waited", async ({
  page,
}) => {
  test.setTimeout(60000);
  await firstVisit(page);
  await type(page, " Kept.");
  // A version found while the tab was in view, which then sat in the
  // background: a newer one is deployed, and the tab doesn't check again.
  await deployAs("second");
  await waitingFound(page);
  await deployAs("third");

  await updateButton(page).click();
  await expect(build(page)).toHaveAttribute("content", "third", {
    timeout: 20000,
  });
  await expect(page.locator(".tiptap")).toContainText(" Kept.");
  // On the newest: nothing waits, so nothing more to press.
  expect(
    await page.evaluate(() =>
      navigator.serviceWorker.getRegistration().then((r) => !!r!.waiting),
    ),
  ).toBe(false);
  await expect(updateButton(page)).toHaveCount(0);
});

test("while Update checks for the newest version, every control says so, readably, and none starts a second attempt", async ({
  page,
}) => {
  test.setTimeout(90000);
  // Holds the check for a new version until the test lets it go, with no
  // time limit meanwhile, and counts the checks started.
  await page.addInitScript((limit) => {
    const timeout = window.setTimeout;
    window.setTimeout = ((run: () => void, ms?: number, ...args: any[]) =>
      ms === limit ? 0 : timeout(run, ms, ...args)) as typeof window.setTimeout;
    const gate = ((window as any).gate = {
      holding: false,
      checks: 0,
      release: () => {},
    });
    const update = ServiceWorkerRegistration.prototype.update;
    ServiceWorkerRegistration.prototype.update = function (
      this: ServiceWorkerRegistration,
    ) {
      if (!gate.holding) return update.call(this);
      gate.checks++;
      return new Promise((done, fail) => {
        gate.release = () => update.call(this).then(done, fail);
      });
    };
  }, NEWEST_WAIT);
  await firstVisit(page);
  await type(page, " One.");
  await deployAs("second");
  await waitingFound(page);
  await page.evaluate(() => ((window as any).gate.holding = true));
  const checks = () => page.evaluate(() => (window as any).gate.checks);

  // Started from the keyboard, in the file panel.
  const sidebar = page.locator(".sidebar-update");
  await sidebar.focus();
  await page.keyboard.press("Enter");
  await expect.poll(checks).toBe(1);
  await expect(sidebar).toHaveAccessibleName("Updating…");
  await expect(sidebar).toHaveAttribute("aria-disabled", "true");
  await expect(sidebar).toBeFocused();
  // Announced once, wherever focus is.
  await expect(
    page.getByRole("status").filter({ hasText: /^Updating…$/ }),
  ).toHaveCount(1);
  // Readable, as before; the icon turns, and stays still with reduced
  // motion.
  expect(await sidebar.evaluate((b) => getComputedStyle(b).opacity)).toBe("1");
  const turning = () =>
    sidebar
      .locator("svg")
      .evaluate((icon) => getComputedStyle(icon).animationName);
  expect(await turning()).toBe("update-icon-turn");
  // It turns for the whole wait, not once.
  expect(
    await sidebar
      .locator("svg")
      .evaluate((icon) => getComputedStyle(icon).animationIterationCount),
  ).toBe("infinite");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await turning()).toBe("none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // Neither Enter, Space nor a click starts another.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await sidebar.click({ force: true });

  // Writing goes on meanwhile.
  await page.locator(".tiptap").click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.type(" Two.");

  // Settings → About shows the same attempt.
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("tab", { name: "About" }).click();
  const about = settings.getByRole("button", { name: "Updating…" });
  await expect(about).toHaveAttribute("aria-disabled", "true");
  expect(await about.evaluate((b) => getComputedStyle(b).opacity)).toBe("1");
  // The dialog hides the rest of the page from assistive technology, so it
  // announces progress itself: still once.
  await expect(
    page.getByRole("status").filter({ hasText: /^Updating…$/ }),
  ).toHaveCount(1);
  await expect(
    settings.getByRole("status").filter({ hasText: /^Updating…$/ }),
  ).toHaveCount(1);
  await about.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("Enter");
  await about.click({ force: true });
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);

  // So does a phone's notice, with the file panel closed.
  await page.setViewportSize({ width: 390, height: 844 });
  const notice = page.locator(".update-notice");
  await expect(notice).toContainText("Update available");
  // Its own status is only its text: progress is announced once.
  await expect(
    page.getByRole("status").filter({ hasText: "Updating…" }),
  ).toHaveCount(1);
  const reload = notice.getByRole("button", { name: "Updating…" });
  await expect(reload).toHaveAttribute("aria-disabled", "true");
  await reload.click({ force: true });
  expect(await checks()).toBe(1);

  // Let go: the page moves on, with what was typed meanwhile.
  await page.evaluate(() => (window as any).gate.release());
  await expect(build(page)).toHaveAttribute("content", "second", {
    timeout: 20000,
  });
  await expect(page.locator(".tiptap")).toContainText(" One. Two.");
  await expect(
    page.getByRole("status").filter({ hasText: "Updating…" }),
  ).toHaveCount(0);
});

for (const how of ["refuses", "never answers"] as const)
  test(`when the server ${how}, Update moves to the version that waited within its limits`, async ({
    page,
  }) => {
    test.setTimeout(60000);
    await firstVisit(page);
    await type(page, " Kept.");
    await deployAs("second");
    await waitingFound(page);
    const restore = await serverGone(how);
    try {
      const start = Date.now();
      await updateButton(page).click();
      await expect(build(page)).toHaveAttribute("content", "second", {
        timeout: NEWEST_WAIT + TAKE_OVER_WAIT + 5000,
      });
      const took = Date.now() - start;
      expect(took).toBeLessThan(NEWEST_WAIT + TAKE_OVER_WAIT + 5000);
      // Not before the check's limit when the server never answers.
      if (how === "never answers")
        expect(took).toBeGreaterThanOrEqual(NEWEST_WAIT);
      await expect(page.locator(".tiptap")).toContainText(" Kept.");
    } finally {
      await restore();
    }
  });

test("when the new version doesn't take over in time, the page stays, says so, and Update can be pressed again", async ({
  page,
}) => {
  test.setTimeout(60000);
  // The first request to take over is lost on its way, as a browser that
  // can't start the new version in time would leave it.
  await page.addInitScript(() => {
    const asked: ServiceWorker[] = ((window as any).asked = []);
    let lose = true;
    const post = ServiceWorker.prototype.postMessage;
    ServiceWorker.prototype.postMessage = function (
      this: ServiceWorker,
      message: any,
      ...rest: any[]
    ) {
      if (message !== "margin:activate")
        return (post as any).call(this, message, ...rest);
      asked.push(this);
      if (lose) lose = false;
      else post.call(this, message);
    };
  });
  page.on("dialog", (dialog) => dialog.dismiss());
  await firstVisit(page);
  await type(page, " Kept.");
  await deployAs("second");
  await waitingFound(page);
  await page.evaluate(() => ((window as any).sameDocument = true));

  await updateButton(page).click();
  const note = page.locator(".sidebar-update-note", {
    hasText: "The update didn't finish. Try again in a moment.",
  });
  await expect(note).toBeVisible({ timeout: NEWEST_WAIT + TAKE_OVER_WAIT });
  // Not a problem with the writing, and nothing reloaded.
  await expect(notSaved(page)).toHaveCount(0);
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  expect(await page.evaluate(() => (window as any).sameDocument)).toBe(true);
  await expect(build(page)).toHaveCount(0);
  const again = page.getByRole("button", { name: "Try the update again" });
  await expect(again).toBeEnabled();

  await logWorkers(page, "workers before the retry");
  await again.click();
  await expect(build(page)).toHaveAttribute("content", "second", {
    timeout: 20000,
  });
  await expect(page.locator(".tiptap")).toContainText(" Kept.");
});

test("a tab left on an older version still loads its own files after another tab skips a version, and the old files go once it closes", async ({
  page,
  context,
}) => {
  test.setTimeout(90000);
  await deployAs("first");
  await firstVisit(page);
  const left = await context.newPage();
  await left.goto(origin);
  await expect(left.locator(".tiptap")).toBeVisible();
  await left.waitForFunction(() => !!navigator.serviceWorker.controller);

  // One tab moves from the first version past the second to the third.
  await deployAs("second");
  await waitingFound(page);
  await deployAs("third");
  await updateButton(page).click();
  await expect(build(page)).toHaveAttribute("content", "third", {
    timeout: 20000,
  });

  // The other, still on the first, loads a file only the first version has,
  // which the server no longer has either.
  await expect(build(left)).toHaveAttribute("content", "first");
  expect(
    await stat(path.join(dist, "assets/only-first.js")).catch(() => null),
  ).toBe(null);
  expect(await loadOwnFile(left, "first")).toBe("first");

  // Once no page runs the first version, a later page load removes its
  // files, and those of the second, which no page ran.
  await left.close();
  const caches = () =>
    page.evaluate(async () =>
      (await window.caches.keys()).filter((name) => name.startsWith("margin-")),
    );
  await expect
    .poll(
      async () => {
        await page.reload();
        await expect(page.locator(".tiptap")).toBeVisible();
        return (await caches()).length;
      },
      { timeout: 30000 },
    )
    .toBe(1);
});

test("an update keeps only its own page, and a changed header is an update", async ({
  page,
}) => {
  await firstVisit(page);
  const update = () =>
    page.evaluate(async () => {
      const registration = (await navigator.serviceWorker.getRegistration())!;
      const worker = new Promise<ServiceWorker>((found) =>
        registration.addEventListener(
          "updatefound",
          () => found(registration.installing!),
          { once: true },
        ),
      );
      // A failed install may reject the check itself in some browsers.
      registration.update().catch(() => {});
      const installing = await worker;
      return new Promise<string>((done) => {
        const settled = () => {
          if (installing.state !== "installing") done(installing.state);
        };
        installing.addEventListener("statechange", settled);
        settled();
      });
    });
  const before = await page.evaluate(() => caches.keys());
  // Only the headers change, and while that deploy spreads the server still
  // answers with the page from before it.
  const index = path.join(dist, "index.html");
  const oldPage = await readFile(index, "utf8");
  await writeFile(
    path.join(dist, "_headers"),
    (await readFile(path.join(dist, "_headers"), "utf8")) + "\n# Changed.\n",
  );
  await writeServiceWorker(dist);
  const newPage = await readFile(index, "utf8");
  expect(newPage).not.toBe(oldPage);
  await writeFile(index, oldPage);
  expect(await update()).toBe("redundant");
  await expect.poll(() => page.evaluate(() => caches.keys())).toEqual(before);
  // Once the matching page is served, the next check installs it.
  await writeFile(index, newPage);
  expect(await update()).toBe("installed");
  await expect(updateButton(page)).toBeVisible();
});

test("an older tab can't save over writing from a newer version, and the recovery screen offers the update", async ({
  page,
}) => {
  await firstVisit(page);
  await type(page, " Saved before.");
  // A newer version in another tab has saved its own format.
  const saved = (change: boolean) =>
    page.evaluate(
      (change) =>
        new Promise<any>((resolve, reject) => {
          const open = indexedDB.open("keyval-store");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const tx = open.result.transaction("keyval", "readwrite");
            const store = tx.objectStore("keyval");
            let value: any;
            const get = store.get("faden.format");
            get.onsuccess = () => {
              value = get.result;
              if (change) {
                value = { ...value, format: 3, future: "kept" };
                store.put(value, "faden.format");
              }
            };
            tx.oncomplete = () => {
              open.result.close();
              resolve(value);
            };
            tx.onerror = () => reject(tx.error);
          };
        }),
      change,
    );
  const newer = await saved(true);
  await page.locator(".tiptap").click();
  await page.keyboard.type("Typed in the old tab. ");
  await expect(page.locator(".save-indicator")).toHaveText("Not saved");
  const alert = page.getByRole("alert").filter({ hasText: "newer version" });
  await expect(alert).toBeVisible();
  await expect(
    alert.getByRole("button", { name: "Storage and backup" }),
  ).toBeVisible();
  expect(await saved(false)).toEqual(newer);

  // Reloaded into the same old version: the recovery screen, with the update.
  page.on("dialog", (dialog) => dialog.accept());
  await page.reload();
  await expect(page.locator("main.recovery")).toContainText("newer version");
  const index = path.join(dist, "index.html");
  await writeFile(
    index,
    (await readFile(index, "utf8")).replace(
      "<head>",
      '<head><meta name="faden-build" content="next" />',
    ),
  );
  await writeServiceWorker(dist);
  await page.evaluate(() =>
    navigator.serviceWorker.getRegistration().then((r) => r!.update()),
  );
  await page
    .locator("main.recovery .update-notice")
    .getByRole("button", { name: "Reload" })
    .click();
  await expect(page.locator('meta[name="faden-build"]')).toHaveCount(1, {
    timeout: 20000,
  });
  expect(await saved(false)).toEqual(newer);
});

test("an app installed as Margin updates to Faden with its writing", async ({
  page,
}) => {
  // The version people installed before the rename: same address, same
  // worker and cache names, the old name in the page and the manifest.
  const edit = async (file: string, change: (text: string) => string) =>
    writeFile(
      path.join(dist, file),
      change(await readFile(path.join(dist, file), "utf8")),
    );
  await edit("index.html", (t) =>
    t.replace("<title>Faden</title>", "<title>Margin — Writing</title>"),
  );
  await edit("manifest.webmanifest", (t) =>
    t
      .replace('"name": "Faden"', '"name": "Margin"')
      .replace('"short_name": "fdn"', '"short_name": "Margin"'),
  );
  await writeServiceWorker(dist);
  await firstVisit(page);
  await expect(page).toHaveTitle("Margin — Writing");
  await type(page, " Written before the rename.");

  // Deploy this build.
  for (const file of ["index.html", "manifest.webmanifest", "sw.js"])
    await cp(path.join(built, file), path.join(dist, file));
  await page.evaluate(() =>
    navigator.serviceWorker.getRegistration().then((r) => r!.update()),
  );
  // This time from Settings → About, which does the same.
  await expect(updateButton(page)).toBeVisible({ timeout: 20000 });
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("tab", { name: "About" }).click();
  await settings
    .getByRole("button", { name: "Update to the new version" })
    .click();

  await expect(page).toHaveTitle("Faden", { timeout: 20000 });
  await expect(page.locator(".tiptap")).toContainText(
    "Written before the rename.",
  );
  await expect(page.getByRole("img", { name: "Faden" })).toBeVisible();
  // The manifest and icons the browser reads next come from the new version.
  const served = await page.evaluate(async () => {
    const manifest = await (await fetch("/manifest.webmanifest")).json();
    const icon = await (await fetch("/icons/icon-512.png")).arrayBuffer();
    return {
      name: manifest.name,
      short: manifest.short_name,
      icon: icon.byteLength,
    };
  });
  expect(served).toEqual({
    name: "Faden",
    short: "fdn",
    icon: (await stat(path.join(built, "icons/icon-512.png"))).size,
  });
  // The old version's cache stays only as the one before, as after any update.
  expect(
    (await page.evaluate(() => caches.keys())).filter((name) =>
      name.startsWith("margin-"),
    ),
  ).toHaveLength(2);
});
