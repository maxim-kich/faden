import { test, expect, type Page } from "./test";
import { keys, settle } from "./helpers";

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

/** With a retry of "One." held: an edit made now counts as saved only once
 *  its own save finishes, not when the retry does. */
async function editDuringRetry(page: Page, saves: Saves) {
  await add(page, " Two.");
  await expect(writing(page)).toHaveText("One. Two.");
  await settle(page);
  await saves.reached("One.");
  await saves.finish("save");
  // The retry is done once the next save starts.
  await saves.reached("One. Two.");
  await settle(page);
  // Soft, so a failure here still shows whether leaving warns.
  await expect.soft(status(page)).toHaveText("Saving…");
  expect(await leavingWarns(page)).toBe(true);
  await expect(writing(page)).toHaveText("One. Two.");
  // An alert about an earlier failure is gone, as the retry worked.
  await expect(alert(page)).toHaveCount(0);

  await saves.finish("save");
  await expect(status(page)).toHaveText("Saved");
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
  await editDuringRetry(page, saves);
});

test("an edit made while Ctrl/⌘+S is saving isn't saved until its own save finishes", async ({
  page,
}) => {
  const saves = await openHoldingSaves(page);
  // Ctrl/⌘+S saves what is new: a save with nothing new writes nothing.
  await add(page, "One.");
  await page.keyboard.press("ControlOrMeta+s");
  await saves.reached("One.");
  await editDuringRetry(page, saves);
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
  await expect.soft(status(page)).toHaveText("Saving…");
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

for (const { problem, message, cause } of [
  {
    problem: "the browser has no more room",
    message: "This browser has no more room for Faden",
    cause: () => {
      const put = IDBObjectStore.prototype.put;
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
    },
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
    await expect.soft(status(page)).toHaveText("Saving…");
    await expect.soft(alert(page)).toHaveCount(0);

    // The edit's own save fails the same way, and says so.
    await lock.release();
    await expect(status(page)).toHaveText("Not saved");
    await expect(alert(page)).toContainText(message);
    expect(await leavingWarns(page)).toBe(true);
    await expect(writing(page)).toHaveText("One. Two. Three.");
  });
