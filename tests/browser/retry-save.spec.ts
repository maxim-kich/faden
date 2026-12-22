import { test, expect, type Page } from "./test";
import {
  backUp,
  focusWithoutFullScreen,
  holdSaveEnds,
  keys,
  savedWorkspace,
  settle,
  switchSource,
} from "./helpers";

const writing = (page: Page) =>
  page.getByRole("textbox", { name: "Document text" });
const status = (page: Page) => page.locator(".save-indicator");
const alert = (page: Page) => page.getByRole("alert");

/** Adds text at the end of the file, as one edit. Real input: without it,
 *  browsers don't show a warning on leaving. */
async function add(page: Page, text: string) {
  await writing(page).click();
  await page.keyboard.press(keys.documentEnd);
  await page.keyboard.insertText(text);
}

/**
 * Opens the app and holds each save of some text, also after a reload. Only
 * saves of the still empty file go through: the app makes a few as it opens.
 * A save is held just before it writes the workspace, inside its own
 * transaction, so nothing of it is stored yet; a failed one aborts its
 * transaction, like a real failure. The app saves one at a time, so at most
 * one is held.
 */
async function openHoldingSaves(page: Page) {
  await page.addInitScript(() => {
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
      if (!text) return put.call(this, value, key);
      const save: (typeof held)[number] = { text };
      held.push(save);
      // Each request keeps the transaction open until the next one.
      const wait = () => {
        const request = this.count(key);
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
  const saves = {
    /** Waits until a save of exactly this text, and no other, is held;
     *  with null, that none is. */
    reached: (text: string | null) =>
      expect
        .poll(() =>
          page.evaluate(() =>
            (window as any).heldSaves.map((s: { text: string }) => s.text),
          ),
        )
        .toEqual(text === null ? [] : [text]),
    /** Lets the held save write, or makes it fail. */
    finish: (outcome: "save" | "fail") =>
      page.evaluate((outcome) => {
        (window as any).heldSaves.shift().outcome = outcome;
      }, outcome),
  };
  await page.goto("/");
  await expect(status(page)).toHaveText("Saved");
  return saves;
}
type Saves = Awaited<ReturnType<typeof openHoldingSaves>>;

/** Reloads the page as the writer would. If the app warns, stays and
 *  returns true. */
async function leavingWarns(page: Page) {
  const warned = page.waitForEvent("dialog").then(async (dialog) => {
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    return true;
  });
  const left = page.waitForEvent("framenavigated").then(() => false);
  // Whichever doesn't happen is still waiting when the test ends.
  for (const p of [warned, left]) p.catch(() => {});
  // Leaving ends the evaluation.
  const reload = page.evaluate(() => location.reload()).catch(() => {});
  const result = await Promise.race([warned, left]);
  await reload;
  return result;
}

/** Reloads, expecting no warning. What the app then loads is exactly this
 *  text, and opening it writes nothing. Not with `leavingWarns`: once a
 *  reload was cancelled, Firefox ignores the page's next one. */
async function reloadStored(page: Page, saves: Saves, text: string) {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.type());
    return dialog.accept();
  });
  await page.reload();
  expect(dialogs).toEqual([]);
  await expect(writing(page)).toHaveText(text);
  await expect(status(page)).toHaveText("Saved");
  await saves.reached(null);
}

/** Shows that a save failed and the writing is still unsaved. */
async function expectSaveFailureShown(page: Page, { soft = false } = {}) {
  const check = soft ? expect.soft : expect;
  await check(status(page)).toHaveText("Not saved");
  await check(alert(page)).toContainText("couldn’t be saved");
  await check(
    alert(page).getByRole("button", { name: "Retry save" }),
  ).toBeVisible();
}

/** With a save of "One." held, a retry after a failure or not: an edit made
 *  now counts as saved only once its own save finishes, not when the one of
 *  "One." does. Until then a failure stays shown, or "Saving…" does. */
async function editDuringRetry(page: Page, saves: Saves, failed: boolean) {
  const stillSaving = async (soft = false) => {
    if (failed) return expectSaveFailureShown(page, { soft });
    const check = soft ? expect.soft : expect;
    await check(status(page)).toHaveText("Saving…");
    await check(alert(page)).toHaveCount(0);
  };
  await add(page, " Two.");
  await expect(writing(page)).toHaveText("One. Two.");
  await settle(page);
  await saves.reached("One.");
  await saves.finish("save");
  // The retry is done once the next save starts.
  await saves.reached("One. Two.");
  await settle(page);
  // Soft, so a failure here still shows whether leaving warns.
  await stillSaving(true);
  expect(await leavingWarns(page)).toBe(true);
  await expect(writing(page)).toHaveText("One. Two.");
  await stillSaving();

  await saves.finish("save");
  await expect(status(page)).toHaveText("Saved");
  await expect(alert(page)).toHaveCount(0);
  await reloadStored(page, saves, "One. Two.");
}

test("an edit made while Retry save is under way isn't saved until its own save finishes", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  await add(page, "One.");
  await saves.reached("One.");
  await saves.finish("fail");
  await expect(status(page)).toHaveText("Not saved");
  await page.getByRole("button", { name: "Retry save", exact: true }).click();
  await saves.reached("One.");
  await editDuringRetry(page, saves, true);
});

test("an edit made while Ctrl/⌘+S is saving isn't saved until its own save finishes", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  // Ctrl/⌘+S saves what is new: a save with nothing new writes nothing.
  await add(page, "One.");
  await page.keyboard.press("ControlOrMeta+s");
  await saves.reached("One.");
  await editDuringRetry(page, saves, false);
});

/**
 * Logs, in order, each write of a file's text and each read of the save id
 * outside a save: the check whether another tab saved meanwhile.
 */
async function logStorage(page: Page) {
  await page.evaluate(() => {
    const log: string[] = ((window as any).storageLog = []);
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: any,
      key?: IDBValidKey,
    ) {
      if (/^faden\.w\.[^.]+\.body\.[^.]+$/.test(String(key)))
        log.push(`write ${value.markdown}`);
      return put.call(this, value, key);
    } as typeof put;
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (
      this: IDBObjectStore,
      query: IDBValidKey | IDBKeyRange,
    ) {
      if (query === "margin.saveId.v1" && this.transaction.mode === "readonly")
        log.push("check");
      return get.call(this, query);
    } as typeof get;
  });
  return () => page.evaluate(() => [...(window as any).storageLog]);
}

test("a save reaches storage only once the one before it is done, after a check asked for meanwhile", async ({
  page,
}) => {
  await page.goto("/");
  await expect(status(page)).toHaveText("Saved");
  const saves = await holdSaveEnds(page);
  const log = await logStorage(page);
  await add(page, "One.");
  await saves.reached("One.");
  // A save of more is asked for (Ctrl/⌘+S saves at once), and then a check
  // whether another tab saved, as on coming back to the tab. Storage takes
  // one thing at a time, in the order asked: the check is asked of it
  // first, as the save waits in the app until the one before it is done.
  await page.keyboard.insertText(" Two.");
  await expect(writing(page)).toHaveText("One. Two.");
  await page.keyboard.press("ControlOrMeta+s");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  expect(await log()).toEqual(["write One."]);

  await saves.letEnd("One.");
  await saves.reached("One. Two.");
  expect(await log()).toEqual(["write One.", "check", "write One. Two."]);
  await expect(status(page)).toHaveText("Saving…");
  await saves.letEnd("One. Two.");
  await expect(status(page)).toHaveText("Saved");
  expect((await savedWorkspace(page)).docs[0].markdown).toBe("One. Two.");
  expect(await leavingWarns(page)).toBe(false);
  await expect(writing(page)).toHaveText("One. Two.");
});

test("leaving warns about text typed just before, even if the page hasn't shown it yet", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  await add(page, "One.");
  await saves.reached("One.");
  await saves.finish("save");
  await expect(status(page)).toHaveText("Saved");
  const warns = await page.evaluate(async () => {
    document.execCommand("insertText", false, " Two.");
    // The editor has the text now. The app renders it in a later task.
    await Promise.resolve();
    await Promise.resolve();
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    return leaving.defaultPrevented;
  });
  expect(warns).toBe(true);
  await saves.reached("One. Two.");
  await saves.finish("save");
  await expect(status(page)).toHaveText("Saved");
});

test("leaving starts a save of text typed just before, even if the page hasn't shown it yet", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  await add(page, "One.");
  await saves.reached("One.");
  await saves.finish("save");
  await expect(status(page)).toHaveText("Saved");
  await saves.reached(null);
  await expect
    .poll(async () => (await savedWorkspace(page)).docs[0].markdown)
    .toBe("One.");
  const words = page.locator(".word-count");
  const wordsBefore = await words.textContent();
  const seen = await page.evaluate(async () => {
    const shown = () => document.querySelector(".word-count")!.textContent;
    const before = shown();
    /** Whether the app has text it hasn't saved: it warns on leaving. */
    const unsaved = () => {
      const leaving = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(leaving);
      return leaving.defaultPrevented;
    };
    document.execCommand("insertText", false, " Two.");
    // Until the app has the text, within this task.
    let tries = 0;
    while (!unsaved()) {
      if (++tries > 1000) return { unsaved: false, rendered: false };
      await Promise.resolve();
    }
    // The page hides before the app has rendered the text (its word count
    // is as before), so before its own save after rendering starts. More is
    // typed in the same breath: that save is of "One. Two. Three.", and only
    // leaving saves "One. Two.".
    const rendered = shown() !== before;
    window.dispatchEvent(new Event("pagehide"));
    document.execCommand("insertText", false, " Three.");
    return { unsaved: true, rendered };
  });
  expect(seen).toEqual({ unsaved: true, rendered: false });
  await saves.reached("One. Two.");
  await saves.finish("save");
  await saves.reached("One. Two. Three.");
  await expect(words).not.toHaveText(wordsBefore!);
  await expect(status(page)).toHaveText("Saving…");
  await saves.finish("save");
  await expect(status(page)).toHaveText("Saved");
  await expect
    .poll(async () => (await savedWorkspace(page)).docs[0].markdown)
    .toBe("One. Two. Three.");
  await reloadStored(page, saves, "One. Two. Three.");
});

test("leaving with nothing unsaved starts no save", async ({ page }) => {
  await page.goto("/");
  await add(page, "One.");
  await expect(status(page)).toHaveText("Saved");
  await expect
    .poll(async () => (await savedWorkspace(page)).docs[0].markdown)
    .toBe("One.");
  const writes = await page.evaluate(() => {
    // Every transaction that can write, from now on.
    const writes: string[] = ((window as any).writes = []);
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (
      this: IDBDatabase,
      ...args: Parameters<typeof transaction>
    ) {
      if (args[1] === "readwrite") writes.push(String(args[0]));
      return transaction.apply(this, args);
    } as typeof transaction;
    window.dispatchEvent(new Event("pagehide"));
    return writes.length;
  });
  expect(writes).toBe(0);
  // On purpose: a save is asked of storage after a few tasks; none comes.
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as any).writes)).toEqual([]);
  await expect(status(page)).toHaveText("Saved");
});

test("Ctrl/⌘+S of writing already saved that fails leaves Saved, with no message", async ({
  page,
}) => {
  await page.goto("/");
  await add(page, "One.");
  await expect(status(page)).toHaveText("Saved");
  await expect
    .poll(async () => (await savedWorkspace(page)).docs[0].markdown)
    .toBe("One.");
  // The next transaction that can write fails, as storage that fails at
  // times does.
  await page.evaluate(() => {
    (window as any).aborted = false;
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (
      this: IDBDatabase,
      ...args: Parameters<typeof transaction>
    ) {
      const tx = transaction.apply(this, args);
      if (args[1] === "readwrite") {
        IDBDatabase.prototype.transaction = transaction;
        // Once the save's requests are made, in the same task.
        queueMicrotask(() => {
          tx.abort();
          (window as any).aborted = true;
        });
      }
      return tx;
    } as typeof transaction;
  });
  await page.keyboard.press("ControlOrMeta+s");
  await expect
    .poll(() => page.evaluate(() => (window as any).aborted))
    .toBe(true);
  await settle(page);
  await expect(status(page)).toHaveText("Saved");
  await expect(alert(page)).toHaveCount(0);
});

test("a message that saving failed goes once a later save works", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  await add(page, "One.");
  await saves.reached("One.");
  await saves.finish("fail");
  await expect(status(page)).toHaveText("Not saved");
  await expect(alert(page)).toContainText("couldn’t be saved");
  await add(page, " Two.");
  await saves.reached("One. Two.");
  await saves.finish("save");
  await expect(status(page)).toHaveText("Saved");
  await expect(alert(page)).toHaveCount(0);
});

test("a save's failure stays beside a message shown since, until a later save works and takes away only the failure", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  await add(page, "One.");
  await saves.reached("One.");
  await saves.finish("fail");
  await expect(status(page)).toHaveText("Not saved");
  await expect(alert(page)).toContainText("couldn’t be saved");
  // Another message comes: nothing here can be imported. The writing is
  // still unsaved, so the save's failure stays, and so does Retry save.
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({
    name: "picture.png",
    mimeType: "image/png",
    buffer: Buffer.from("not text"),
  });
  await expect(alert(page)).toContainText(
    "Choose Markdown or plain-text files.",
  );
  await expect(alert(page)).toContainText("couldn’t be saved");
  await expect(
    alert(page).getByRole("button", { name: "Retry save" }),
  ).toBeVisible();
  await add(page, " Two.");
  await saves.reached("One. Two.");
  await saves.finish("save");
  await expect(status(page)).toHaveText("Saved");
  // The save's own failure no longer applies; the message shown since does.
  await expect(alert(page)).toHaveText(/Choose Markdown or plain-text files\./);
  await expect(alert(page)).not.toContainText("couldn’t be saved");
});

/** Lets the one save held, whatever its text, write or fail. */
async function finishHeld(page: Page, outcome: "save" | "fail") {
  await expect
    .poll(() => page.evaluate(() => (window as any).heldSaves.length))
    .toBe(1);
  await page.evaluate((outcome) => {
    (window as any).heldSaves.shift().outcome = outcome;
  }, outcome);
}

test("after a failed save, Not saved and Retry save stay while further saves are tried, until one works", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  await add(page, "One.");
  await saves.reached("One.");
  await saves.finish("fail");
  await expectSaveFailureShown(page);
  // Typing on tries another save. While it runs, nothing changes.
  await add(page, " Two.");
  await saves.reached("One. Two.");
  await expectSaveFailureShown(page);
  await saves.finish("fail");
  await expectSaveFailureShown(page);
  await add(page, " Three.");
  await saves.reached("One. Two. Three.");
  await expectSaveFailureShown(page);
  // One that works takes the failure away at once.
  await saves.finish("save");
  await expect(status(page)).toHaveText("Saved");
  await expect(alert(page)).toHaveCount(0);
});

test("after a failed save, the failure stays until the newest edit is saved, not just the one before it", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  await add(page, "One.");
  await saves.reached("One.");
  await saves.finish("fail");
  await expectSaveFailureShown(page);
  // An edit, and more typed while its save is under way.
  await add(page, " Two.");
  await saves.reached("One. Two.");
  await page.keyboard.insertText(" Three.");
  await expect(writing(page)).toHaveText("One. Two. Three.");
  await settle(page);
  // The edit's save works, but the newest text is still being saved.
  await saves.finish("save");
  await saves.reached("One. Two. Three.");
  await settle(page);
  await expectSaveFailureShown(page);
  // Only once that is saved does the failure go.
  await saves.finish("save");
  await expect(status(page)).toHaveText("Saved");
  await expect(alert(page)).toHaveCount(0);
  await reloadStored(page, saves, "One. Two. Three.");
});

for (const [how, retry] of [
  [
    "Retry save",
    (page: Page) =>
      alert(page).getByRole("button", { name: "Retry save" }).click(),
  ],
  ["Ctrl/⌘+S", (page: Page) => page.keyboard.press("ControlOrMeta+s")],
] as const)
  test(`${how} that works takes away only the save's failure, not a message shown since`, async ({
    page,
  }) => {
    const saves = await openHoldingSaves(page);
    await add(page, "One.");
    await saves.reached("One.");
    await saves.finish("fail");
    await expectSaveFailureShown(page);
    // A retry that fails leaves the failure shown.
    await retry(page);
    await saves.reached("One.");
    await saves.finish("fail");
    await expectSaveFailureShown(page);
    // Another message comes; the failure stays beside it.
    await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({
      name: "picture.png",
      mimeType: "image/png",
      buffer: Buffer.from("not text"),
    });
    await expect(alert(page)).toContainText(
      "Choose Markdown or plain-text files.",
    );
    await expectSaveFailureShown(page);
    // One that works takes away the failure; the other message stays.
    await retry(page);
    await saves.reached("One.");
    await saves.finish("save");
    await expect(status(page)).toHaveText("Saved");
    await expect(alert(page)).toHaveText(
      /Choose Markdown or plain-text files\./,
    );
    await expect(alert(page)).not.toContainText("couldn’t be saved");
  });

test("a save's failure is still shown after a dialog is opened and closed with nothing done", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  await add(page, "One.");
  await saves.reached("One.");
  await saves.finish("fail");
  await expectSaveFailureShown(page);
  // Go to file, closed without choosing one: nothing changes, nothing saves.
  await page.keyboard.press("ControlOrMeta+o");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expectSaveFailureShown(page);
});

const banner = (page: Page) => page.locator(".error-banner");

test("a save's failure stays behind a dialog, where it can't be reached", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  await add(page, "One.");
  await saves.reached("One.");
  await saves.finish("fail");
  await expectSaveFailureShown(page);
  const retry = banner(page).getByRole("button", { name: "Retry save" });
  const at = (await retry.boundingBox())!;
  await page.keyboard.press("ControlOrMeta+o");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  // Seen behind the dialog, but not by a screen reader.
  await expect(banner(page)).toBeVisible();
  await expect(banner(page)).toContainText("couldn’t be saved");
  await expect(alert(page)).toHaveCount(0);
  // The keyboard stays in the dialog.
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("Tab");
    await expect(page.locator(".error-banner :focus")).toHaveCount(0);
  }
  await expect(dialog).toBeVisible();
  // A click where Retry save is only closes the dialog: no save starts.
  // Nothing marks that none did, so this checks once the click is handled
  // and the page has drawn twice more; a retry asks for its save at once.
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect(dialog).toHaveCount(0);
  await settle(page);
  await saves.reached(null);
  await expectSaveFailureShown(page);
});

test("a dialog's own message stays in the dialog, and a save's failure behind it", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  await add(page, "One.");
  await saves.reached("One.");
  await saves.finish("fail");
  await expectSaveFailureShown(page);
  await page.getByRole("button", { name: "New file", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("textbox", { name: "File name", exact: true })
    .fill("a/b");
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText(
    "Enter a file name without slashes.",
  );
  await expect(banner(page)).toContainText("couldn’t be saved");
  await expect(banner(page)).not.toContainText("slashes");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expectSaveFailureShown(page);
});

test("a save's failure that comes while a dialog is open shows in it and behind it", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  await add(page, "One.");
  await saves.reached("One.");
  await page.keyboard.press("ControlOrMeta+o");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
  await saves.finish("fail");
  await expect(dialog.getByRole("alert")).toContainText("couldn’t be saved");
  await expect(banner(page)).toContainText("couldn’t be saved");
  // Told once, in the dialog: the banner behind it isn't announced.
  await expect(alert(page)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expectSaveFailureShown(page);
});

test("a save's failure is still shown after following a link within the same file", async ({
  page,
}) => {
  await openHoldingSaves(page);
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({
    name: "Links.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("See [the end](#end)."),
  });
  await expect(page.locator(".tiptap a")).toHaveAttribute("href", "#end");
  await finishHeld(page, "save");
  await expect(status(page)).toHaveText("Saved");
  await add(page, " One.");
  await finishHeld(page, "fail");
  await expectSaveFailureShown(page);
  // Another message, which following a link that works takes away.
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({
    name: "picture.png",
    mimeType: "image/png",
    buffer: Buffer.from("not text"),
  });
  await expect(alert(page)).toContainText(
    "Choose Markdown or plain-text files.",
  );
  // The link leads to the open file: nothing changes, nothing saves. The
  // other message going shows the link was followed.
  await page.locator(".tiptap a").click({ modifiers: ["ControlOrMeta"] });
  await expect(alert(page)).not.toContainText("Choose Markdown");
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue("Links");
  await expectSaveFailureShown(page);
});

/** Makes a retry fail after an edit made while it was saving, and leaves
 *  the edit's own save, "One. Two.", held. Ctrl/⌘+S rather than Retry save,
 *  with the first failure's message dismissed, so no alert is open to begin
 *  with. */
async function failRetryAfterEdit(page: Page, saves: Saves) {
  await add(page, "One.");
  await saves.reached("One.");
  await saves.finish("fail");
  await expect(status(page)).toHaveText("Not saved");
  await page
    .getByRole("button", { name: "Dismiss message", exact: true })
    .click();
  await expect(alert(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+s");
  await saves.reached("One.");
  await add(page, " Two.");
  await expect(writing(page)).toHaveText("One. Two.");
  await settle(page);
  await saves.reached("One.");
  await saves.finish("fail");
  await saves.reached("One. Two.");
  await settle(page);
}

test("a retry that fails after a newer edit shows no error, and the edit is saved", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  await failRetryAfterEdit(page, saves);
  // No save has worked yet, so the writing still reads as not saved.
  await expect.soft(status(page)).toHaveText("Not saved");
  await expect(alert(page)).toHaveCount(0);

  await saves.finish("save");
  await expect(status(page)).toHaveText("Saved");
  await expect(alert(page)).toHaveCount(0);
  await reloadStored(page, saves, "One. Two.");
});

test("the newest save's failure is shown, whether it is an edit's own save or a retry", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  await failRetryAfterEdit(page, saves);
  await saves.finish("fail");
  await expect(status(page)).toHaveText("Not saved");
  await expect(alert(page)).toContainText("couldn’t be saved");
  expect(await leavingWarns(page)).toBe(true);

  await page.getByRole("button", { name: "Retry save", exact: true }).click();
  await saves.reached("One. Two.");
  await saves.finish("save");
  await expect(status(page)).toHaveText("Saved");
  await expect(alert(page)).toHaveCount(0);

  // An explicit retry, the newest save, fails: that is shown. (A save
  // with nothing new writes nothing, so the retry is of an edit that
  // failed.)
  await add(page, " Three.");
  await saves.reached("One. Two. Three.");
  await saves.finish("fail");
  await expect(status(page)).toHaveText("Not saved");
  await page.getByRole("button", { name: "Retry save", exact: true }).click();
  await saves.reached("One. Two. Three.");
  await saves.finish("fail");
  await expect(status(page)).toHaveText("Not saved");
  await expect(alert(page)).toContainText("couldn’t be saved");
});

/**
 * Keeps the app's saves waiting before they even read what is saved, as
 * another tab's transaction would: the browser runs them one at a time, in
 * the order they were made. Counts the saves the app starts from now on.
 */
async function lockDatabase(page: Page) {
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("keyval-store");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => resolve(open.result);
    });
    const holds: (() => void)[] = [];
    const lock = {
      started: 0,
      hold() {
        let held = true;
        holds.push(() => (held = false));
        const store = db
          .transaction("keyval", "readwrite")
          .objectStore("keyval");
        // Each request keeps the transaction open until the next one.
        const wait = () => {
          store.count().onsuccess = () => held && wait();
        };
        wait();
      },
      release: () => holds.shift()!(),
    };
    (window as any).lock = lock;
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (
      this: IDBDatabase,
      ...args: Parameters<typeof transaction>
    ) {
      if (this !== db && args[1] === "readwrite") lock.started++;
      return transaction.apply(this, args);
    };
  });
  return {
    /** Holds every save that starts after this, until it is released. */
    hold: () => page.evaluate(() => (window as any).lock.hold()),
    /** Releases the oldest hold. */
    release: () => page.evaluate(() => (window as any).lock.release()),
    /** Waits until the app has started this many saves. */
    started: (count: number) =>
      expect
        .poll(() => page.evaluate(() => (window as any).lock.started))
        .toBe(count),
  };
}

/** In the page: the browser has no more room, for every save of typing.
 *  `window.put` keeps the real `put`, to give the room back. */
function fillUp() {
  const put = IDBObjectStore.prototype.put;
  (window as any).put = put;
  IDBObjectStore.prototype.put = function (
    this: IDBObjectStore,
    value: any,
    key?: IDBValidKey,
  ) {
    // Every save of typing writes the file's text record.
    if (String(key).includes(".body."))
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    return put.call(this, value, key);
  };
}

for (const { problem, message, cause } of [
  {
    problem: "the browser has no more room",
    message: "This browser has no more room for Faden",
    cause: fillUp,
  },
  {
    problem: "a newer version of Faden has saved",
    message: "a newer version of Faden has updated the saved writing",
    // With a cursor: `put` is held.
    cause: () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("keyval", "readwrite");
          const cursor = tx.objectStore("keyval").openCursor("faden.format");
          cursor.onsuccess = () =>
            cursor.result!.update({ ...cursor.result!.value, format: 3 });
          tx.onabort = () => reject(tx.error);
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
  },
])
  test(`when ${problem}, a failed retry says so, but leaves it to a newer edit's save`, async ({
    page,
  }) => {
    await page.goto("/");
    await expect(status(page)).toHaveText("Saved");
    await add(page, "One.");
    await expect(status(page)).toHaveText("Saved");
    await page.evaluate(cause);

    // An edit's save fails, and says so.
    await add(page, " Two.");
    await expect(status(page)).toHaveText("Not saved");
    await expect(alert(page)).toContainText(message);
    await page
      .getByRole("button", { name: "Dismiss message", exact: true })
      .click();
    await expect(alert(page)).toHaveCount(0);

    // A newer edit: the retry fails first, with the edit's save held.
    const lock = await lockDatabase(page);
    await lock.hold();
    await page.keyboard.press("ControlOrMeta+s");
    await lock.started(1);
    await lock.hold();
    await add(page, " Three.");
    await expect(writing(page)).toHaveText("One. Two. Three.");
    await settle(page);
    await lock.started(1);
    await lock.release();
    await lock.started(2);
    await settle(page);
    // No save has worked yet, so the writing still reads as not saved.
    await expect.soft(status(page)).toHaveText("Not saved");
    await expect.soft(alert(page)).toHaveCount(0);

    // The edit's own save fails the same way, and says so.
    await lock.release();
    await expect(status(page)).toHaveText("Not saved");
    await expect(alert(page)).toContainText(message);
    expect(await leavingWarns(page)).toBe(true);
    await expect(writing(page)).toHaveText("One. Two. Three.");
  });

/**
 * Opens a long file, in the visual editor or as Markdown source, with the
 * caret at the end of a short line near the bottom of the window or, away
 * from the end of the writing, in its middle; with `wrapping`, long
 * paragraphs come first. From then on, logs
 * the caret's top on screen at every frame.
 */
async function openLongFile(
  page: Page,
  { source = false, middle = false, wrapping = false } = {},
) {
  await page.goto("/");
  await expect(status(page)).toHaveText("Saved");
  if (source) await switchSource(page);
  const text = source
    ? page.getByRole("textbox", { name: "Markdown source editor" })
    : writing(page);
  await text.click();
  await page.keyboard.press(keys.documentEnd);
  for (let paragraph = 1; wrapping && paragraph <= 8; paragraph++) {
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(
      `Paragraph ${paragraph}, long enough to take several lines. `.repeat(8),
    );
  }
  for (let line = 1; line <= 30; line++) {
    await page.keyboard.press("Enter");
    if (source) await page.keyboard.press("Enter");
    await page.keyboard.insertText(`Line ${line}.`);
  }
  await expect(text).toContainText("Line 30.");
  if (middle) {
    // The line nearest the middle of the window, away from the end of the
    // writing: there the browser cuts the scroll short as the writing's
    // area grows, and so keeps the text still by itself.
    const line = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".document-scroll")!;
      scroller.style.scrollBehavior = "auto";
      scroller.scrollTop -= 200;
      const box = scroller.getBoundingClientRect();
      const middle = (box.top + box.bottom) / 2;
      const lines = [
        ...document.querySelectorAll(".tiptap p, .cm-line"),
      ].filter((line) => /^Line \d+\.$/.test(line.textContent!));
      const away = (line: Element) => {
        const { top, bottom } = line.getBoundingClientRect();
        return Math.abs((top + bottom) / 2 - middle);
      };
      return lines.reduce((a, b) => (away(b) < away(a) ? b : a)).textContent;
    });
    await text.getByText(line!, { exact: true }).click();
    await page.keyboard.press("End");
    // Firefox scrolls to the caret a moment after typing, and can do so
    // after the scroll above: the line could be anywhere by now. With the
    // caret on it, put it in the middle.
    await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".document-scroll")!;
      const node = getSelection()!.getRangeAt(0).startContainer;
      const line = (
        node instanceof Element ? node : node.parentElement
      )!.closest("p, .cm-line")!;
      const box = scroller.getBoundingClientRect();
      const { top, bottom } = line.getBoundingClientRect();
      scroller.scrollTop += (top + bottom) / 2 - (box.top + box.bottom) / 2;
    });
  }
  await expect(status(page)).toHaveText("Saved");
  await settle(page);
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".document-scroll")!;
    // The correction is never animated, even with smooth scrolling.
    scroller.style.scrollBehavior = "smooth";
    const seen: number[] = ((window as any).caretTops = []);
    // The line the caret is on: every line here is one line high. (A caret
    // at the edge of an element has no rectangle of its own in Firefox and
    // WebKit.)
    const look = () => {
      const node = getSelection()!.getRangeAt(0).startContainer;
      const line = (
        node instanceof Element ? node : node.parentElement
      )!.closest("p, .cm-line")!;
      const top = Math.round(line.getBoundingClientRect().top);
      if (seen[seen.length - 1] !== top) seen.push(top);
      requestAnimationFrame(look);
    };
    look();
  });
  return {
    /** Every caret top seen since, in order. */
    tops: () => page.evaluate(() => [...(window as any).caretTops]),
    scroll: () =>
      page.evaluate(
        () => document.querySelector(".document-scroll")!.scrollTop,
      ),
  };
}

/** The line stayed where it was: every top seen within a pixel of it, as
 *  the banner's height is fractional and scroll positions whole pixels. */
function stays(tops: number[], top: number) {
  for (const at of tops) expect(Math.abs(at - top)).toBeLessThanOrEqual(1);
}

/** Makes every save of the text fail, as a full disk would. */
const breakSaving = (page: Page) => page.evaluate(fillUp);

/** Types a key and waits for the page to show it. */
async function typeKey(page: Page, key: string) {
  // Focus mode puts the header, with the word count, away.
  if (await page.locator(".app.focus-mode").count()) {
    const text = await writing(page).textContent();
    await page.keyboard.insertText(key);
    await expect(writing(page)).not.toHaveText(text!);
    await settle(page);
    return;
  }
  const words = await page.locator(".word-count").textContent();
  await page.keyboard.insertText(key);
  await expect(page.locator(".word-count")).not.toHaveText(words!);
  await settle(page);
}

for (const { place, setup } of [
  { place: "near the bottom of the window", setup: {} },
  { place: "in the middle of the window", setup: { middle: true } },
  { place: "in the Markdown source", setup: { source: true } },
])
  test(`when the error banner appears, the line being typed ${place} stays where it is`, async ({
    page,
  }) => {
    const caret = await openLongFile(page, setup);
    const [top] = await caret.tops();
    await breakSaving(page);
    await typeKey(page, " A");
    await expect(alert(page)).toBeVisible();
    await settle(page);
    const scroll = await caret.scroll();
    // Nothing scrolls on the next key either.
    await typeKey(page, " B");
    expect(await caret.scroll()).toBe(scroll);
    stays(await caret.tops(), top);
  });

test("as the error banner grows, shrinks again and is dismissed, the line being typed stays where it is", async ({
  page,
}) => {
  const caret = await openLongFile(page);
  const [top] = await caret.tops();
  await breakSaving(page);
  await typeKey(page, " A");
  await expect(alert(page)).toBeVisible();
  const first = (await alert(page).boundingBox())!.height;
  // Another message comes, with the save's failure beside it: the banner
  // grows.
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({
    name: "picture.png",
    mimeType: "image/png",
    buffer: Buffer.from("not text"),
  });
  await expect(alert(page)).toContainText("Choose Markdown");
  await expect(alert(page)).toContainText("no more room");
  const grown = (await alert(page).boundingBox())!.height;
  expect(grown).toBeGreaterThan(first);
  await settle(page);
  // Saving works again: the failure and Retry save go, and the banner
  // shrinks.
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = (window as any).put;
  });
  // Until now the line hasn't moved.
  stays(await caret.tops(), top);
  await page.keyboard.insertText(" B");
  await expect(writing(page)).toContainText("A B");
  await settle(page);
  // Typing may bring the caret's line into view by itself (a pixel, when
  // the banner left it a fraction under the edge): from here on, the
  // banner doesn't move it. Its save comes after the writer pauses.
  const seen = await caret.tops();
  const typed = seen[seen.length - 1];
  await expect(status(page)).toHaveText("Saved");
  await expect(alert(page)).not.toContainText("no more room");
  expect((await alert(page).boundingBox())!.height).toBeLessThan(grown);
  await settle(page);
  await page
    .getByRole("button", { name: "Dismiss message", exact: true })
    .click();
  await expect(alert(page)).toHaveCount(0);
  await settle(page);
  // Within a pixel: the banner's height is fractional, scroll positions
  // are whole pixels.
  for (const at of (await caret.tops()).slice(seen.length - 1))
    expect(Math.abs(at - typed)).toBeLessThanOrEqual(1);
});

/** The error banner's height, as the writing makes room for it. */
const bannerHeight = (page: Page) =>
  alert(page).evaluate((el) => {
    const { marginTop, marginBottom } = getComputedStyle(el);
    return (
      el.getBoundingClientRect().height +
      parseFloat(marginTop) +
      parseFloat(marginBottom)
    );
  });

test("as the error banner wraps anew while the files are hidden and shown, and the writing above re-wraps too, the line being typed stays where it is", async ({
  page,
}) => {
  // Narrow enough that both the banner's message and the writing take fewer
  // lines without the files beside them.
  await page.setViewportSize({ width: 900, height: 720 });
  const caret = await openLongFile(page, { middle: true, wrapping: true });
  const [top] = await caret.tops();
  await breakSaving(page);
  await typeKey(page, " A");
  await expect(alert(page)).toContainText("no more room");
  await settle(page);
  const beside = await bannerHeight(page);
  const length = () =>
    page.locator(".document-scroll").evaluate((el) => el.scrollHeight);
  const long = await length();
  const files = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await files("Hide files").click();
  await expect(files("Show files")).toBeVisible();
  await settle(page);
  expect(await bannerHeight(page)).toBeLessThan(beside);
  expect(await length()).toBeLessThan(long);
  await files("Show files").click();
  await expect(files("Hide files")).toBeVisible();
  await settle(page);
  expect(await bannerHeight(page)).toBe(beside);
  // Dismissed, it gives back the room it has now.
  await page
    .getByRole("button", { name: "Dismiss message", exact: true })
    .click();
  await expect(alert(page)).toHaveCount(0);
  await settle(page);
  stays(await caret.tops(), top);
});

test("with no message shown, the line being typed stays where it is as the files are hidden and shown and the window widens and narrows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 720 });
  const caret = await openLongFile(page, { middle: true, wrapping: true });
  const [top] = await caret.tops();
  const length = () =>
    page.locator(".document-scroll").evaluate((el) => el.scrollHeight);
  const long = await length();
  const files = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await files("Hide files").click();
  await expect(files("Show files")).toBeVisible();
  await expect.poll(length).toBeLessThan(long);
  await settle(page);
  await files("Show files").click();
  await expect(files("Hide files")).toBeVisible();
  await expect.poll(length).toBe(long);
  await settle(page);
  // The page draws nothing in between: the line never moved.
  stays(await caret.tops(), top);
  await page.setViewportSize({ width: 1200, height: 720 });
  await expect.poll(length).toBeLessThan(long);
  await settle(page);
  stays([(await caret.tops()).at(-1)!], top);
  await page.setViewportSize({ width: 900, height: 720 });
  await expect.poll(length).toBe(long);
  await settle(page);
  stays([(await caret.tops()).at(-1)!], top);
});

test("as the error banner is dismissed while the writing scrolls, the writing keeps the scroll", async ({
  page,
}) => {
  const caret = await openLongFile(page, { middle: true });
  await breakSaving(page);
  await typeKey(page, " A");
  await expect(alert(page)).toContainText("no more room");
  await settle(page);
  const height = await bannerHeight(page);
  // Near the end of the writing, where the browser cuts the scroll short
  // as the writing's area grows by the banner's room.
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".document-scroll")!;
    scroller.style.scrollBehavior = "auto";
    scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - 150;
  });
  await settle(page);
  const before = await caret.scroll();
  // A scroll and the dismissal in the same task, as in one frame of a
  // fling: the page hears of the scroll only after the banner has gone.
  const moved = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".document-scroll")!;
    const from = scroller.scrollTop;
    scroller.scrollTop += 100;
    const by = scroller.scrollTop - from;
    document
      .querySelector<HTMLElement>('[aria-label="Dismiss message"]')!
      .click();
    return by;
  });
  expect(moved).toBeCloseTo(100, 0);
  await expect(alert(page)).toHaveCount(0);
  await settle(page);
  expect(await caret.scroll()).toBeCloseTo(before + moved - height, 0);
});

test("in focus mode's hyper focus, the text stays still as the error banner comes and goes, and the next key glides the line to the new middle", async ({
  page,
}) => {
  const caret = await openLongFile(page, { middle: true });
  // Hyper focus moves the writing itself, frame by frame.
  await page
    .locator(".document-scroll")
    .evaluate((scroller) => (scroller.style.scrollBehavior = "auto"));
  // In a window that keeps its size; Settings gives the caret back.
  await focusWithoutFullScreen(page);
  await writing(page).focus();
  await page.keyboard.press("ControlOrMeta+Shift+F");
  await expect(page.locator("html")).toHaveClass(/margin-typewriter/);
  /** Waits until the writing has stopped gliding: ten frames without a
   *  move, as its last steps are each less than a pixel. */
  const still = () =>
    page.locator(".document-scroll").evaluate(
      (scroller) =>
        new Promise<void>((resolve) => {
          let last = scroller.scrollTop;
          let same = 0;
          const look = () => {
            same = scroller.scrollTop === last ? same + 1 : 0;
            last = scroller.scrollTop;
            if (same >= 10) resolve();
            else requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        }),
    );
  /** The caret line's tops from the `from`th on, and whether they only ever
   *  went one way: one glide. */
  const glide = async (from: number) => {
    const tops = (await caret.tops()).slice(from - 1);
    const steps = tops.slice(1).map((top, i) => Math.sign(top - tops[i]));
    return { tops, oneWay: steps.every((step) => step === steps[0]) };
  };
  await typeKey(page, " A");
  await still();
  const top = (await caret.tops()).at(-1);
  let seen = (await caret.tops()).length;
  // A message comes without a key: the text stays where it is.
  await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({
    name: "picture.png",
    mimeType: "image/png",
    buffer: Buffer.from("not text"),
  });
  await expect(alert(page)).toContainText("Choose Markdown");
  await still();
  stays((await caret.tops()).slice(seen - 1), top);
  const height = await bannerHeight(page);
  // The next key: one glide down to the middle of what is left.
  await writing(page).focus();
  await typeKey(page, " B");
  await still();
  let moved = await glide(seen);
  expect(moved.oneWay).toBe(true);
  expect(moved.tops.at(-1)).toBeCloseTo(top + height / 2, -0.5);
  const lower = moved.tops.at(-1);
  seen = (await caret.tops()).length;
  // Dismissed, the banner goes and the text stays; the next key glides the
  // line back up.
  await page
    .getByRole("button", { name: "Dismiss message", exact: true })
    .click();
  await expect(alert(page)).toHaveCount(0);
  await still();
  expect((await caret.tops()).slice(seen - 1)).toEqual([lower]);
  await writing(page).focus();
  await typeKey(page, " C");
  await still();
  moved = await glide(seen);
  expect(moved.oneWay).toBe(true);
  expect(moved.tops.at(-1)).toBeCloseTo(top, -0.5);
});

test("as the error banner wraps anew while the window narrows and widens, the line being typed ends where it was", async ({
  page,
}) => {
  const caret = await openLongFile(page, { middle: true });
  const [top] = await caret.tops();
  await breakSaving(page);
  await typeKey(page, " A");
  await expect(alert(page)).toContainText("no more room");
  await settle(page);
  const wide = await bannerHeight(page);
  const viewport = page.viewportSize()!;
  // Narrow enough that the banner, as wide as the sheet, takes another
  // line. (The writing narrows with it.)
  await page.setViewportSize({ ...viewport, width: 1000 });
  await settle(page);
  expect(await bannerHeight(page)).toBeGreaterThan(wide);
  // The page resizes without a render: the writing scrolls before the
  // browser draws, after the frame's own callbacks have looked. So only
  // where the line ends up is checked here.
  stays([(await caret.tops()).at(-1)!], top);
  await page.setViewportSize(viewport);
  await settle(page);
  expect(await bannerHeight(page)).toBe(wide);
  stays([(await caret.tops()).at(-1)!], top);
});

test("as the banner after a restore hides behind a dialog, comes back and is dismissed, the line being typed stays where it is", async ({
  page,
}) => {
  await openLongFile(page);
  const backup = await backUp(page);
  await page.locator('input[accept=".json"]').setInputFiles({
    name: "restore.json",
    mimeType: "application/json",
    buffer: Buffer.from(backup),
  });
  const restored = page
    .getByRole("status")
    .filter({ hasText: "Backup restored." });
  await expect(restored).toBeVisible();
  // Away from the end of the writing, where the browser would cut the
  // scroll short as the writing's area grows, and so keep the text still
  // by itself. The caret goes into the restored writing there.
  await page.locator(".document-scroll").evaluate((scroller) => {
    scroller.style.scrollBehavior = "auto";
    scroller.scrollTop -= 150;
  });
  await writing(page).getByText("Line 25.", { exact: true }).click();
  await page.keyboard.press("End");
  await settle(page);
  const tops = await logLineTops(page);
  const [top] = await tops();
  await page.getByRole("button", { name: "New file", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(restored).toHaveCount(0);
  await settle(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(restored).toBeVisible();
  await settle(page);
  await restored
    .getByRole("button", { name: "Dismiss restore message", exact: true })
    .click();
  await expect(restored).toHaveCount(0);
  await settle(page);
  stays(await tops(), top);
});

/**
 * Logs the top on screen of the line the caret is on now, at every frame
 * from here on, also once the caret goes into a dialog.
 */
async function logLineTops(page: Page) {
  await page.evaluate(() => {
    const node = getSelection()!.getRangeAt(0).startContainer;
    const line = (node instanceof Element ? node : node.parentElement)!.closest(
      "p",
    )!;
    const seen: number[] = ((window as any).lineTops = []);
    const look = () => {
      const top = Math.round(line.getBoundingClientRect().top);
      if (seen[seen.length - 1] !== top) seen.push(top);
      requestAnimationFrame(look);
    };
    look();
  });
  return () => page.evaluate((): number[] => [...(window as any).lineTops]);
}

for (const failed of [false, true])
  test(`as a dialog opens and closes, the line being typed stays where it is${failed ? ", with a save's failure shown" : ""}`, async ({
    page,
  }) => {
    await openLongFile(page);
    const tops = await logLineTops(page);
    const [top] = await tops();
    if (failed) {
      await breakSaving(page);
      await typeKey(page, " A");
      await expect(alert(page)).toContainText("no more room");
    }
    // A message that opening a dialog clears.
    const message = async () => {
      await page.locator('input[accept=".md,.markdown,.txt"]').setInputFiles({
        name: "picture.png",
        mimeType: "image/png",
        buffer: Buffer.from("not text"),
      });
      await expect(alert(page)).toContainText("Choose Markdown");
      await settle(page);
    };
    await message();
    // The dialog opens: the banner shrinks to the failure, or goes.
    await page.getByRole("button", { name: "New file", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(
      page.locator(".error-banner", { hasText: "Choose Markdown" }),
    ).toHaveCount(0);
    await expect(banner(page)).toHaveCount(failed ? 1 : 0);
    // It refuses a name; closed, its message goes with it.
    await dialog
      .getByRole("textbox", { name: "File name", exact: true })
      .fill("a/b");
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toHaveText(
      "Enter a file name without slashes.",
    );
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await settle(page);
    await expect(page.getByText("without slashes")).toHaveCount(0);
    await expect(banner(page)).toHaveCount(failed ? 1 : 0);
    // The banner comes back with another message, and is dismissed.
    await message();
    await page
      .getByRole("button", { name: "Dismiss message", exact: true })
      .click();
    await expect(banner(page)).toHaveCount(0);
    await settle(page);
    stays(await tops(), top);
  });

test("when the error banner appears over the line being typed, that line stays in view just below it", async ({
  page,
}) => {
  const caret = await openLongFile(page);
  // The line being typed at the very top of the writing.
  await writing(page).getByText("Line 3.", { exact: true }).click();
  await page.keyboard.press("End");
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".document-scroll")!;
    const node = getSelection()!.getRangeAt(0).startContainer;
    const line = (node instanceof Element ? node : node.parentElement)!
      .closest("p")!
      .getBoundingClientRect();
    scroller.style.scrollBehavior = "auto";
    scroller.scrollTop += line.top - scroller.getBoundingClientRect().top - 4;
  });
  await settle(page);
  const [top] = (await caret.tops()).slice(-1);
  await breakSaving(page);
  await typeKey(page, " A");
  await expect(alert(page)).toBeVisible();
  await settle(page);
  const below = (await alert(page).boundingBox())!;
  const [now] = (await caret.tops()).slice(-1);
  expect(now).toBeGreaterThanOrEqual(below.y + below.height);
  expect(now).toBeGreaterThan(top);
});

/** Lets every save held so far, and any that follow, write, until all is
 *  saved; then holds them again. */
async function letSavesThrough(page: Page) {
  await page.evaluate(() => {
    const held = (window as any).heldSaves;
    (window as any).letThrough = setInterval(() => {
      while (held.length) held.shift().outcome = "save";
    }, 10);
  });
  await expect(status(page)).toHaveText("Saved");
  await page.evaluate(() => clearInterval((window as any).letThrough));
}

for (const side of ["above", "below"] as const)
  test(`with the line being typed scrolled out of view ${side}, the writing scrolls by just the banner's height as it comes and goes`, async ({
    page,
  }) => {
    await openHoldingSaves(page);
    await writing(page).click();
    for (let line = 1; line <= 30; line++) {
      await page.keyboard.press("Enter");
      await page.keyboard.insertText(`Line ${line}.`);
    }
    await expect(writing(page)).toContainText("Line 30.");
    await letSavesThrough(page);
    if (side === "above") {
      await writing(page).getByText("Line 3.", { exact: true }).click();
      await page.keyboard.press("End");
    }
    // Its save is held while the writer scrolls away to read on; the focus
    // stays in the writing.
    await page.keyboard.insertText(" A");
    const scroll = () =>
      page.evaluate(
        () => document.querySelector(".document-scroll")!.scrollTop,
      );
    await page
      .locator(".document-scroll")
      .evaluate(
        (scroller, top) => scroller.scrollTo(0, top),
        side === "above" ? 1e6 : 0,
      );
    await settle(page);
    // The line being typed is wholly out of view, on that side.
    const away = await page.evaluate(() => {
      const box = document
        .querySelector(".document-scroll")!
        .getBoundingClientRect();
      const node = getSelection()!.getRangeAt(0).startContainer;
      const line = (node instanceof Element ? node : node.parentElement)!
        .closest("p")!
        .getBoundingClientRect();
      return line.bottom <= box.top
        ? "above"
        : line.top >= box.bottom
          ? "below"
          : "on screen";
    });
    expect(away).toBe(side);
    const before = await scroll();
    expect(
      await writing(page).evaluate((el) => el === document.activeElement),
    ).toBe(true);

    await finishHeld(page, "fail");
    await expect(alert(page)).toBeVisible();
    await settle(page);
    const height = await bannerHeight(page);
    expect(await scroll()).toBeCloseTo(before + height, 0);

    // Ctrl/⌘+S saves it: the banner goes, the focus still in the writing.
    await page.keyboard.press("ControlOrMeta+s");
    await finishHeld(page, "save");
    await expect(alert(page)).toHaveCount(0);
    await settle(page);
    expect(await scroll()).toBeCloseTo(before, 0);
  });

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true });

  test("when the error banner appears, the line being typed stays where it is", async ({
    page,
  }) => {
    const caret = await openLongFile(page);
    const [top] = await caret.tops();
    await breakSaving(page);
    await typeKey(page, " A");
    await expect(alert(page)).toBeVisible();
    await settle(page);
    const scroll = await caret.scroll();
    await typeKey(page, " B");
    expect(await caret.scroll()).toBe(scroll);
    stays(await caret.tops(), top);
  });
});
