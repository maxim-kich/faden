import {
  another,
  invited,
  keysCall,
  pressRead,
  reach,
  signInLater,
  type Site,
} from "./accounts";
import { site } from "../locked-files-site.js";
import { keys, savedWorkspace, viewButton, waitForSave } from "./helpers";
import { button, folderName, importNovel } from "./novel";
import { test, expect, type Browser, type Page } from "./test";

// What another device sent, on the page (src/syncPage.ts): two devices, with
// the server's own code between them. What happens at each write is in
// tests/sync-taking.test.js.
test.use({ flags: "accounts" });

const writing = (page: Page) =>
  page.getByRole("textbox", { name: "Document text" });
const status = (page: Page) => page.locator(".save-indicator");
const switchOn = (page: Page) =>
  page.evaluate(async () => {
    const part = (path: string) => import(/* @vite-ignore */ path);
    const { readStore } = await part("/src/platform/account/store.ts");
    const { set, account } = (await readStore()).session;
    const notes = await part("/src/platform/sync/notes.ts");
    await notes.switchSending(set, account, true);
  });
const reload = async (page: Page) => {
  await page.reload();
  await expect(writing(page)).toBeVisible();
};
/** As when the network is back: the next round comes at once. */
const online = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("online")));
/** Rounds until `there` is so: one may come while the writer just typed. */
const syncUntil = (page: Page, there: () => Promise<boolean>) =>
  expect
    .poll(
      async () => {
        await online(page);
        return there();
      },
      { timeout: 30_000, intervals: [500] },
    )
    .toBe(true);
const texts = async (page: Page): Promise<string[]> =>
  (await savedWorkspace(page)).docs.map((doc: any) => doc.markdown.trim());
const has = (page: Page, text: string) => async () =>
  (await texts(page)).some((one) => one.includes(text));
/** Until the last round ended so. If another tab was at it, this one would
 *  wait a minute for its next one. */
const ends = (page: Page, how: string) =>
  expect
    .poll(
      async () => {
        const is = await page.evaluate(async () => {
          const path = "/src/platform/sync/driver.ts";
          const { sending } = await import(/* @vite-ignore */ path);
          return sending()?.is.is;
        });
        if (is === "elsewhere" && how !== is) await online(page);
        return is;
      },
      { timeout: 30_000 },
    )
    .toBe(how);
/** The server has all of what is here. */
const sendAll = async (page: Page) => {
  await waitForSave(page);
  await page.evaluate(async () => {
    const path = "/src/platform/sync/driver.ts";
    const driver = await import(/* @vite-ignore */ path);
    await new Promise<void>((done) => {
      // The first may have begun before the last save. That a round has begun
      // isn't always told: not if it was another tab's turn just before.
      let ended = 0;
      const stop = driver.onSending(() => {
        if (driver.sending().is.is !== "done") return;
        if (++ended === 2) done(stop());
        else driver.sendNow();
      });
      driver.sendNow();
    });
  });
};
/** Deletes the open file. */
async function deleteFile(page: Page) {
  await button(page, "File menu").click();
  await page.getByRole("menuitem", { name: "Delete file" }).click();
  await page
    .getByRole("dialog", { name: "Move to Trash?" })
    .getByRole("button", { name: "Move to Trash" })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}
/** A Mac with a folder "Novel", and an iPhone that got it. */
async function two(mac: Page, browser: Browser, extra = {}) {
  const both = await apart(mac, browser, extra);
  await syncUntil(both.iPhone, has(both.iPhone, "Dawn came."));
  return both;
}
/** The two before anything came. `own`: what is written on the iPhone first. */
async function apart(
  mac: Page,
  browser: Browser,
  extra = {},
  own?: (iPhone: Page) => Promise<void>,
) {
  const { w } = await invited(mac, await site());
  await signInLater(mac, w);
  const code = await keysCall(mac, "make");
  await reload(mac);
  await importNovel(mac, extra);
  await waitForSave(mac);
  await sendAll(mac);
  const iPhone = await another(browser, w);
  if (own) {
    await reload(iPhone);
    await own(iPhone);
  }
  await keysCall(iPhone, "open", code);
  await reload(iPhone);
  return { w, iPhone };
}
async function openFile(page: Page, title: string) {
  if (!(await button(page, title).isVisible()))
    await folderName(page, "Novel").click();
  await button(page, title).click();
}

test("all the writing comes to a second device, and what is written on one shows in the open file of the other, with the caret where it was", async ({
  page: mac,
  browser,
}) => {
  test.slow();
  const { iPhone } = await two(mac, browser);
  await openFile(iPhone, "Beginning");
  await expect(writing(iPhone)).toHaveText("It was a dark night.");
  await iPhone.evaluate(() => ((window as any).sameLoad = true));
  await writing(iPhone).click();
  await iPhone.keyboard.press(keys.documentEnd);
  for (let i = 0; i < " night.".length; i++)
    await iPhone.keyboard.press("ArrowLeft");
  await openFile(mac, "Beginning");
  await writing(mac).click();
  await mac.keyboard.press(keys.documentStart);
  await mac.keyboard.insertText("Once more: ");
  await sendAll(mac);
  await syncUntil(iPhone, has(iPhone, "Once more:"));
  await expect(writing(iPhone)).toHaveText("Once more: It was a dark night.");
  // Typed on at the same words. Undo takes back only what was typed.
  await iPhone.keyboard.insertText(" and cold");
  const both = "Once more: It was a dark and cold night.";
  await expect(writing(iPhone)).toHaveText(both);
  await iPhone.keyboard.press("ControlOrMeta+z");
  await iPhone.keyboard.press("ControlOrMeta+z");
  await expect(writing(iPhone)).toHaveText("Once more: It was a dark night.");
  await iPhone.keyboard.insertText(" and cold");
  await sendAll(iPhone);
  await syncUntil(mac, has(mac, "dark and cold"));
  await expect(writing(mac)).toHaveText(both);
  for (const page of [mac, iPhone])
    await expect(status(page)).toHaveText("Saved");
  expect(await iPhone.evaluate(() => (window as any).sameLoad)).toBe(true);
  await iPhone.context().close();
});

test("the text doesn't change under someone who types; both texts stay, with their names", async ({
  page: mac,
  browser,
}) => {
  test.slow();
  const { iPhone } = await two(mac, browser);
  await openFile(mac, "Beginning");
  await openFile(iPhone, "Beginning");
  await writing(iPhone).fill("Mine, from the iPhone.");
  await waitForSave(iPhone);
  await writing(mac).fill("Mine, from the Mac.");
  await sendAll(mac);
  for (let i = 0; i < 8; i++) {
    await writing(iPhone).press(keys.documentEnd);
    await iPhone.keyboard.insertText(` ${i}`);
    await online(iPhone);
    await iPhone.waitForTimeout(500);
    await expect(writing(iPhone)).toHaveText(/^Mine, from the iPhone\./);
  }
  const kept = async (page: Page) => {
    const { docs } = await savedWorkspace(page);
    const { revisions } = docs.find((x: any) => x.title === "Beginning");
    return revisions
      .filter((v: any) => v.name)
      .map((v: any) => [v.name, v.description, v.markdown.trim()])
      .sort((a: any, b: any) => (a[2] < b[2] ? -1 : 1));
  };
  await syncUntil(iPhone, async () => (await kept(iPhone)).length === 2);
  // In the tests both run in the same browser on the same computer.
  const [theirs, mine] = await kept(iPhone);
  expect(theirs[2]).toBe("Mine, from the Mac.");
  expect(mine[2]).toMatch(/^Mine, from the iPhone\./);
  for (const one of [theirs, mine]) {
    expect(one[0]).toMatch(/^From \w+$/);
    expect(one[1]).toBe("Changed on both devices");
  }
  await sendAll(iPhone);
  await syncUntil(mac, async () => (await kept(mac)).length === 2);
  expect(await kept(mac)).toEqual(await kept(iPhone));
  await expect(writing(mac)).toHaveText((await writing(iPhone).textContent())!);
  await iPhone.context().close();
});

test("another tab shows what came in, and goes on writing on it", async ({
  page: mac,
  browser,
}) => {
  test.slow();
  const { w, iPhone } = await two(mac, browser);
  await openFile(iPhone, "Beginning");
  await waitForSave(iPhone);
  const other = await iPhone.context().newPage();
  await reach(other, w as Site);
  await other.goto("/");
  await expect(writing(other)).toHaveText("It was a dark night.");
  await openFile(mac, "Beginning");
  await writing(mac).fill("It was a bright day.");
  await sendAll(mac);
  await syncUntil(other, has(other, "bright day"));
  for (const page of [iPhone, other])
    await expect(writing(page)).toHaveText("It was a bright day.");
  await writing(other).press(keys.documentEnd);
  await other.keyboard.insertText(" Then it rained.");
  await expect(writing(iPhone)).toHaveText(/Then it rained\.$/);
  await sendAll(other);
  await syncUntil(mac, has(mac, "Then it rained."));
  await expect(writing(mac)).toHaveText("It was a bright day. Then it rained.");
  await iPhone.context().close();
});

test("the page is closed before what came in is stored, and opened again without a network: another window goes on saving", async ({
  page: mac,
  browser,
}) => {
  test.slow();
  const { w, iPhone } = await two(mac, browser);
  await openFile(iPhone, "Beginning");
  await waitForSave(iPhone);
  await openFile(mac, "Beginning");
  await writing(mac).fill("It was a bright day.");
  await sendAll(mac);
  // The notes expect it, and neither the writing nor more notes are stored.
  await iPhone.evaluate(() => {
    const { put } = IDBObjectStore.prototype;
    const its = window as any;
    IDBObjectStore.prototype.put = function (...args) {
      const isWriting = this.transaction.db.name === "keyval-store";
      its.isClosed ||= isWriting;
      if (its.isClosed) throw new DOMException("Closed.", "AbortError");
      return put.apply(this, args);
    };
  });
  await syncUntil(iPhone, () =>
    iPhone.evaluate(() => !!(window as any).isClosed),
  );
  // The other window makes no rounds of its own.
  const other = await iPhone.context().newPage();
  await reach(other, w as Site);
  await other.addInitScript(() => {
    // On the prototype: WebKit forgets what is set on `navigator.locks`.
    LockManager.prototype.request = (async (_name: any, _how: any, run: any) =>
      run(null)) as any;
  });
  for (const page of [iPhone, other])
    await page.route("**/api/**", (route) => route.abort());
  await other.goto("/");
  await expect(writing(other)).toHaveText("It was a dark night.");
  await waitForSave(other);
  const saveId = () =>
    other.evaluate(async () => {
      const path = "/src/historyStorage.ts";
      const { SAVE_ID_KEY } = await import(/* @vite-ignore */ path);
      return new Promise<unknown>((done) => {
        const opening = indexedDB.open("keyval-store");
        opening.onsuccess = () => {
          const { result: db } = opening;
          const got = db
            .transaction("keyval")
            .objectStore("keyval")
            .get(SAVE_ID_KEY);
          got.onsuccess = () => (db.close(), done(JSON.stringify(got.result)));
        };
      });
    });
  const before = await saveId();
  await reload(iPhone);
  await expect.poll(saveId, { timeout: 20_000 }).not.toBe(before);
  // Longer than a window without the focus waits before it takes over.
  await other.waitForTimeout(4000);
  await button(other, "File menu").click();
  await other.getByRole("menuitem", { name: "Rename" }).click();
  const dialog = other.getByRole("dialog");
  await dialog.getByRole("textbox").first().fill("Renamed");
  await other.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await waitForSave(other);
  await writing(other).press(keys.documentEnd);
  await other.keyboard.insertText(" A whole page.");
  await waitForSave(other);
  await reload(other);
  await expect(writing(other)).toHaveText("It was a dark night. A whole page.");
  await expect(button(other, "Renamed")).toBeVisible();
  await iPhone.context().close();
});

test("what finds no room as it comes in leaves the page as it was, and no “Not saved”", async ({
  page: mac,
  browser,
}) => {
  test.slow();
  const { iPhone } = await two(mac, browser);
  await openFile(iPhone, "Beginning");
  await waitForSave(iPhone);
  await openFile(mac, "Beginning");
  await writing(mac).fill("It was a bright day.");
  await sendAll(mac);
  await iPhone.evaluate(() => {
    const { put } = IDBObjectStore.prototype;
    (window as any).refused = 0;
    (window as any).room = () => (IDBObjectStore.prototype.put = put);
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === "keyval-store") {
        (window as any).refused++;
        throw new DOMException("Full.", "QuotaExceededError");
      }
      return put.apply(this, args);
    };
  });
  await syncUntil(iPhone, () =>
    iPhone.evaluate(() => (window as any).refused > 0),
  );
  // The save is tried once more before that.
  await ends(iPhone, "no-room");
  await expect(writing(iPhone)).toHaveText("It was a dark night.");
  await expect(status(iPhone)).toHaveText("Saved");
  await expect(iPhone.getByRole("alert")).toHaveCount(0);
  await iPhone.evaluate(() => (window as any).room());
  // The writer goes on, and it is saved.
  await writing(iPhone).press(keys.documentEnd);
  await iPhone.keyboard.insertText(" It rained.");
  await waitForSave(iPhone);
  await expect(status(iPhone)).toHaveText("Saved");
  expect(await texts(iPhone)).toContain("It was a dark night. It rained.");
  await iPhone.context().close();
});

test("closed between saving what came in and noting it, it goes on at the next opening, with nothing twice", async ({
  page: mac,
  browser,
}) => {
  test.slow();
  const { iPhone } = await two(mac, browser);
  await openFile(iPhone, "Beginning");
  await writing(iPhone).fill("Mine, from the iPhone.");
  await waitForSave(iPhone);
  await openFile(mac, "Beginning");
  await writing(mac).fill("Mine, from the Mac.");
  await sendAll(mac);
  await iPhone.evaluate(() => {
    const { put } = IDBObjectStore.prototype;
    const its = window as any;
    its.saved = its.refused = 0;
    IDBObjectStore.prototype.put = function (...args) {
      const { name } = this.transaction.db;
      if (name === "keyval-store") its.saved++;
      else if (its.saved && name === "faden-sync") {
        its.refused++;
        throw new DOMException("Closed.", "AbortError");
      }
      return put.apply(this, args);
    };
  });
  await syncUntil(iPhone, () =>
    iPhone.evaluate(() => (window as any).refused > 0),
  );
  expect(await texts(iPhone)).not.toContain("Mine, from the iPhone.");
  await reload(iPhone);
  await sendAll(iPhone);
  const revisions = async (page: Page) =>
    (await savedWorkspace(page)).docs
      .find((x: any) => x.title === "Beginning")
      .revisions.filter((v: any) => v.name)
      .map((v: any) => v.markdown.trim())
      .sort();
  const both = ["Mine, from the Mac.", "Mine, from the iPhone."];
  await syncUntil(mac, async () => (await revisions(mac)).length === 2);
  for (const page of [mac, iPhone]) expect(await revisions(page)).toEqual(both);
  // Each has a file of its own that nobody has written in: it stays there.
  const written = async (page: Page) =>
    (await texts(page)).filter((x) => x && !x.startsWith("Faden is")).sort();
  expect(await written(mac)).toEqual(await written(iPhone));
  await iPhone.context().close();
});

test("the page stays where it was scrolled to as text comes in below", async ({
  page: mac,
  browser,
}) => {
  test.slow();
  const lines = Array.from({ length: 80 }, (_, i) => `Paragraph ${i}.`);
  const long = { "Long.md": lines.join("\n\n") };
  const { iPhone } = await two(mac, browser, long);
  await openFile(iPhone, "Long");
  await writing(iPhone).getByText("Paragraph 5.", { exact: true }).click();
  const scroller = iPhone.locator(".document-scroll");
  await scroller.evaluate((el) => el.scrollTo({ top: 700 }));
  const top = () => scroller.evaluate((el) => el.scrollTop);
  await expect.poll(top).toBe(700);
  await openFile(mac, "Long");
  await writing(mac).press(keys.documentEnd);
  await mac.keyboard.insertText(" The end.");
  await sendAll(mac);
  await syncUntil(iPhone, has(iPhone, "The end."));
  await expect(writing(iPhone)).toContainText("The end.");
  await iPhone.waitForTimeout(300);
  expect(await top()).toBe(700);
  await iPhone.context().close();
});

test("a version whose name another device cleared stays in every tab, also as one that didn't sync goes on writing", async ({
  page: mac,
  browser,
}) => {
  test.slow();
  const { w, iPhone } = await two(mac, browser);
  await openFile(iPhone, "Beginning");
  await waitForSave(iPhone);
  const other = await iPhone.context().newPage();
  await reach(other, w as Site);
  await other.goto("/");
  await expect(writing(other)).toHaveText("It was a dark night.");
  await openFile(mac, "Beginning");
  const history = mac.getByRole("dialog", { name: "Version history" });
  await viewButton(mac, "Version history");
  // Older than automatic versions are kept.
  await mac.evaluate(() => {
    const { now } = Date;
    Date.now = () => now() - 40 * 24 * 60 * 60_000;
    (window as any).today = () => (Date.now = now);
  });
  await history.getByRole("button", { name: "Save version" }).click();
  const title = mac.getByRole("textbox", { name: "Version title" });
  await title.fill("Draft");
  await title.press("Enter");
  await expect(history.getByRole("button", { name: /^Draft/ })).toBeVisible();
  await mac.evaluate(() => (window as any).today());
  await sendAll(mac);
  const versions = async (page: Page) =>
    (await savedWorkspace(page)).docs
      .find((x: any) => x.title === "Beginning")
      .revisions?.map((v: any) => [v.name, v.markdown.trim()]);
  const draft = ["Draft", "It was a dark night."];
  await expect.poll(() => versions(mac)).toEqual([draft]);
  await syncUntil(iPhone, async () => !!(await versions(iPhone))?.length);
  expect(await versions(iPhone)).toEqual([draft]);
  // No button clears a name yet: it goes from what the Mac has stored.
  await mac.evaluate(
    () =>
      new Promise<void>((done, failed) => {
        const opened = indexedDB.open("keyval-store");
        opened.onsuccess = () => {
          const tx = opened.result.transaction("keyval", "readwrite");
          tx.oncomplete = () => (opened.result.close(), done());
          tx.onabort = () => failed(tx.error);
          tx.objectStore("keyval").openCursor().onsuccess = (event) => {
            const at = (event.target as IDBRequest<IDBCursorWithValue>).result;
            if (!at) return;
            const text = JSON.stringify(at.value) ?? "";
            const without = text.replaceAll(/"name":"Draft",?/g, "");
            if (without !== text)
              at.update(JSON.parse(without.replaceAll(",}", "}")));
            at.continue();
          };
        };
      }),
  );
  await reload(mac);
  const cleared = [undefined, "It was a dark night."];
  await expect.poll(() => versions(mac)).toEqual([cleared]);
  await writing(mac).fill("It was a bright day.");
  await sendAll(mac);
  await syncUntil(iPhone, has(iPhone, "bright day"));
  await expect(writing(other)).toHaveText("It was a bright day.");
  // Later, typing makes a version of the text before, and thins out the old.
  await other.evaluate(() => {
    const { now } = Date;
    Date.now = () => now() + 30 * 60_000;
  });
  await writing(other).fill("It was noon.");
  await waitForSave(other);
  const all = await versions(other);
  expect(all).toContainEqual([undefined, "It was a bright day."]);
  expect(all).toContainEqual(cleared);
  // The one that comes in with the Mac's text has the same words.
  expect(all).toHaveLength(3);
  await iPhone.context().close();
});

test("the open file, deleted on another device, stays on the page and is in Trash; “Keep it” brings it back on both", async ({
  page: mac,
  browser,
}) => {
  test.slow();
  const { iPhone } = await two(mac, browser);
  await openFile(iPhone, "Beginning");
  await writing(iPhone).click();
  await iPhone.keyboard.press(keys.documentEnd);
  await openFile(mac, "Beginning");
  await deleteFile(mac);
  await sendAll(mac);
  const trash = (page: Page) => page.getByRole("button", { name: /^Trash/ });
  await syncUntil(iPhone, () => trash(iPhone).isVisible());
  // In the tests both run in the same browser on the same computer.
  await expect(
    iPhone.getByText(
      /^This file was deleted on your [\w ]+\. It’s in Trash for 30 days\.$/,
    ),
  ).toBeVisible();
  await expect(writing(iPhone)).toHaveText("It was a dark night.");
  await expect(button(iPhone, "Beginning")).toHaveCount(0);
  expect(await texts(iPhone)).not.toContain("It was a dark night.");
  await expect(status(iPhone)).toHaveText("Saved");

  await button(iPhone, "Keep it").click();
  await expect(button(iPhone, "Beginning")).toBeVisible();
  await expect(trash(iPhone)).toHaveCount(0);
  await expect(writing(iPhone)).toBeFocused();
  await iPhone.keyboard.insertText(" It rained.");
  await sendAll(iPhone);
  await syncUntil(mac, has(mac, "It was a dark night. It rained."));
  await expect(button(mac, "Beginning")).toBeVisible();
  await iPhone.context().close();
});

test("the save fails as a file deleted elsewhere goes and somebody types; after the next round and a save that works, it is in Trash", async ({
  page: mac,
  browser,
}) => {
  test.slow();
  const { iPhone } = await two(mac, browser);
  await openFile(iPhone, "Middle");
  await sendAll(iPhone);
  await openFile(mac, "Beginning");
  await deleteFile(mac);
  await sendAll(mac);
  await writing(iPhone).press(keys.documentEnd);
  await iPhone.evaluate(() => {
    const { put } = IDBObjectStore.prototype;
    const its = window as any;
    its.refused = 0;
    its.works = () => (IDBObjectStore.prototype.put = put);
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name !== "keyval-store")
        return put.apply(this, args);
      if (!its.refused++) document.execCommand("insertText", false, " Typed.");
      throw new DOMException("Not now.", "UnknownError");
    };
  });
  await syncUntil(iPhone, () =>
    iPhone.evaluate(() => (window as any).refused > 0),
  );
  await expect(status(iPhone)).toHaveText("Not saved");
  const trashed = () =>
    iPhone.evaluate(async () => {
      const path = "/src/platform/trash.ts";
      const { storedInTrash } = await import(/* @vite-ignore */ path);
      return (await storedInTrash()).flatMap(
        (one: any) => one.doc?.markdown.trim() ?? [],
      );
    });
  await expect.poll(trashed).toEqual(["It was a dark night."]);
  await iPhone.evaluate(() => (window as any).works());
  await online(iPhone);
  await ends(iPhone, "busy");
  expect(await trashed()).toEqual(["It was a dark night."]);
  await iPhone.keyboard.insertText(" On.");
  await expect(status(iPhone)).toHaveText("Saved");
  await reload(iPhone);
  expect(await texts(iPhone)).not.toContain("It was a dark night.");
  expect(await trashed()).toEqual(["It was a dark night."]);
  await iPhone.context().close();
});

test("an old backup is restored: sync is off in every tab, and newer text stays on the other device; not restored if sync can't be switched off", async ({
  page: mac,
  browser,
}) => {
  test.slow();
  const { w, iPhone } = await two(mac, browser);
  const backup = await savedWorkspace(iPhone);
  await openFile(mac, "Beginning");
  await writing(mac).fill("A month of work.");
  await sendAll(mac);
  await syncUntil(iPhone, has(iPhone, "A month of work."));
  await sendAll(iPhone);
  const other = await iPhone.context().newPage();
  await reach(other, w as Site);
  await other.goto("/");
  await expect(writing(other)).toBeVisible();

  const restore = () =>
    iPhone.locator('input[accept=".json"]').setInputFiles({
      name: "backup.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(backup)),
    });
  await iPhone.evaluate(() => {
    const remove = IDBObjectStore.prototype.delete;
    (window as any).works = () => (IDBObjectStore.prototype.delete = remove);
    IDBObjectStore.prototype.delete = function (key) {
      if (this.transaction.db.name === "faden-sync")
        throw new DOMException("Not now.", "UnknownError");
      return remove.call(this, key);
    };
  });
  await restore();
  await expect(iPhone.getByRole("alert")).toContainText(
    "The backup wasn’t restored because Faden couldn’t switch off sync first.",
  );
  expect(await texts(iPhone)).toContain("A month of work.");
  await sendAll(iPhone);

  await iPhone.evaluate(() => (window as any).works());
  await restore();
  const undo = button(iPhone, "Undo restore");
  await expect(undo).toBeVisible();
  await syncUntil(iPhone, has(iPhone, "It was a dark night."));
  for (const page of [iPhone, other]) {
    await online(page);
    await ends(page, "off");
  }
  await online(mac);
  await ends(mac, "done");
  expect(await texts(mac)).toContain("A month of work.");
  expect(await texts(mac)).not.toContain("It was a dark night.");

  await pressRead(iPhone, "Sync is off on this device", "Leave it off");
  await undo.click();
  await syncUntil(iPhone, has(iPhone, "A month of work."));
  await ends(iPhone, "off");
  // Once it is on again, it has nothing in common with the server.
  await switchOn(iPhone);
  await ends(iPhone, "join");
  await iPhone.context().close();
});

test("both devices have writing: nothing changes before the writer agrees, then both have all of it, in every tab, with a safety copy from before", async ({
  page: mac,
  browser,
}) => {
  test.slow();
  const { w, iPhone } = await apart(mac, browser, {}, async (iPhone) => {
    await writing(iPhone).fill("Only on the iPhone.");
    await waitForSave(iPhone);
    await importNovel(iPhone, { "Beginning.md": "Another beginning.\n" });
    await waitForSave(iPhone);
  });
  await ends(iPhone, "join");
  const before = (await texts(iPhone)).sort();
  const other = await iPhone.context().newPage();
  await reach(other, w as Site);
  await other.goto("/");
  await expect(writing(other)).toBeVisible();
  await ends(other, "join");
  expect((await texts(iPhone)).sort()).toEqual(before);
  await sendAll(mac);
  expect(await texts(mac)).not.toContain("Only on the iPhone.");

  await iPhone.evaluate(async () => {
    const part = (path: string) => import(/* @vite-ignore */ path);
    const { readStore } = await part("/src/platform/account/store.ts");
    const { set } = (await readStore()).session;
    const { newRestoreCopyId } = await part("/src/platform/storage.ts");
    const notes = await part("/src/platform/sync/notes.ts");
    await notes.answerJoin(set, newRestoreCopyId());
  });
  await syncUntil(iPhone, has(iPhone, "It was a dark night."));
  await sendAll(iPhone);
  await syncUntil(mac, has(mac, "Only on the iPhone."));
  await syncUntil(mac, has(mac, "Another beginning."));
  // Each has a file of its own that nobody has written in: it stays there.
  const written = async (page: Page) =>
    (await texts(page)).filter((x) => x && !x.startsWith("Faden is")).sort();
  const all = await written(iPhone);
  expect(await written(mac)).toEqual(all);
  for (const text of before.filter((x) => x && !x.startsWith("Faden is")))
    expect(all).toContain(text);
  // Of two files with one name, one gives way once both have been on a device.
  const names = async (page: Page): Promise<string[]> =>
    (await savedWorkspace(page)).docs.map((doc: any) => doc.title).sort();
  for (const page of [mac, iPhone])
    await syncUntil(page, async () =>
      (await names(page)).join().includes("Beginning,Beginning 2"),
    );
  // Of a folder with one name on both, there is one, with the files of both.
  for (const page of [mac, iPhone, other]) {
    await expect(folderName(page, "Novel")).toHaveCount(1);
    const folder = button(page, "Novel");
    if ((await folder.getAttribute("aria-expanded")) !== "true")
      await folder.click();
    await expect(button(page, "Beginning 2")).toBeVisible();
    await expect(button(page, "Beginning")).toHaveCount(1);
  }

  const copies = await iPhone.evaluate(async () => {
    const path = "/src/platform/storage.ts";
    const storage = await import(/* @vite-ignore */ path);
    const listed = await storage.listRestoreCopies();
    return Promise.all(listed.map((x: any) => storage.readRestoreCopy(x.id)));
  });
  expect(copies).toHaveLength(1);
  expect(
    copies[0].workspace.docs.map((x: any) => x.markdown.trim()).sort(),
  ).toEqual(before);
  await iPhone.keyboard.press("ControlOrMeta+,");
  await iPhone.getByRole("tab", { name: "Storage and backup" }).click();
  await expect(iPhone.locator(`[data-row="Safety copies"]`)).toBeVisible();
  await iPhone.context().close();
});

test("a restore in a tab where accounts are off switches sync off too, and doesn't happen if that takes too long", async ({
  page,
}) => {
  test.slow();
  const { w } = await invited(page, await site());
  await signInLater(page, w);
  await keysCall(page, "make");
  await reload(page);
  await writing(page).fill("A month of work.");
  await waitForSave(page);
  await sendAll(page);
  const backup = await savedWorkspace(page);
  backup.docs[0].markdown = "Old.";
  delete backup.docs[0].content;
  const restore = async (isSlow: boolean) => {
    const other = await page.context().newPage();
    if (isSlow) await other.route(/\/sync\/notes\.ts/, () => {});
    await other.goto("/?flags=-accounts");
    await expect(writing(other)).toHaveText("A month of work.");
    await other.locator('input[accept=".json"]').setInputFiles({
      name: "backup.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(backup)),
    });
    return other;
  };
  const slow = await restore(true);
  await expect(slow.getByRole("alert")).toContainText(
    "Faden couldn’t switch off sync first.",
    { timeout: 15_000 },
  );
  await expect(writing(slow)).toHaveText("A month of work.");
  await slow.close();
  await sendAll(page);

  const other = await restore(false);
  await expect(writing(other)).toHaveText("Old.");
  await online(page);
  await ends(page, "off");
});

// ---- How long it takes ----

/** Faden goes to the background on `page`, or comes back. */
const show = (page: Page, visible: boolean) =>
  page.evaluate((visible) => {
    const state = visible ? "visible" : "hidden";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => state,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);

test("what is written comes to the other page by itself within seconds, also if Faden is left right after the last word", async ({
  page: mac,
  browser,
}) => {
  test.slow();
  const { w, iPhone } = await two(mac, browser);
  await openFile(mac, "Beginning");
  await openFile(iPhone, "Beginning");
  await sendAll(mac);
  await sendAll(iPhone);
  const write = async (text: string) => {
    await writing(mac).press(keys.documentEnd);
    await mac.keyboard.insertText(text);
  };
  // 10 seconds after the last save, and at most 10 until it is asked for. A busy
  // machine takes longer for all of it.
  const soon = { timeout: 30_000 };
  await write(" Soon there.");
  await expect(writing(iPhone)).toContainText("Soon there.", soon);

  // Put away at once: it is sent before anybody comes back to it.
  const sent = async () =>
    (await w.rows("item")).map((row: any) => row.version).join();
  const before = await sent();
  await write(" Last word.");
  await show(mac, false);
  await expect.poll(sent, { timeout: 15_000 }).not.toBe(before);
  await expect(writing(iPhone)).toContainText("Last word.", soon);

  // And what was written meanwhile is there as soon as somebody looks.
  await writing(iPhone).press(keys.documentEnd);
  await iPhone.keyboard.insertText(" From the iPhone.");
  await waitForSave(iPhone);
  const since = await sent();
  await show(iPhone, false);
  await expect.poll(sent, { timeout: 15_000 }).not.toBe(since);
  await show(mac, true);
  await expect(writing(mac)).toContainText("From the iPhone.", soon);
  await iPhone.context().close();
});
