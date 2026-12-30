import { test, expect, _electron as electron } from "@playwright/test";
import {
  mkdir,
  mkdtemp as makeTemporary,
  readFile,
  readdir,
  realpath,
  rename,
  writeFile,
  rm,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import os from "node:os";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { openImport, savedWorkspace } from "../browser/helpers";
/** By its real name, which the app saves under: macOS's temporary folder is
 *  reached through a link. */
const mkdtemp = async (prefix: string) => realpath(await makeTemporary(prefix));
type App = Awaited<ReturnType<typeof electron.launch>>;
/** The apps tests have started and that still run, each with its process: an
 *  app that has just ended can't be asked for it any more. */
const running = new Map<App, ReturnType<App["process"]>>();
const launch = async (
  directory: string,
  env: Record<string, string> = {},
  switches: string[] = [],
) => {
  const app = await electron.launch({
    ...(process.env.FADEN_DESKTOP_EXECUTABLE
      ? { executablePath: process.env.FADEN_DESKTOP_EXECUTABLE }
      : {}),
    args: [
      ...(process.env.FADEN_DESKTOP_EXECUTABLE ? [] : ["."]),
      "--disable-gpu",
      // Linux without a display (an SSH session, a container): run headless.
      ...(process.platform === "linux" && !process.env.DISPLAY
        ? ["--ozone-platform=headless"]
        : []),
      ...switches,
    ],
    env: { ...process.env, FADEN_USER_DATA: directory, ...env },
    timeout: 25000,
  });
  running.set(app, app.process());
  app.on("close", () => running.delete(app));
  // Not before the window has loaded the page. Serving its first request
  // loads the main process's web Response, and with it perf_hooks; Node
  // defines the global `performance` lazily, from perf_hooks. A test's
  // evaluate in the main process reads that global (Playwright's helper
  // script does), through the debugger, which can run it in the middle of
  // that load: `performance` then stays undefined, the request fails, and
  // the window is left on an error page. The app on its own has no debugger
  // to do that.
  const page = await app.firstWindow();
  await page.waitForFunction(
    () => location.protocol !== "about:" && document.readyState === "complete",
    undefined,
    // Its window may not be shown yet, and draws no frames until it is.
    { polling: 50 },
  );
  if (!page.url().startsWith("faden:"))
    throw new Error(`The app's page didn't load: ${page.url()}`);
  return app;
};
/**
 * The longest an app that closes takes: up to 10 s for saves, 5 s for the
 * closing backup, and 10 s for what was saved meanwhile (SAVE_WAIT and
 * CLOSE_WAIT in src/), and a few seconds more to end.
 */
const CLOSING = 30000;
/** Ends the app and its other processes outright, and waits for that. */
async function end(app: App, why: string) {
  const child = running.get(app);
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  console.warn(`"${test.info().title}": ${why}, so it was ended.`);
  const exited = new Promise((done) => child.once("exit", done));
  try {
    if (process.platform === "win32")
      // Not tried here: the tests run on Linux and macOS.
      execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
        stdio: "ignore",
      });
    // Playwright starts it as the leader of a process group of its own.
    else process.kill(-child.pid!, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
  await exited;
}
/**
 * Ends the app once a test is done, passed or failed; only in `finally`.
 * Closing asks the app to quit, which it doesn't while a save is held or
 * has failed, and a test that failed can leave one so: then it is ended
 * outright, and the test reports its own error instead of running out of
 * time. This has time of its own, after what the test had.
 */
async function closeApp(app?: Awaited<ReturnType<typeof launch>>) {
  if (!app) return;
  test.setTimeout(test.info().timeout + CLOSING + 5000);
  const ending = setTimeout(
    () => end(app, `the app didn't close within ${CLOSING / 1000} s`),
    CLOSING,
  );
  try {
    await app.close();
  } finally {
    clearTimeout(ending);
  }
}
// A test that ran out of time never got to its `finally`: its app would
// keep Playwright's own clean-up waiting.
test.afterEach(async () => {
  for (const app of running.keys()) await end(app, "the app was still running");
});
async function selectFile(
  app: Awaited<ReturnType<typeof launch>>,
  filename: string,
) {
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [file],
    });
  }, filename);
  const page = await app.firstWindow();
  await (await openImport(page, false, "Open")).click();
  // What follows may open the same dialog again.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The file opens a moment after that. Until then the welcome file is on
  // the page, and typing goes into it.
  await expect(
    page.locator(".tiptap", { hasText: "Faden is a simple place to write." }),
  ).toHaveCount(0);
  return page;
}
async function save(page: any) {
  await page.getByRole("button", { name: "File menu", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Save selected file/ }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}
/**
 * Holds each time the app replaces `file` on disk, which is how it saves:
 * its text is written beside it first, then renamed over it.
 */
async function holdWrites(
  app: Awaited<ReturnType<typeof launch>>,
  file: string,
) {
  await app.evaluate((_electron, file) => {
    const fs = process.getBuiltinModule("node:fs/promises");
    const rename = fs.rename;
    const held: { text: string; finish(error?: Error): void }[] = [];
    ((globalThis as any).heldWrites ??= {})[file] = held;
    fs.rename = async (from, to) => {
      if (to === file) {
        const text = await fs.readFile(from, "utf8");
        await new Promise<void>((resolve, reject) =>
          held.push({
            text,
            finish: (error) => (error ? reject(error) : resolve()),
          }),
        );
      }
      return rename(from, to);
    };
  }, file);
  return {
    /** What each held write would save, oldest first. */
    texts: () =>
      app.evaluate(
        (_electron, file) =>
          (globalThis as any).heldWrites[file].map(
            (w: { text: string }) => w.text,
          ),
        file,
      ) as Promise<string[]>,
    /** Lets the oldest held write finish, or makes it fail. */
    finish: (problem = "") =>
      app.evaluate(
        (_electron, { file, problem }) =>
          (globalThis as any).heldWrites[file]
            .shift()
            .finish(problem ? new Error(problem) : undefined),
        { file, problem },
      ),
  };
}
/** Asks the window to close, as its close button does. */
const askToClose = (app: Awaited<ReturnType<typeof launch>>) =>
  app.evaluate(({ BrowserWindow }) => {
    // Not before the caller has its answer: closing can end the app.
    setTimeout(() => BrowserWindow.getAllWindows()[0]?.close());
  });
/** Waits until the window has closed and the app has ended. On macOS the app
 *  goes on without a window, so there it is quit after that. */
const closing = async (app: Awaited<ReturnType<typeof launch>>) => {
  if (process.platform !== "darwin")
    return void (await app.waitForEvent("close"));
  await app.windows()[0].waitForEvent("close");
  await app.close();
};
/** The writing as the app has saved it, read in the page. */
const stored = (page: any) => savedWorkspace(page);
/** The text of the first file, in what the app has saved. */
const savedText = async (page: any) =>
  (await savedWorkspace(page))?.docs[0].markdown as string | undefined;
/** The texts of every file, in what the app has saved. */
const savedTexts = async (page: any) =>
  ((await savedWorkspace(page))?.docs ?? []).map((d: any) => d.markdown);
/** What the app saved, once it has closed: read by opening it again. */
async function savedAfter(directory: string) {
  const app = await launch(directory);
  try {
    const page = await app.firstWindow();
    await expect(page.locator(".tiptap")).toBeVisible();
    return await savedWorkspace(page);
  } finally {
    await app.close();
  }
}
/**
 * Holds each save of a file's text to the app's own copy, inside its
 * transaction, so nothing of it is stored yet; a failed one aborts its
 * transaction, like a real failure.
 */
async function holdOwnSaves(page: any) {
  await page.evaluate(() => {
    const held: { text: string; outcome?: "save" | "fail" }[] = [];
    (window as any).heldSaves = held;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: any,
      key?: IDBValidKey,
    ) {
      const text =
        /^faden\.w\.[^.]+\.body\.[^.]+$/.test(String(key)) && value.markdown;
      if (typeof text !== "string") return put.call(this, value, key);
      const save: (typeof held)[number] = { text };
      held.push(save);
      // Each request keeps the transaction open until the next one.
      const wait = (): IDBRequest => {
        const request = this.count(key!);
        request.onsuccess = () => {
          if (!save.outcome) wait();
          else if (save.outcome === "save") put.call(this, value, key);
          else this.transaction.abort();
        };
        return request;
      };
      return wait();
    };
  });
  return {
    /** The texts of the saves held now, oldest first. */
    texts: () =>
      page.evaluate(() =>
        (window as any).heldSaves.map((s: { text: string }) => s.text),
      ) as Promise<string[]>,
    /** Lets the oldest held save write, or with a problem, fail. */
    finish: (problem = "") =>
      page.evaluate((problem: string) => {
        (window as any).heldSaves.shift().outcome = problem ? "fail" : "save";
      }, problem),
  };
}

test("closing waits for a save to a file on disk, and remembers what it wrote", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-wait-save-")),
    file = path.join(directory, "essay.md");
  await writeFile(file, "Start.");
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await selectFile(app, file);
    const writing = page.getByRole("textbox", { name: "Document text" });
    const writes = await holdWrites(app, file);
    await writing.fill("New text.");
    await save(page);
    await expect.poll(writes.texts).toEqual(["New text."]);
    const closed = closing(app);
    closed.catch(() => {});
    await page.evaluate(() => {
      window.fadenDesktop!.onBeforeClose(() => ((window as any).asked = true));
    });
    await askToClose(app);
    // The page has the request; it closes only once the save is done.
    await page.waitForFunction(() => (window as any).asked);
    await page.waitForTimeout(500); // On purpose: it waits for the save.
    expect(page.isClosed()).toBe(false);
    await writes.finish();
    await closed;
    app = undefined;
    expect(await readFile(file, "utf8")).toBe("New text.");

    // Not "Not saved to file": the next save is no conflict.
    app = await launch(directory);
    const reopened = await app.firstWindow();
    await expect(reopened.locator(".tiptap")).toHaveText("New text.");
    await expect(reopened.locator(".save-indicator")).toHaveText("Saved");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("if a save to a file on disk fails while the app's own copy is being saved, closing stops and says so", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-fail-both-")),
    file = path.join(directory, "essay.md");
  await writeFile(file, "Start.");
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await selectFile(app, file);
    const writing = page.getByRole("textbox", { name: "Document text" });
    await expect(writing).toHaveText("Start.");
    await expect(page.locator(".save-indicator")).toHaveText("Saved");
    const onDisk = await holdWrites(app, file);
    const own = await holdOwnSaves(page);
    await writing.fill("New text.");
    await expect.poll(own.texts).toHaveLength(1);
    await save(page);
    await expect.poll(onDisk.texts).toEqual(["New text."]);
    await page.evaluate(() => {
      window.fadenDesktop!.onBeforeClose(() => ((window as any).asked = true));
    });
    await askToClose(app);
    await page.waitForFunction(() => (window as any).asked);
    await onDisk.finish("The disk is full.");
    await expect(page.getByRole("alert")).toContainText("The disk is full.");
    await own.finish();
    await expect.poll(() => savedTexts(page)).toContain("New text.");
    await page.waitForTimeout(500); // On purpose: it doesn't close.
    await expect(page.getByRole("alert")).toContainText("The disk is full.");

    // The writer has been told. Closing again closes.
    const closed = closing(app);
    closed.catch(() => {});
    await askToClose(app);
    await closed;
    app = undefined;
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("if a save to a file on disk fails as the window closes, it stays open and says so", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-fail-save-")),
    file = path.join(directory, "essay.md");
  await writeFile(file, "Start.");
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await selectFile(app, file);
    const writing = page.getByRole("textbox", { name: "Document text" });
    const writes = await holdWrites(app, file);
    await writing.fill("New text.");
    await save(page);
    await expect.poll(writes.texts).toEqual(["New text."]);
    // It fails only once the page has the request: a failure shown before
    // the writer asked to close lets the window close.
    await page.evaluate(() => {
      window.fadenDesktop!.onBeforeClose(() => ((window as any).asked = true));
    });
    await askToClose(app);
    await page.waitForFunction(() => (window as any).asked);
    await writes.finish("The disk is full.");
    await expect(page.getByRole("alert")).toContainText("The disk is full.");
    await page.waitForTimeout(500); // On purpose: it doesn't close later.
    await expect(writing).toHaveText("New text.");

    // The writer has been told. Closing again closes.
    const closed = closing(app);
    await askToClose(app);
    await closed;
    app = undefined;
    expect(await readFile(file, "utf8")).toBe("Start.");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

/** Opens the app with "One." saved, and the caret after it. */
async function startWriting(
  app: Awaited<ReturnType<typeof launch>>,
  directory: string,
) {
  const page = await app.firstWindow();
  const writing = page.getByRole("textbox", { name: "Document text" });
  await writing.fill("One.");
  await expect.poll(() => savedText(page)).toBe("One.");
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await writing.click();
  await page.keyboard.press("ControlOrMeta+End");
  const writes = await holdOwnSaves(page);
  /** Waits until a save of exactly this text, and no other, is held. */
  const reached = (text: string) => expect.poll(writes.texts).toEqual([text]);
  return { page, writing, reached, finish: writes.finish };
}

for (const outcome of ["works", "fails"])
  test(`when more is typed as the window closes, and saving it ${outcome}, ${outcome === "works" ? "it closes after that" : "it stays open and says so"}`, async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "faden-closing-"));
    let app: Awaited<ReturnType<typeof launch>> | undefined;
    try {
      app = await launch(directory);
      const { page, writing, reached, finish } = await startWriting(
        app,
        directory,
      );
      await page.keyboard.insertText(" Two.");
      await reached("One. Two.");
      let closed = closing(app);
      closed.catch(() => {});
      await page.evaluate(() => {
        window.fadenDesktop!.onBeforeClose(
          () => ((window as any).asked = true),
        );
      });
      await askToClose(app);
      await page.waitForFunction(() => (window as any).asked);
      await page.keyboard.insertText(" Three.");
      await expect(writing).toHaveText("One. Two. Three.");
      await finish();
      await reached("One. Two. Three.");
      if (outcome === "fails") {
        await finish("No room.");
        // Tried once more, as the window is waiting to close.
        await reached("One. Two. Three.");
        await finish("No room.");
        await expect(page.getByRole("alert")).toContainText(
          "couldn’t be saved",
        );
        await expect(page.locator(".save-indicator")).toHaveText("Not saved");
        await page.waitForTimeout(500); // On purpose: it doesn't close later.
        await expect(writing).toHaveText("One. Two. Three.");
        expect(await savedText(page)).toBe("One. Two.");
        // Closing again tries again.
        await askToClose(app);
        await reached("One. Two. Three.");
      }
      await page.waitForTimeout(500); // On purpose: it waits for the save.
      expect(page.isClosed()).toBe(false);
      await finish();
      await closed;
      app = undefined;
      expect((await savedAfter(directory)).docs[0].markdown).toBe(
        "One. Two. Three.",
      );
    } finally {
      await closeApp(app);
      await rm(directory, { recursive: true, force: true });
    }
  });

/**
 * Records, in order, what the page asks of the window as it closes: "ask"
 * whether to close anyway, "stay" open, or "close"; the window closes only
 * when the test lets it. Also records the text of each automatic backup.
 */
async function watchClosing(
  app: Awaited<ReturnType<typeof launch>>,
  { holdClose = true } = {},
) {
  await app.evaluate(({ ipcMain }, holdClose) => {
    const handlers = (ipcMain as any)._invokeHandlers as Map<string, any>;
    const calls: string[] = ((globalThis as any).closingCalls = []);
    const wrap = (
      channel: string,
      record: (args: any[]) => string,
      before?: () => Promise<unknown>,
    ) => {
      const handle = handlers.get(channel);
      handlers.set(channel, async (...args: any[]) => {
        calls.push(record(args));
        await before?.();
        return handle(...args);
      });
    };
    wrap("window:askToClose", () => "ask");
    wrap("window:stay", () => "stay");
    wrap(
      "window:close",
      () => "close",
      async () => {
        if (holdClose)
          await new Promise((done) => {
            (globalThis as any).letClose = done;
          });
      },
    );
    wrap(
      "backup:write",
      ([, json]) => `backup ${JSON.parse(json).docs[0].markdown}`,
    );
  }, holdClose);
  return {
    calls: () =>
      app.evaluate(() => [...(globalThis as any).closingCalls]) as Promise<
        string[]
      >,
    letClose: () =>
      app.evaluate(() => {
        // Not before the caller has its answer: closing can end the app.
        setTimeout(() => (globalThis as any).letClose());
      }),
  };
}

/**
 * Holds the page's 10-second timers (SAVE_WAIT: how long closing waits for
 * saves before it asks), and with `backup`, its 5-second ones too
 * (CLOSE_WAIT: how long it waits for the closing backup), until the test
 * fires them.
 */
async function holdSlowTimers(page: any, { backup = false } = {}) {
  await page.evaluate((backup: boolean) => {
    const held: (() => void)[] = ((window as any).slowTimers = []);
    const timeout = window.setTimeout;
    window.setTimeout = ((
      run: (...a: any[]) => void,
      ms?: number,
      ...args: any[]
    ) => {
      if (ms === 5_000 && backup) return 0;
      if (ms !== 10_000) return timeout(run, ms, ...args);
      held.push(() => run(...args));
      return 0;
    }) as typeof window.setTimeout;
  }, backup);
  return {
    /** How many 10-second timers have started. */
    count: () =>
      page.evaluate(() => (window as any).slowTimers.length) as Promise<number>,
    /** Fires the oldest 10-second timer still held. */
    fire: () => page.evaluate(() => (window as any).slowTimers.shift()()),
  };
}

/**
 * Once its window has closed, quits the app as the writer would, and waits
 * until it has ended. On macOS it keeps running without a window; elsewhere
 * it is already ending.
 */
async function quitAfterClose(app: Awaited<ReturnType<typeof launch>>) {
  const child = app.process();
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  const exited = new Promise((done) => child.once("exit", done));
  if (!ended()) await app.close().catch(() => {});
  if (!ended()) await exited;
}

/** Asks the window to close, and waits until the page has the request. */
async function closeAndWait(
  app: Awaited<ReturnType<typeof launch>>,
  page: any,
) {
  await page.evaluate(() => {
    (window as any).closeAsked = false;
    window.fadenDesktop!.onBeforeClose(
      () => ((window as any).closeAsked = true),
    );
  });
  await askToClose(app);
  await page.waitForFunction(() => (window as any).closeAsked);
}

/**
 * Gives the page half a second to send the main process what it would,
 * then makes a round trip: a request the page sends after another reaches
 * the main process after it, so anything the page sends within half a
 * second, even from a later task, is in the record by then.
 */
async function nothingMoreSent(page: any) {
  await page.waitForTimeout(500); // On purpose: nothing more is sent.
  await page.evaluate(() => window.fadenDesktop!.isFullScreen());
}

test("when closing's own try at saving fails after more was typed, it saves that and closes", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-retry-newer-"));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const { page, writing, reached, finish } = await startWriting(
      app,
      directory,
    );
    // Closing never gives up waiting here, however slow the machine.
    await holdSlowTimers(page);
    const closing = await watchClosing(app);
    await page.keyboard.insertText(" Two.");
    await reached("One. Two.");
    const closed = page.waitForEvent("close");
    closed.catch(() => {});
    await closeAndWait(app, page);
    // The save fails; closing tries it once more.
    await finish("No room.");
    await reached("One. Two.");
    // More is typed while that try is under way, and then it fails too.
    await page.keyboard.insertText(" Three.");
    await expect(writing).toHaveText("One. Two. Three.");
    await finish("No room.");
    // Not given up: the newer writing is saved, and then the window closes.
    await reached("One. Two. Three.");
    await finish();
    await expect
      .poll(closing.calls)
      .toEqual(["backup One. Two. Three.", "close"]);
    await closing.letClose();
    await closed;
    await quitAfterClose(app);
    app = undefined;
    expect((await savedAfter(directory)).docs[0].markdown).toBe(
      "One. Two. Three.",
    );
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("closing backs up only what is saved once every save is done, then saves what came during the backup", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-close-order-"));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const { page, writing, reached, finish } = await startWriting(
      app,
      directory,
    );
    const slow = await holdSlowTimers(page, { backup: true });
    // The closing backup is held, to type during it.
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as any)._invokeHandlers as Map<string, any>;
      const write = handlers.get("backup:write");
      handlers.set("backup:write", async (...args: unknown[]) => {
        await new Promise((done) => ((globalThis as any).finishBackup = done));
        return write(...args);
      });
    });
    const closing = await watchClosing(app);
    await page.keyboard.insertText(" Two.");
    await reached("One. Two.");
    const closed = page.waitForEvent("close");
    closed.catch(() => {});
    await closeAndWait(app, page);
    // Finishing has begun, with its timer.
    await expect.poll(slow.count).toBe(1);
    // More is typed while the first save is held: the backup waits for both.
    await page.keyboard.insertText(" Three.");
    await expect(writing).toHaveText("One. Two. Three.");
    await finish();
    await reached("One. Two. Three.");
    // Still held: no backup yet, not even one the page would begin a while
    // after that save.
    await nothingMoreSent(page);
    expect(await closing.calls()).toEqual([]);
    await finish();
    await expect.poll(closing.calls).toEqual(["backup One. Two. Three."]);
    // Typed during the backup: saved before the window may close.
    await page.keyboard.insertText(" Four.");
    await reached("One. Two. Three. Four.");
    // Finishing again waits for the backup to end: no timer of its own, nor
    // a request to close, a while after that save began either.
    await nothingMoreSent(page);
    expect(await slow.count()).toBe(1);
    expect(await closing.calls()).toEqual(["backup One. Two. Three."]);
    await app.evaluate(() => (globalThis as any).finishBackup());
    // Finishing again has begun, with a timer of its own, and waits for that
    // save: the window isn't asked to close, not even a while later.
    await expect.poll(slow.count).toBe(2);
    await nothingMoreSent(page);
    expect(await closing.calls()).toEqual(["backup One. Two. Three."]);
    await finish();
    await expect
      .poll(closing.calls)
      .toEqual(["backup One. Two. Three.", "close"]);
    await closing.letClose();
    await closed;
    await quitAfterClose(app);
    app = undefined;
    expect((await savedAfter(directory)).docs[0].markdown).toBe(
      "One. Two. Three. Four.",
    );
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("closing asks only once it has waited 10 seconds, and its finishing goes on after that", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-slow-close-"));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const { page, reached, finish } = await startWriting(app, directory);
    const slow = await holdSlowTimers(page);
    const closing = await watchClosing(app, { holdClose: false });
    const { answer, asked } = await answerClosing(app);
    await page.keyboard.insertText(" Two.");
    await reached("One. Two.");
    await closeAndWait(app, page);
    // Waiting began with a timer of exactly 10 seconds; nothing is asked
    // until it fires. A request the page sends after it reaches the main
    // process after any it sent before, so a question asked too early is
    // in the record by then.
    await expect.poll(slow.count).toBe(1);
    await page.evaluate(() => window.fadenDesktop!.isFullScreen());
    expect(await closing.calls()).toEqual([]);
    expect(await asked()).toEqual([]);
    await slow.fire();
    await expect.poll(asked).toHaveLength(1);
    expect((await asked())[0]).toContain("you may lose your latest changes");
    await answer("Keep Faden open");
    await expect.poll(closing.calls).toEqual(["ask", "stay"]);

    // The save fails. Finishing, still going after it gave up waiting,
    // tries it once more.
    await finish("No room.");
    await reached("One. Two.");
    // More is typed, and that try fails too: finishing goes on to a later
    // pass, which waits for the save of what was typed.
    await page.keyboard.insertText(" Three.");
    await expect(
      page.getByRole("textbox", { name: "Document text" }),
    ).toHaveText("One. Two. Three.");
    await finish("No room.");
    await reached("One. Two. Three.");
    // That save fails as well. Only finishing tries it again: nothing else
    // saves unchanged writing by itself.
    await finish("No room.");
    await reached("One. Two. Three.");
    // Not read from storage here: the held save keeps it busy. No save has
    // worked since the failure, so the writing still reads as not saved.
    await expect(page.locator(".save-indicator")).toHaveText("Not saved");
    await finish();
    await expect.poll(() => savedText(page)).toBe("One. Two. Three.");
    await expect(page.locator(".save-indicator")).toHaveText("Saved");
    expect(await closing.calls()).toEqual(["ask", "stay"]);
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("a Settings edit held back while closing waits is saved by a later pass of finishing, before the backup", async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "faden-close-settings-"),
  );
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const { page, reached, finish } = await startWriting(app, directory);
    const slow = await holdSlowTimers(page);
    // Settings holds back typed CSS for 400 ms (COMMIT_DELAY). Those timers
    // never fire here, so only a flush saves an edit.
    await page.evaluate(() => {
      const timeout = window.setTimeout;
      window.setTimeout = ((
        run: (...a: any[]) => void,
        ms?: number,
        ...args: any[]
      ) =>
        ms === 400
          ? 2 ** 30
          : timeout(run, ms, ...args)) as typeof window.setTimeout;
    });
    const closing = await watchClosing(app);
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as any)._invokeHandlers as Map<string, any>;
      const write = handlers.get("backup:write");
      const css: string[] = ((globalThis as any).backupCss = []);
      handlers.set("backup:write", (...args: any[]) => {
        css.push(JSON.parse(args[1]).settings.appearance.css);
        return write(...args);
      });
    });
    const backupCss = () =>
      app!.evaluate(() => [...(globalThis as any).backupCss]) as Promise<
        string[]
      >;
    const waiting = page.locator("html[data-settings-waiting]");
    await page.keyboard.insertText(" Two.");
    await reached("One. Two.");
    await page.keyboard.press("ControlOrMeta+,");
    const css = page
      .getByRole("dialog", { name: "Settings" })
      .locator("#custom-css");
    await css.fill("/* first */");
    await expect(waiting).toHaveCount(1);
    const closed = page.waitForEvent("close");
    closed.catch(() => {});
    await closeAndWait(app, page);
    // The first pass has run, with its flush, and waits for the held save.
    await expect.poll(slow.count).toBe(1);
    await expect(waiting).toHaveCount(0);
    // Held back after that pass: only a later pass can flush it.
    await css.fill("/* second */");
    await expect(waiting).toHaveCount(1);
    await finish();
    await expect.poll(backupCss).toEqual(["/* second */"]);
    await expect(waiting).toHaveCount(0);
    await expect.poll(closing.calls).toEqual(["backup One. Two.", "close"]);
    await closing.letClose();
    await closed;
    await quitAfterClose(app);
    app = undefined;
    const saved = await savedAfter(directory);
    expect(saved.settings.appearance.css).toBe("/* second */");
    expect(saved.docs[0].markdown).toBe("One. Two.");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("something typed once the window may close keeps it open until that is saved", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-late-"));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const { page, reached, finish } = await startWriting(app, directory);
    // Everything is saved, so the page says the window may close. That is
    // held back, as on a busy computer.
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const close = win.close;
      win.close = () => {
        win.close = close;
        (globalThis as any).closeHeld = () => win.close();
      };
    });
    await page.evaluate(() => window.fadenDesktop!.confirmClose());
    await page.keyboard.insertText(" Two.");
    await reached("One. Two.");
    const closed = closing(app);
    closed.catch(() => {});
    await app.evaluate(() => {
      setTimeout((globalThis as any).closeHeld);
    });
    await page.waitForTimeout(500); // On purpose: it waits for the save.
    expect(page.isClosed()).toBe(false);
    await finish();
    // It closes without being asked again.
    await closed;
    app = undefined;
    expect((await savedAfter(directory)).docs[0].markdown).toBe("One. Two.");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("a late Save keeps the window open until the file on disk is saved", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-late-save-")),
    file = path.join(directory, "essay.md");
  await writeFile(file, "Start.");
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await selectFile(app, file);
    const writing = page.getByRole("textbox", { name: "Document text" });
    await writing.fill("New text.");
    await expect(page.locator(".save-indicator")).toHaveText(
      "Not saved to file",
    );
    await expect.poll(() => savedTexts(page)).toContain("New text.");
    const writes = await holdWrites(app, file);
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const close = win.close;
      win.close = () => {
        win.close = close;
        (globalThis as any).closeHeld = () => win.close();
      };
    });
    await page.evaluate(() => window.fadenDesktop!.confirmClose());
    await save(page);
    await expect.poll(writes.texts).toEqual(["New text."]);
    const closed = closing(app);
    closed.catch(() => {});
    await app.evaluate(() => {
      setTimeout((globalThis as any).closeHeld);
    });
    await page.waitForTimeout(500); // On purpose: it waits for the save.
    expect(page.isClosed()).toBe(false);
    await writes.finish();
    await closed;
    app = undefined;
    expect(await readFile(file, "utf8")).toBe("New text.");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

/** Stands in for the question whether to close anyway, which stays open
 *  until it is answered, and keeps what was asked. */
async function answerClosing(app: Awaited<ReturnType<typeof launch>>) {
  await app.evaluate(({ dialog }) => {
    const asked: string[] = ((globalThis as any).askedToClose = []);
    (dialog as any).showMessageBox = (_window: unknown, options: any) => {
      asked.push(`${options.message}. ${options.detail}`);
      return new Promise((resolve) => {
        (globalThis as any).answerClosing = (button: string) =>
          resolve({ response: options.buttons.indexOf(button) });
      });
    };
  });
  return {
    answer: (button: "Keep Faden open" | "Close anyway") =>
      app.evaluate((_electron, button) => {
        // Not before the caller has its answer: closing can end the app.
        setTimeout(() => (globalThis as any).answerClosing(button));
      }, button),
    asked: () =>
      app.evaluate(() => (globalThis as any).askedToClose) as Promise<string[]>,
  };
}

for (const stuck of ["a file on disk", "the app's own copy"])
  test(`when saving ${stuck} never finishes, the writer chooses whether to close`, async () => {
    test.setTimeout(90000);
    const directory = await mkdtemp(path.join(os.tmpdir(), "faden-stuck-")),
      file = path.join(directory, "essay.md"),
      pipe = path.join(directory, "pipe");
    await writeFile(file, "Start.");
    const own = stuck !== "a file on disk";
    let app: Awaited<ReturnType<typeof launch>> | undefined;
    try {
      app = await launch(directory);
      const page = await selectFile(app, file);
      const writing = page.getByRole("textbox", { name: "Document text" });
      const saved = () => savedTexts(page);
      await writing.fill("Earlier text.");
      await expect.poll(saved).toContain("Earlier text.");
      if (process.platform !== "win32") {
        // A drive that stops answering also blocks one of the app's file
        // system threads, as reading a pipe nobody writes to does. The app
        // must still be able to quit.
        execFileSync("mkfifo", [pipe]);
        await app.evaluate((_electron, pipe) => {
          process
            .getBuiltinModule("node:fs/promises")
            .readFile(pipe)
            .catch(() => {});
        }, pipe);
      }
      const writes = own
        ? await holdOwnSaves(page)
        : await holdWrites(app, file);
      const { answer, asked } = await answerClosing(app);
      await writing.fill("Newest text.");
      if (own) await expect.poll(writes.texts).toHaveLength(1);
      else {
        await save(page);
        await expect.poll(writes.texts).toEqual(["Newest text."]);
        await expect.poll(saved).toContain("Newest text.");
      }

      await askToClose(app);
      // Asked to close again meanwhile, it still asks only once.
      await askToClose(app);
      await expect.poll(asked, { timeout: 20000 }).toHaveLength(1);
      const [question] = await asked();
      if (own) expect(question).toContain("you may lose your latest changes");
      else {
        expect(question).toContain("“essay.md” on your computer isn’t saved");
        expect(question).toContain("Your writing is safe in Faden");
      }
      // Nor does it while the question is open.
      await askToClose(app);
      await page.waitForTimeout(500); // On purpose: nothing happens.
      expect(await asked()).toHaveLength(1);
      await answer("Keep Faden open");
      await page.waitForTimeout(500); // On purpose: it stays open.
      await expect(writing).toHaveText("Newest text.");
      expect(await asked()).toHaveLength(1);

      const process_ = app.process();
      const exited = new Promise((done) => process_.once("exit", done));
      await askToClose(app);
      await expect.poll(asked, { timeout: 20000 }).toHaveLength(2);
      await answer("Close anyway");
      await Promise.race([
        exited,
        new Promise((_done, fail) =>
          setTimeout(() => fail(new Error("The app is still running.")), 25000),
        ),
      ]);
      app = undefined;
      // What the question said was true.
      expect(await readFile(file, "utf8")).toBe("Start.");

      // It opens again, with that text.
      app = await launch(directory);
      await expect((await app.firstWindow()).locator(".tiptap")).toHaveText(
        own ? "Earlier text." : "Newest text.",
      );
      await app.close();
      app = undefined;
    } finally {
      app?.process().kill("SIGKILL");
      await rm(directory, {
        recursive: true,
        force: true,
        // The app's other processes end a moment after it.
        maxRetries: 10,
      });
    }
  });

/** Quits the app, as its menu does. From then on it decides as on macOS,
 *  where it keeps running once its window is closed, unless it is quitting. */
const quitAsOnMac = (app: Awaited<ReturnType<typeof launch>>) =>
  app.evaluate(({ app }) => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    setTimeout(() => app.quit());
  });

for (const reason of ["the writer keeps Faden open", "a save fails"])
  test(`when ${reason} after Quit, closing the window later doesn't quit the app`, async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "faden-quit-")),
      file = path.join(directory, "essay.md");
    await writeFile(file, "Start.");
    let app: Awaited<ReturnType<typeof launch>> | undefined;
    try {
      app = await launch(directory);
      const page = await selectFile(app, file);
      const writing = page.getByRole("textbox", { name: "Document text" });
      const writes = await holdWrites(app, file);
      const { answer, asked } = await answerClosing(app);
      await writing.fill("New text.");
      await save(page);
      await expect.poll(writes.texts).toEqual(["New text."]);
      await page.evaluate(() => {
        window.fadenDesktop!.onBeforeClose(
          () => ((window as any).asked = true),
        );
      });
      await quitAsOnMac(app);
      await page.waitForFunction(() => (window as any).asked);
      if (reason === "a save fails") {
        await writes.finish("The disk is full.");
        await expect(page.getByRole("alert")).toContainText("disk is full");
      } else {
        await expect.poll(asked, { timeout: 20000 }).toHaveLength(1);
        await answer("Keep Faden open");
        await page.waitForTimeout(500); // On purpose: it stays open.
        expect(page.isClosed()).toBe(false);
        await writes.finish();
        await expect(page.locator(".save-indicator")).toHaveText("Saved");
      }

      const process_ = app.process();
      const closed = page.waitForEvent("close");
      await askToClose(app);
      await closed;
      // A pause on purpose: the app keeps running, and opens a new window.
      await new Promise((done) => setTimeout(done, 1000));
      expect(process_.exitCode, "the app is still running").toBe(null);
      const [reopened] = await Promise.all([
        app.waitForEvent("window"),
        app.evaluate(({ app }) => {
          app.emit("activate");
        }),
      ]);
      await expect(reopened.locator(".tiptap")).toHaveText("New text.");
    } finally {
      await closeApp(app);
      await rm(directory, { recursive: true, force: true });
    }
  });

test("Quit still quits once what is typed meanwhile is saved", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-quits-"));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const { page, reached, finish } = await startWriting(app, directory);
    // Typed after the window was allowed to close, so it stays open at first.
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const close = win.close;
      win.close = () => {
        win.close = close;
        (globalThis as any).closeHeld = () => win.close();
      };
    });
    await quitAsOnMac(app);
    await expect
      .poll(() => app!.evaluate(() => !!(globalThis as any).closeHeld))
      .toBe(true);
    await page.keyboard.insertText(" Two.");
    await reached("One. Two.");
    const closed = app.waitForEvent("close");
    closed.catch(() => {});
    await app.evaluate(() => {
      setTimeout((globalThis as any).closeHeld);
    });
    await page.waitForTimeout(500); // On purpose: it waits for the save.
    expect(page.isClosed()).toBe(false);
    await finish();
    await closed;
    app = undefined;
    expect((await savedAfter(directory)).docs[0].markdown).toBe("One. Two.");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("desktop selected-file saves detect outside changes and writing survives restart", async () => {
  const directory = await mkdtemp(
      path.join(os.tmpdir(), "faden-writer-native-"),
    ),
    file = path.join(directory, "essay.md");
  await writeFile(file, "# Original\n\nMy words.");
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await selectFile(app, file);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await expect(
      page.getByRole("textbox", { name: "Document title" }),
    ).toHaveValue("essay");
    await page.locator(".tiptap p").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" More of my words.");
    await save(page);
    await expect
      .poll(() => readFile(file, "utf8"))
      .toContain("More of my words.");
    await writeFile(file, "Outside change.");
    await save(page);
    await expect(page.getByRole("alert")).toContainText("changed outside");
    expect(await readFile(file, "utf8")).toBe("Outside change.");
    await expect
      .poll(
        async () =>
          (await stored(page)).docs.find((d: any) => d.title === "essay")
            .markdown,
      )
      .toContain("More of my words.");
    expect(
      await page.evaluate(
        () => typeof (window.fadenDesktop as any).researchOpen,
      ),
    ).toBe("undefined");
    expect(errors).toEqual([]);
    await app.close();
    app = undefined;
    app = await launch(directory);
    const reopened = await app.firstWindow();
    await expect(
      reopened.getByRole("textbox", { name: "Document title" }),
    ).toHaveValue("essay");
    await expect(reopened.locator(".tiptap")).toContainText(
      "More of my words.",
    );
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("native source saves and reload preserve extended Markdown, BOM and CRLF", async () => {
  const directory = await mkdtemp(
      path.join(os.tmpdir(), "faden-writer-source-"),
    ),
    file = path.join(directory, "extended.md");
  const original =
    "\uFEFF# Extended\r\n\r\nA note[^a].\r\n\r\n[^a]: Footnote\r\n\r\n<div>Raw HTML</div>\r\n";
  await writeFile(file, original);
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await selectFile(app, file);
    const source = page.getByRole("textbox", {
      name: "Markdown source editor",
    });
    await expect(source).toContainText("Footnote");
    await selectFile(app, file);
    await expect(source).toContainText("Footnote");
    await save(page);
    expect(await readFile(file, "utf8")).toBe(original);
    await source.click();
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+End" : "Control+End",
    );
    await page.keyboard.type("Human addition.");
    await save(page);
    await expect
      .poll(() => readFile(file, "utf8"))
      .toBe(original + "Human addition.");
    await app.close();
    app = undefined;
    app = await launch(directory);
    await expect(
      (await app.firstWindow()).getByRole("textbox", {
        name: "Markdown source editor",
      }),
    ).toContainText("Human addition.");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("restoring a version of a file on disk waits for an explicit save", async () => {
  const directory = await mkdtemp(
      path.join(os.tmpdir(), "faden-writer-history-"),
    ),
    file = path.join(directory, "essay.md");
  await writeFile(file, "First words.");
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await selectFile(app, file);
    const writing = page.getByRole("textbox", { name: "Document text" });
    await expect(writing).toHaveText("First words.");
    await page
      .getByRole("complementary", { name: "Views" })
      .getByRole("button", { name: /^Version history/ })
      .click();
    const panel = page.getByRole("dialog", { name: "Version history" });
    await panel.getByRole("button", { name: "Save version" }).click();
    await page.getByRole("textbox", { name: "Version title" }).fill("Opening");
    await page
      .getByRole("button", { name: "Save version", exact: true })
      .click();
    await writing.fill("Second words.");
    await save(page);
    await expect.poll(() => readFile(file, "utf8")).toBe("Second words.");

    await panel.getByRole("button", { name: /^Opening/ }).click();
    const banner = page.getByRole("region", { name: "Version preview" });
    await banner.getByRole("button", { name: "Restore", exact: true }).click();
    await expect(writing).toHaveText("First words.");
    await expect(panel.getByRole("status")).toContainText(
      "Save to update the file on your computer.",
    );
    // Restoring changes the text in Faden; the file waits for a save.
    await expect(page.getByRole("status").first()).toHaveText(
      "Not saved to file",
    );
    expect(await readFile(file, "utf8")).toBe("Second words.");
    await save(page);
    await expect.poll(() => readFile(file, "utf8")).toBe("First words.");

    // History is saved with the writing, and survives a restart.
    await expect
      .poll(async () =>
        (await stored(page)).docs
          .find((d: any) => d.title === "essay")
          .revisions.map((r: any) => r.name)
          .filter(Boolean),
      )
      .toEqual(["Opening", "Before restore"]);
    await app.close();
    app = undefined;
    app = await launch(directory);
    const reopened = await app.firstWindow();
    await expect(
      reopened.getByRole("textbox", { name: "Document text" }),
    ).toHaveText("First words.");
    await reopened
      .getByRole("complementary", { name: "Views" })
      .getByRole("button", { name: /^Version history/ })
      .click();
    const history = reopened.getByRole("dialog", { name: "Version history" });
    await expect(
      history.getByRole("button", { name: /^Opening/ }),
    ).toBeVisible();
    await expect(
      history.getByRole("button", { name: /^Before restore/ }),
    ).toBeVisible();
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("writing saved in workspace.json moves once to the app's storage, and the file stays as it was", async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "faden-writer-migrate-"),
  );
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  const doc = (id: string, title: string, revisions: object[]) => ({
    id,
    title,
    folder: "",
    markdown: `${title} now`,
    updated: at,
    revisions,
    comments: [],
    proposals: [],
    translations: {},
    chat: [],
  });
  const before = JSON.stringify({
    version: 1,
    id: "w",
    docs: [
      doc("8a6e0c1e-58a4-4c43-9a4b-6a4f1d0b2c3d", "Essay", [
        { id: "k", markdown: "Essay kept", at, name: "Kept" },
      ]),
      // An id that isn't a UUID still gets a safe file name.
      doc("Notes/../x", "Notes", [{ markdown: "Notes then", at }]),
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
    },
    activeId: "8a6e0c1e-58a4-4c43-9a4b-6a4f1d0b2c3d",
    chat: [],
  });
  await writeFile(path.join(directory, "workspace.json"), before);
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await app.firstWindow();
    await expect(
      page.getByRole("textbox", { name: "Document text" }),
    ).toHaveText("Essay now");
    // The versions moved with it.
    expect(
      (await stored(page)).docs.map((d: any) => [
        d.title,
        d.revisions.map((r: any) => r.markdown),
      ]),
    ).toEqual([
      ["Essay", ["Essay kept"]],
      ["Notes", ["Notes then"]],
    ]);
    await page
      .getByRole("complementary", { name: "Views" })
      .getByRole("button", { name: /^Version history/ })
      .click();
    const panel = page.getByRole("dialog", { name: "Version history" });
    await expect(panel.getByRole("button", { name: /^Kept/ })).toBeVisible();
    await page.getByRole("button", { name: "Notes", exact: true }).click();
    await expect(page.locator(".tiptap")).toHaveText("Notes now");
    await page.locator(".tiptap").fill("Notes, changed.");
    await expect
      .poll(async () => (await stored(page)).docs[1].markdown)
      .toBe("Notes, changed.");
    await app.close();
    app = undefined;
    // The file from before is as it was, and isn't read again.
    expect(await readFile(path.join(directory, "workspace.json"), "utf8")).toBe(
      before,
    );
    expect(await readdir(directory)).not.toContain("history");
    app = await launch(directory);
    const reopened = await app.firstWindow();
    await expect(reopened.locator(".tiptap")).toHaveText("Notes, changed.");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("a restore keeps the replaced workspace in the data folder, even when the download is dropped", async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "faden-writer-restore-"),
  );
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    // Every download is cancelled without telling the page.
    await app.evaluate(({ session }) => {
      session.defaultSession.on("will-download", (_event, item) =>
        item.cancel(),
      );
    });
    const page = await app.firstWindow();
    await page.locator(".tiptap").fill("My only draft.");
    await expect.poll(() => savedText(page)).toBe("My only draft.");
    const backup = await stored(page);
    for (const d of backup.docs) delete d.historyRef;
    backup.docs[0].markdown = "Restored writing.";
    delete backup.docs[0].content;
    await page
      .locator('input[accept=".json"]')
      .first()
      .setInputFiles({
        name: "restore.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(backup)),
      });
    await expect(page.locator(".tiptap")).toHaveText("Restored writing.");
    // The copy gets its lasting name once the restored writing is saved.
    const copies = () => readdir(path.join(directory, "before-restore"));
    await expect.poll(copies).toEqual([expect.stringMatching(/^[^.]+\.json$/)]);
    const [name] = await copies();
    const copy = JSON.parse(
      await readFile(path.join(directory, "before-restore", name), "utf8"),
    );
    expect(copy.workspace.docs[0].markdown).toBe("My only draft.");

    // After a restart, Settings brings it back.
    await expect.poll(() => savedText(page)).toBe("Restored writing.");
    await app.close();
    app = undefined;
    app = await launch(directory);
    const reopened = await app.firstWindow();
    await expect(reopened.locator(".tiptap")).toHaveText("Restored writing.");
    await reopened.keyboard.press("ControlOrMeta+,");
    const dialog = reopened.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("tab", { name: "Storage and backup" }).click();
    await dialog
      .getByRole("button", { name: /^Bring back the copy from/ })
      .click();
    await expect(reopened.locator(".tiptap")).toHaveText("My only draft.");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("the data folder, moved whole, opens with its writing, and its automatic backup restores exactly what was open", async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), "faden-backup-"));
  const directory = path.join(parent, "data"),
    moved = path.join(parent, "moved"),
    other = path.join(parent, "other");
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    let page = await app.firstWindow();
    await page.locator(".tiptap").fill("Words worth keeping.");
    await expect.poll(() => savedText(page)).toBe("Words worth keeping.");
    // Each text's `rev` is the store's own, new with every write, and no
    // part of the writing.
    const writing = (w: any) => ({
      ...w,
      docs: w.docs.map(({ rev: _, ...d }: any) => d),
    });
    const open = writing(await stored(page));
    // Closing writes the backup.
    const closed = closing(app);
    await askToClose(app);
    await closed;
    app = undefined;
    const backups = await readdir(path.join(directory, "backups"));
    expect(backups).toEqual([
      expect.stringMatching(/^faden-workspace-\d{8}-\d{6}-\d{3}\.json$/),
    ]);

    await rename(directory, moved);
    app = await launch(moved);
    page = await app.firstWindow();
    await expect(page.locator(".tiptap")).toHaveText("Words worth keeping.");
    expect(writing(await stored(page))).toEqual(open);
    await app.close();
    // Opened and closed without a change: no new backup.
    expect(await readdir(path.join(moved, "backups"))).toEqual(backups);

    app = await launch(other);
    page = await app.firstWindow();
    await expect(page.locator(".tiptap")).toBeVisible();
    await page
      .locator('input[accept=".json"]')
      .first()
      .setInputFiles(path.join(moved, "backups", backups[0]));
    await expect(page.locator(".tiptap")).toHaveText("Words worth keeping.");
    await expect.poll(async () => writing(await stored(page))).toEqual(open);
  } finally {
    await closeApp(app);
    await rm(parent, { recursive: true, force: true });
  }
});

test("if the app's database is lost, the newest automatic backup opens, not the older workspace.json", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-lost-"));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    // Writing saved before the move, which moves it.
    app = await launch(directory);
    let page = await app.firstWindow();
    await page.locator(".tiptap").fill("Older words.");
    await expect.poll(() => savedText(page)).toBe("Older words.");
    const before = await savedWorkspace(page);
    await app.close();
    for (const name of await readdir(directory))
      await rm(path.join(directory, name), { recursive: true, force: true });
    await writeFile(
      path.join(directory, "workspace.json"),
      JSON.stringify(before),
    );
    app = await launch(directory);
    page = await app.firstWindow();
    await expect(page.locator(".tiptap")).toHaveText("Older words.");
    // Writing since, backed up as the window closes.
    await page.locator(".tiptap").fill("Newer words.");
    await expect.poll(() => savedText(page)).toBe("Newer words.");
    const closed = closing(app);
    await askToClose(app);
    await closed;
    app = undefined;
    await rm(path.join(directory, "IndexedDB"), {
      recursive: true,
      force: true,
    });
    // A later backup that reads as JSON but isn't writing the app can open
    // is passed over.
    const [kept] = await readdir(path.join(directory, "backups"));
    const damaged = JSON.parse(
      await readFile(path.join(directory, "backups", kept), "utf8"),
    );
    damaged.docs = "damaged";
    await writeFile(
      path.join(
        directory,
        "backups",
        "faden-workspace-29990101-000000-000.json",
      ),
      JSON.stringify(damaged),
    );
    app = await launch(directory);
    page = await app.firstWindow();
    await expect(page.locator(".tiptap")).toHaveText("Newer words.");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

/**
 * Opens the writing in `directory` in a session that saves the old way: its
 * writing is in workspace.json, the app's database is empty, and the move
 * from there fails, until "test-move" is "works" in the page's storage.
 * "Saved the old way." is then typed and saved there.
 */
async function savingTheOldWay(directory: string) {
  // Writing in workspace.json, moved at the first start.
  let app = await launch(directory);
  let page = await app.firstWindow();
  await page.locator(".tiptap").fill("Older words.");
  await expect.poll(() => savedText(page)).toBe("Older words.");
  const before = await savedWorkspace(page);
  await app.close();
  for (const name of await readdir(directory))
    await rm(path.join(directory, name), { recursive: true, force: true });
  await writeFile(
    path.join(directory, "workspace.json"),
    JSON.stringify(before),
  );
  app = await launch(directory);
  page = await app.firstWindow();
  await expect(page.locator(".tiptap")).toHaveText("Older words.");
  // The database emptied, and every move from now on fails: the app
  // saves the old way.
  await page.context().addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: any, key?: any) {
      if (key === "faden.format" && localStorage["test-move"] !== "works")
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      return put.call(this, value, key);
    };
  });
  // Its first save done: until then the page asks to stay, and the reload
  // would never come.
  await expect(page.locator(".save-indicator")).toHaveText("Saved");
  await page.evaluate(() => {
    indexedDB.deleteDatabase("keyval-store");
  });
  await page.reload();
  await expect(page.locator(".tiptap")).toHaveText("Older words.");
  await page.locator(".tiptap").fill("Saved the old way.");
  await expect
    .poll(() => readFile(path.join(directory, "workspace.json"), "utf8"))
    .toContain("Saved the old way.");
  return { app, page };
}

test("a session that saves the old way, since the move couldn't be made, writes no automatic backup, and says so", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-as-before-"));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    let page;
    ({ app, page } = await savingTheOldWay(directory));
    // The first close only writes the backup: the window stays.
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as any)._invokeHandlers as Map<string, any>;
      const close = handlers.get("window:close");
      handlers.set("window:close", (...args: unknown[]) => {
        if ((globalThis as any).closeOnce) return close(...args);
        (globalThis as any).closeOnce = true;
      });
    });
    await askToClose(app);
    await expect
      .poll(() => app!.evaluate(() => !!(globalThis as any).closeOnce))
      .toBe(true);
    await page.keyboard.press("ControlOrMeta+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings
      .getByRole("tab", { name: "Storage and backup", exact: true })
      .click();
    await expect(
      settings.getByText("Not working", { exact: true }),
    ).toBeVisible();
    await expect(
      settings.getByText(
        "Faden can’t write its automatic backup in its data folder (your writing couldn’t be moved to Faden’s new storage, so this session saves it the old way). Your writing is still saved. Back up to keep a copy.",
        { exact: true },
      ),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    // The window closes, which writes its backup, if any; on macOS the app
    // would go on running, so it is then quit.
    const closed = page.waitForEvent("close");
    await askToClose(app);
    await closed;
    await app.close();
    app = undefined;
    expect(
      await readdir(path.join(directory, "backups")).catch(() => []),
    ).toEqual([]);
    app = await launch(directory);
    page = await app.firstWindow();
    await expect(page.locator(".tiptap")).toHaveText("Saved the old way.");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("on macOS, a window opened again after one that saved the old way writes backups once its move succeeds", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-reopened-"));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    let page;
    ({ app, page } = await savingTheOldWay(directory));
    // The app keeps running once its window is closed, as on macOS.
    await app.evaluate(() => {
      Object.defineProperty(process, "platform", { value: "darwin" });
    });
    // The next window's move works.
    await page.evaluate(() => (localStorage["test-move"] = "works"));
    let closed = page.waitForEvent("close");
    await askToClose(app);
    await closed;
    const backups = () =>
      readdir(path.join(directory, "backups")).catch(() => [] as string[]);
    expect(await backups()).toEqual([]);

    // Opened again from the Dock.
    const next = app.waitForEvent("window");
    await app.evaluate(({ app }) => app.emit("activate"));
    page = await next;
    await expect(page.locator(".tiptap")).toHaveText("Saved the old way.");
    await expect.poll(() => savedText(page)).toBe("Saved the old way.");
    await page.locator(".tiptap").fill("Moved this time.");
    await expect.poll(() => savedText(page)).toBe("Moved this time.");
    closed = page.waitForEvent("close");
    await askToClose(app);
    await closed;
    const [backup, ...others] = await backups();
    expect(others).toEqual([]);
    expect(
      await readFile(path.join(directory, "backups", backup), "utf8"),
    ).toContain("Moved this time.");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("a save to a file on disk that fails while the closing backup is written keeps the window open", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-backup-fail-")),
    file = path.join(directory, "essay.md");
  await writeFile(file, "Start.");
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await selectFile(app, file);
    const writing = page.getByRole("textbox", { name: "Document text" });
    await writing.fill("New text.");
    await expect.poll(() => savedTexts(page)).toContain("New text.");
    // The closing backup is held.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("backup:write");
      ipcMain.handle(
        "backup:write",
        () =>
          new Promise<void>(
            (resolve) => ((globalThis as any).finishBackup = resolve),
          ),
      );
    });
    await askToClose(app);
    await expect
      .poll(() => app!.evaluate(() => !!(globalThis as any).finishBackup))
      .toBe(true);
    const writes = await holdWrites(app, file);
    await save(page);
    await expect.poll(writes.texts).toEqual(["New text."]);
    await writes.finish("The disk is full.");
    await expect(page.getByRole("alert")).toContainText("The disk is full.");
    await app.evaluate(() => (globalThis as any).finishBackup());
    await page.waitForTimeout(500); // On purpose: it doesn't close.
    expect(page.isClosed()).toBe(false);
    await expect(page.getByRole("alert")).toContainText("The disk is full.");
    expect(await readFile(file, "utf8")).toBe("Start.");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("a save to a file on disk begun during the closing backup, failing as the window would close, keeps it open", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-backup-late-")),
    file = path.join(directory, "essay.md");
  await writeFile(file, "Start.");
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await selectFile(app, file);
    const writing = page.getByRole("textbox", { name: "Document text" });
    await writing.fill("New text.");
    await expect.poll(() => savedTexts(page)).toContain("New text.");
    // The closing backup is held; and the moment the page says the window
    // may close, the held write to the file fails, before it closes.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("backup:write");
      ipcMain.handle(
        "backup:write",
        () =>
          new Promise<void>(
            (resolve) => ((globalThis as any).finishBackup = resolve),
          ),
      );
      const handlers = (ipcMain as any)._invokeHandlers as Map<string, any>;
      const close = handlers.get("window:close");
      handlers.set("window:close", async (...args: unknown[]) => {
        await (globalThis as any).failHeldWrite?.();
        await new Promise((done) => setTimeout(done, 300));
        return close(...args);
      });
    });
    await askToClose(app);
    await expect
      .poll(() => app!.evaluate(() => !!(globalThis as any).finishBackup))
      .toBe(true);
    const writes = await holdWrites(app, file);
    await save(page);
    await expect.poll(writes.texts).toEqual(["New text."]);
    await app.evaluate(() => {
      (globalThis as any).failHeldWrite = () =>
        (globalThis as any).heldWrites &&
        Object.values((globalThis as any).heldWrites).forEach((held: any) =>
          held
            .splice(0)
            .forEach((w: any) => w.finish(new Error("The disk is full."))),
        );
    });
    await app.evaluate(() => (globalThis as any).finishBackup());
    // Still held: the window waits for it. Now it fails.
    await page.waitForTimeout(500);
    if (!page.isClosed() && (await writes.texts()).length)
      await writes.finish("The disk is full.");
    await page.waitForTimeout(500); // On purpose: it doesn't close.
    expect(page.isClosed()).toBe(false);
    await expect(page.getByRole("alert")).toContainText("The disk is full.");
    expect(await readFile(file, "utf8")).toBe("Start.");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("a save to a file on disk begun once the page agreed to close, failing before the window unloads, keeps it open", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-last-save-")),
    file = path.join(directory, "essay.md");
  await writeFile(file, "Start.");
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await selectFile(app, file);
    const writing = page.getByRole("textbox", { name: "Document text" });
    await writing.fill("New text.");
    await expect.poll(() => savedTexts(page)).toContain("New text.");
    // The page has agreed to close; the window closes only when let, the
    // first time.
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as any)._invokeHandlers as Map<string, any>;
      const close = handlers.get("window:close");
      handlers.set("window:close", async (...args: unknown[]) => {
        if (!(globalThis as any).letClose)
          await new Promise((done) => ((globalThis as any).letClose = done));
        return close(...args);
      });
    });
    await askToClose(app);
    await expect
      .poll(() => app!.evaluate(() => !!(globalThis as any).letClose))
      .toBe(true);
    const writes = await holdWrites(app, file);
    await save(page);
    await expect.poll(writes.texts).toEqual(["New text."]);
    await writes.finish("The disk is full.");
    await expect(page.getByRole("alert")).toContainText("The disk is full.");
    await app.evaluate(() => (globalThis as any).letClose());
    await page.waitForTimeout(1000); // On purpose: it doesn't close.
    expect(page.isClosed()).toBe(false);
    await expect(page.getByRole("alert")).toContainText("The disk is full.");
    expect(await readFile(file, "utf8")).toBe("Start.");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("a save to a file on disk begun during the closing backup that never finishes asks whether to close", async () => {
  test.setTimeout(60000);
  const directory = await mkdtemp(
      path.join(os.tmpdir(), "faden-backup-stall-"),
    ),
    file = path.join(directory, "essay.md");
  await writeFile(file, "Start.");
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await selectFile(app, file);
    const writing = page.getByRole("textbox", { name: "Document text" });
    await writing.fill("New text.");
    await expect.poll(() => savedTexts(page)).toContain("New text.");
    // The closing backup is held.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("backup:write");
      ipcMain.handle(
        "backup:write",
        () =>
          new Promise<void>(
            (resolve) => ((globalThis as any).finishBackup = resolve),
          ),
      );
    });
    const { answer, asked } = await answerClosing(app);
    await askToClose(app);
    await expect
      .poll(() => app!.evaluate(() => !!(globalThis as any).finishBackup))
      .toBe(true);
    const writes = await holdWrites(app, file);
    await save(page);
    await expect.poll(writes.texts).toEqual(["New text."]);
    await app.evaluate(() => (globalThis as any).finishBackup());
    // The write never finishes: once closing has waited, it asks.
    await expect.poll(asked, { timeout: 20000 }).toHaveLength(1);
    expect((await asked())[0]).toContain(
      "“essay.md” on your computer isn’t saved",
    );
    const process_ = app.process();
    const exited = new Promise((done) => process_.once("exit", done));
    await answer("Close anyway");
    await Promise.race([
      exited,
      new Promise((_done, fail) =>
        setTimeout(() => fail(new Error("The app is still running.")), 25000),
      ),
    ]);
    app = undefined;
    expect(await readFile(file, "utf8")).toBe("Start.");
  } finally {
    app?.process().kill("SIGKILL");
    await rm(directory, { recursive: true, force: true, maxRetries: 10 });
  }
});

test("on macOS, after Close anyway is called off by a failed save, closing the window later doesn't quit the app", async () => {
  test.setTimeout(60000);
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-anyway-off-")),
    file = path.join(directory, "essay.md");
  await writeFile(file, "Start.");
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  let child: ReturnType<NonNullable<typeof app>["process"]> | undefined;
  try {
    app = await launch(directory);
    child = app.process();
    const page = await selectFile(app, file);
    const writing = page.getByRole("textbox", { name: "Document text" });
    await writing.fill("New text.");
    await expect.poll(() => savedTexts(page)).toContain("New text.");
    // The app keeps running once its window is closed, as on macOS; the
    // first closing backup is held.
    await app.evaluate(({ ipcMain }) => {
      Object.defineProperty(process, "platform", { value: "darwin" });
      ipcMain.removeHandler("backup:write");
      ipcMain.handle("backup:write", async () => {
        if ((globalThis as any).finishBackup) return;
        await new Promise<void>(
          (resolve) => ((globalThis as any).finishBackup = resolve),
        );
      });
    });
    const { answer, asked } = await answerClosing(app);
    await askToClose(app);
    await expect
      .poll(() => app!.evaluate(() => !!(globalThis as any).finishBackup))
      .toBe(true);
    const writes = await holdWrites(app, file);
    await save(page);
    await expect.poll(writes.texts).toEqual(["New text."]);
    await app.evaluate(() => (globalThis as any).finishBackup());
    await expect.poll(asked, { timeout: 20000 }).toHaveLength(1);
    // The write fails while the question is open: Close anyway keeps the
    // window open, its problem shown.
    await writes.finish("The disk is full.");
    await expect(page.getByRole("alert")).toContainText("The disk is full.");
    await answer("Close anyway");
    await page.waitForTimeout(500); // On purpose: it doesn't close.
    expect(page.isClosed()).toBe(false);

    // Closed again, the window closes, and the app goes on running.
    let exited = false;
    child.once("exit", () => (exited = true));
    const closed = page.waitForEvent("close");
    await askToClose(app);
    await closed;
    await new Promise((done) => setTimeout(done, 1000)); // On purpose.
    expect(exited).toBe(false);
    expect(await app.evaluate(() => process.pid)).toBe(child.pid);
  } finally {
    if (child?.exitCode === null) await closeApp(app).catch(() => {});
    child?.kill("SIGKILL");
    await rm(directory, { recursive: true, force: true, maxRetries: 10 });
  }
});

test("a folder's manual order is kept beside the files, which keep their names", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-order-")),
    book = path.join(directory, "Book");
  await mkdir(book);
  await writeFile(path.join(book, "Beginning.md"), "One");
  await writeFile(path.join(book, "Middle.md"), "Two");
  await writeFile(path.join(book, "End.md"), "Three");
  const names = (page: any) =>
    page.locator("nav[aria-label=Documents] .tree-name > span");
  const openBook = async (app: Awaited<ReturnType<typeof launch>>) => {
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [folder],
      });
    }, book);
    const page = await app.firstWindow();
    await (await openImport(page, true, "Open")).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    return page;
  };
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await openBook(app);
    await expect(names(page)).toHaveText([
      "Welcome",
      "Book",
      "Beginning",
      "End",
      "Middle",
    ]);
    await page
      .getByRole("button", { name: "Middle", exact: true })
      .press("Alt+ArrowUp");
    await expect(names(page)).toHaveText([
      "Welcome",
      "Book",
      "Beginning",
      "Middle",
      "End",
    ]);
    await expect
      .poll(async () => (await stored(page)).order?.Book?.length)
      .toBe(3);
    await app.close();
    app = undefined;
    // A file that appears on disk later goes after the ordered ones.
    await writeFile(path.join(book, "Aside.md"), "Four");
    app = await launch(directory);
    const reopened = await openBook(app);
    await expect(names(reopened)).toHaveText([
      "Welcome",
      "Book",
      "Beginning",
      "Middle",
      "End",
      "Aside",
    ]);
    expect((await readdir(book)).sort()).toEqual([
      "Aside.md",
      "Beginning.md",
      "End.md",
      "Middle.md",
    ]);
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("exports save through the save dialog: Word as a file, PDF printed by Chromium", async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "faden-writer-export-"),
  );
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await app.firstWindow();
    await page.locator(".tiptap").fill("Words for the editor.");
    const exportAs = async (format: string, name: string) => {
      const target = path.join(directory, name);
      await app!.evaluate(({ dialog }, file) => {
        dialog.showSaveDialog = async () => ({
          canceled: false,
          filePath: file,
        });
      }, target);
      await page
        .getByRole("button", { name: "File menu", exact: true })
        .click();
      await page.getByRole("menuitem", { name: "Export" }).click();
      const exporting = page.getByRole("dialog", { name: "Export" });
      await exporting.getByText(format, { exact: true }).click();
      await exporting
        .getByRole("button", { name: "Export", exact: true })
        .click();
      await expect(exporting).toHaveCount(0, { timeout: 20000 });
      return readFile(target);
    };
    const docx = await exportAs("Word", "out.docx");
    expect(docx.subarray(0, 2).toString()).toBe("PK");
    expect(docx.includes(Buffer.from("word/document.xml"))).toBe(true);
    const pdf = await exportAs("PDF", "out.pdf");
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(1000);
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("focus mode fills the screen; Esc leaves both, and find leaves both", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-fullscreen-"));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await app.firstWindow();
    await expect(page.locator(".tiptap")).toBeVisible();
    const fullScreen = () =>
      app!.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].isFullScreen(),
      );
    // A test window without a display can't really fill the screen, so the
    // window's own switch stands in; the page, IPC and events are real.
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      let on = false;
      win.isFullScreen = () => on;
      win.setFullScreen = (value: boolean) => {
        on = value;
        win.emit(value ? "enter-full-screen" : "leave-full-screen");
      };
    });
    await page.locator(".tiptap").click();
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
    await expect.poll(fullScreen).toBe(true);
    await expect(page.locator("html")).toHaveClass(/margin-fullscreen/);
    // Find leaves focus mode, and full screen with it.
    await page.keyboard.press("ControlOrMeta+F");
    const find = page.getByRole("textbox", {
      name: "Find in document",
      exact: true,
    });
    await expect(find).toBeVisible();
    await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);
    await expect.poll(fullScreen).toBe(false);
    // Back in the text: focus mode puts find away again.
    await page.locator(".tiptap").click();
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(page.locator(".app")).toHaveClass(/focus-mode/);
    await expect(find).toBeHidden();
    await expect.poll(fullScreen).toBe(true);
    // One Esc leaves both.
    await page.keyboard.press("Escape");
    await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);
    await expect.poll(fullScreen).toBe(false);
    await expect(page.locator("html")).not.toHaveClass(/margin-fullscreen/);
    // Leaving full screen by the window (the green button on a Mac) leaves
    // focus mode too.
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect.poll(fullScreen).toBe(true);
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setFullScreen(false),
    );
    await expect(page.locator(".app")).not.toHaveClass(/focus-mode/);
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

// The writing is stored in the browser database, which belongs to the page's
// address: if the address changed, the app would open without it.
test("the page keeps its address, so what it stores is found again after a restart", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-address-"));
  const probe = (write: boolean) =>
    new Promise<string | null>((resolve, reject) => {
      const open = indexedDB.open("address-probe", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("s");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const t = open.result.transaction("s", "readwrite");
        const store = t.objectStore("s");
        if (write) store.put("kept", "k");
        const read = store.get("k");
        t.oncomplete = () => {
          open.result.close();
          resolve(read.result ?? null);
        };
        t.onerror = () => reject(t.error);
      };
    });
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    let page = await app.firstWindow();
    await expect(page.locator(".tiptap")).toBeVisible();
    expect(await page.evaluate(() => location.origin)).toBe("faden://app");
    expect(await page.evaluate(probe, true)).toBe("kept");
    // Electron keeps every site's storage as persistent: the browser never
    // clears it to free space.
    expect(await page.evaluate(() => navigator.storage.persisted())).toBe(true);
    await app.close();
    app = await launch(directory);
    page = await app.firstWindow();
    await expect(page.locator(".tiptap")).toBeVisible();
    expect(await page.evaluate(probe, false)).toBe("kept");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});
test("the page may ask the writer's AI service over https or on this computer, and nothing over plain http elsewhere", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-connect-"));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await app.firstWindow();
    await expect(page.locator(".tiptap")).toBeVisible();
    // The main process stops every request that leaves the page for
    // another site and notes it, so nothing goes out to the network. A
    // request the page's own rules refuse never gets that far.
    await app.evaluate(({ session }) => {
      const left: string[] = [];
      (globalThis as any).__left = left;
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ["https://*/*"] },
        (details, callback) => {
          left.push(details.url);
          callback({ cancel: true });
        },
      );
    });
    const left = () =>
      app!.evaluate(() => [...(globalThis as any).__left] as string[]);
    // Refused by the page's rules: the page says so, and nothing left it.
    const refused = page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          document.addEventListener("securitypolicyviolation", (event) =>
            resolve(event.blockedURI),
          );
          fetch("http://example.com/", { cache: "no-store" }).catch(() => {});
        }),
    );
    expect(await refused).toMatch(/^http:\/\/example\.com/);
    // Allowed: the request reaches the main process, which stops it.
    // OpenRouter, or another service at the address the writer typed.
    await page.evaluate(() =>
      fetch("https://openrouter.ai/api/v1/models", { cache: "no-store" }).catch(
        () => {},
      ),
    );
    await expect.poll(left).toEqual(["https://openrouter.ai/api/v1/models"]);
    await page.evaluate(() =>
      fetch("https://api.example.com/v1/models", { cache: "no-store" }).catch(
        () => {},
      ),
    );
    await expect
      .poll(left)
      .toEqual([
        "https://openrouter.ai/api/v1/models",
        "https://api.example.com/v1/models",
      ]);
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});
test("the page may use the microphone, for dictation, and never the camera", async () => {
  // macOS would ask whoever runs the tests.
  test.skip(process.platform === "darwin", "macOS asks for the microphone");
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-microphone-"));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory, {}, ["--use-fake-device-for-media-stream"]);
    const page = await app.firstWindow();
    const ask = (what: MediaStreamConstraints) =>
      page.evaluate(
        (what) =>
          navigator.mediaDevices.getUserMedia(what).then(
            (stream) => stream.getTracks().map(({ kind }) => kind),
            (error: Error) => error.name,
          ),
        what,
      );
    expect(await ask({ audio: true })).toEqual(["audio"]);
    expect(await ask({ video: true })).toBe("NotAllowedError");
    expect(await ask({ audio: true, video: true })).toBe("NotAllowedError");
    // Its engine is WebAssembly.
    expect(
      await page.evaluate(() =>
        WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(
          () => "runs",
          String,
        ),
      ),
    ).toBe("runs");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});
test("the page reaches a model server on this computer, as Settings → AI's other service does", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-loopback-"));
  // A server here, as a program that runs a model offers one, allowing
  // the app's page to read its answers.
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(`${request.method} ${request.url}`);
    const allow = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    };
    if (request.method === "OPTIONS") {
      response.writeHead(204, allow).end();
      return;
    }
    response
      .writeHead(200, { ...allow, "Content-Type": "application/json" })
      .end(JSON.stringify({ object: "list", data: [{ id: "here-small" }] }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await app.firstWindow();
    await expect(page.locator(".tiptap")).toBeVisible();
    // Settings → AI keeps keys encrypted with WebCrypto and IndexedDB:
    // both are there for this page's address.
    expect(
      await page.evaluate(
        () =>
          isSecureContext &&
          typeof crypto.subtle?.encrypt === "function" &&
          typeof indexedDB === "object",
      ),
    ).toBe(true);
    for (const host of ["127.0.0.1", "localhost"]) {
      // As a proofread asks: a POST with JSON and a key, which the browser
      // first asks the server about (a preflight).
      const answer = await page.evaluate(
        (url) =>
          fetch(url, {
            method: "POST",
            cache: "no-store",
            redirect: "error",
            headers: {
              Authorization: "Bearer local-key",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ model: "here-small", messages: [] }),
          }).then(
            (r) => r.json(),
            (e) => `failed: ${e}`,
          ),
        `http://${host}:${port}/v1/chat/completions`,
      );
      expect(answer, host).toEqual({
        object: "list",
        data: [{ id: "here-small" }],
      });
    }
    expect(asked).toEqual([
      "OPTIONS /v1/chat/completions",
      "POST /v1/chat/completions",
      "OPTIONS /v1/chat/completions",
      "POST /v1/chat/completions",
    ]);
  } finally {
    await closeApp(app);
    await new Promise((done) => server.close(done));
    await rm(directory, { recursive: true, force: true });
  }
});
test("the desktop app registers no service worker and offers no install", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-desktop-sw-"));
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    const page = await app.firstWindow();
    await expect(page.locator(".tiptap")).toBeVisible();
    // The web app registers its worker once the page has loaded; a pause on
    // purpose gives it time to (wrongly) do so.
    await page.waitForFunction(() => document.readyState === "complete");
    await page.waitForTimeout(1500);
    expect(
      await page.evaluate(async () => ({
        // The app's own address doesn't allow workers at all.
        registrations: (
          await navigator.serviceWorker.getRegistrations().catch(() => [])
        ).length,
        controlled: !!navigator.serviceWorker.controller,
      })),
    ).toEqual({ registrations: 0, controlled: false });
    await page.keyboard.press("ControlOrMeta+,");
    const dialog = page.getByRole("dialog", { name: "Settings" });
    // Storage and backup says where the writing is saved; the browser's storage,
    // offline and install rows aren't there.
    await expect(
      dialog.getByRole("tab", { name: "Appearance", selected: true }),
    ).toBeVisible();
    await dialog.getByRole("tab", { name: "Storage and backup" }).click();
    await expect(dialog.locator('[data-row="Saved"]')).toContainText(
      "On this computer",
    );
    await expect(dialog.getByRole("button", { name: "Back up" })).toBeVisible();
    await expect(dialog.getByText("Space used")).toHaveCount(0);
    await expect(dialog.getByText("Protected from cleanup")).toHaveCount(0);
    await expect(dialog.getByText("Works offline")).toHaveCount(0);
    await dialog.getByRole("tab", { name: "About" }).click();
    await expect(dialog.getByText("Works offline")).toHaveCount(0);
    await expect(dialog.getByText("Desktop", { exact: false })).toBeVisible();
    // The desktop app keeps its own version, package.json's, not the web's.
    const { version } = JSON.parse(
      await readFile(new URL("../../package.json", import.meta.url), "utf8"),
    );
    await expect(
      dialog.getByText(`Version ${version}`, { exact: false }),
    ).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Install" })).toHaveCount(
      0,
    );
    // The licenses come from the app's own files, as on the web.
    await dialog.getByRole("button", { name: "Licenses", exact: true }).click();
    const licenses = dialog.getByRole("region", { name: "Licenses" });
    await expect(licenses).toContainText("Third-party notices");
    await expect(licenses).toContainText("LICENSE.electron.txt");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("the desktop app shows version history by file, removes old versions and keeps the period", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-cleanup-"));
  const ago = (days: number) =>
    new Date(Date.now() - days * 86_400_000).toISOString();
  await writeFile(
    path.join(directory, "workspace.json"),
    JSON.stringify({
      version: 1,
      id: "w",
      docs: [
        {
          id: "novel",
          title: "Novel",
          folder: "",
          markdown: "Novel now",
          updated: ago(0),
          revisions: [
            { id: "n", markdown: "First", at: ago(60), name: "First draft" },
            { id: "a", markdown: "Older", at: ago(20) },
            { id: "b", markdown: "Old", at: ago(10) },
            { id: "c", markdown: "Recent", at: ago(2) },
            { id: "d", markdown: "Newest", at: ago(1 / 24) },
          ],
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
        keepVersionsDays: 90,
      },
      activeId: "novel",
      chat: [],
    }),
  );
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    let page = await app.firstWindow();
    const kept = async () => {
      const saved = await stored(page);
      return {
        keep: saved.settings.keepVersionsDays,
        versions: saved.docs[0].revisions.map((r: any) => r.id),
      };
    };
    await expect(page.locator(".tiptap")).toHaveText("Novel now");
    await expect
      .poll(kept)
      .toEqual({ keep: 90, versions: ["n", "a", "b", "c", "d"] });
    await page.keyboard.press("ControlOrMeta+,");
    let dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("tab", { name: "Storage and backup" }).click();
    const history = dialog.locator('[data-row="Version history"]');
    await history
      .getByRole("button", { name: "Show version history by file" })
      .click();
    await expect(history.getByRole("listitem")).toHaveText([/^Novel/]);
    await history.getByRole("button", { name: "Clean up “Novel”" }).click();
    const confirm = page.getByRole("dialog", { name: "Remove old versions" });
    await expect(confirm.locator('[data-row="Frees"]')).toContainText(
      "2 versions",
    );
    await confirm.getByRole("button", { name: "Remove" }).click();
    await expect(confirm).toHaveCount(0);
    await expect.poll(kept).toEqual({ keep: 90, versions: ["n", "c", "d"] });
    await dialog
      .getByRole("combobox", { name: "Keep automatic versions" })
      .click();
    await page.getByRole("option", { name: "7 days", exact: true }).click();
    // Nothing older than 7 days is left: no question, it just applies.
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await expect.poll(kept).toEqual({ keep: 7, versions: ["n", "c", "d"] });
    await app.close();
    app = await launch(directory);
    page = await app.firstWindow();
    await expect(page.locator(".tiptap")).toHaveText("Novel now");
    await page.keyboard.press("ControlOrMeta+,");
    dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("tab", { name: "Storage and backup" }).click();
    await expect(
      dialog.getByRole("combobox", { name: "Keep automatic versions" }),
    ).toHaveText("7 days");
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("a new install starts with its own welcome document in light, and later starts in the saved mode", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "faden-welcome-"));
  const startDark = (page: any) =>
    page.evaluate(() => window.fadenDesktop!.startDark);
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(directory);
    let page = await app.firstWindow();
    const title = () => page.getByRole("textbox", { name: "Document title" });
    const writing = () => page.locator(".tiptap");
    await expect(title()).toHaveValue("Welcome");
    await expect(writing()).toContainText(
      "Your writing is saved on this computer, in Faden’s own data folder.",
    );
    await expect(writing()).toContainText(
      "Nothing you write is sent to a server unless you start an AI proofread. That sends the text you proofread to the AI provider you set up in Settings → AI.",
    );
    await expect(writing()).not.toContainText("browser");
    expect(await startDark(page)).toBe(false);
    await expect
      .poll(async () => (await stored(page))?.settings.appearance)
      .toMatchObject({ mode: "light" });

    // Once deleted, it stays away.
    await page.getByRole("button", { name: "File menu", exact: true }).click();
    await page.getByRole("menuitem", { name: "Delete file" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Move to Trash" })
      .click();
    await expect(title()).toHaveValue("Untitled");
    await page.keyboard.press("ControlOrMeta+,");
    await page
      .getByRole("dialog", { name: "Settings" })
      .getByRole("radio", { name: "Dark" })
      .check();
    await expect
      .poll(async () => (await stored(page)).settings.appearance.mode)
      .toBe("dark");
    await app.close();
    app = undefined;

    // Dark at its first paint, before the page has read its settings; the
    // window is shown only then.
    app = await launch(directory);
    page = await app.firstWindow();
    expect(
      await page.evaluate(() =>
        document.documentElement.classList.contains("dark"),
      ),
    ).toBe(true);
    await expect(title()).toHaveValue("Untitled");
    expect((await stored(page)).docs).toHaveLength(1);
    await expect(page.locator("html")).toHaveClass(/dark/);
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});

test("the app keeps its data in a folder named after it", async () => {
  // Electron finds its application data folder from these on Linux and
  // Windows; macOS has no way to move it for a test.
  test.skip(process.platform === "darwin", "macOS ignores XDG_CONFIG_HOME");
  const home = await mkdtemp(path.join(os.tmpdir(), "faden-data-folder-"));
  const appData = path.join(home, "config");
  const env = {
    FADEN_USER_DATA: "",
    XDG_CONFIG_HOME: appData,
    APPDATA: appData,
  };
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(home, env);
    await expect(
      (await app.firstWindow()).getByRole("textbox", { name: "Document text" }),
    ).toBeVisible();
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toBe(
      path.join(appData, "Faden"),
    );
  } finally {
    await closeApp(app);
    await rm(home, { recursive: true, force: true });
  }
});

test("the desktop app has no comments unless it is started with the flag", async () => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "faden-desktop-flags-"),
  );
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    for (const flags of ["", "comments"]) {
      app = await launch(directory, { FADEN_FLAGS: flags });
      const page = await app.firstWindow();
      await expect(page.locator(".tiptap")).toBeVisible();
      await page.keyboard.press("ControlOrMeta+,");
      const dialog = page.getByRole("dialog", { name: "Settings" });
      await dialog.getByRole("tab", { name: "Keybindings" }).click();
      await expect(dialog.locator('[data-keybinding="link"]')).toBeVisible();
      await expect(dialog.locator('[data-keybinding="comment"]')).toHaveCount(
        flags ? 1 : 0,
      );
      await app.close();
      app = undefined;
    }
  } finally {
    await closeApp(app);
    await rm(directory, { recursive: true, force: true });
  }
});
