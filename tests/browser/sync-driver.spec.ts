import {
  invited,
  open,
  reach,
  signIn,
  signInLater,
  type Site,
} from "./accounts";
import { site } from "../locked-files-site.js";
import { savedWorkspace, storedEntries, waitForSave } from "./helpers";
import { test, expect, type Page } from "./test";

// The app sending by itself (src/platform/sync/driver.ts), with the server's
// own code answering. It goes on by itself once the keys are ready. When it sends is in tests/sync-driver.test.js, and what in
// tests/sync-sending.test.js.
test.use({ flags: "accounts" });

/** What the running app has loaded, or would. */
const part = <T>(
  page: Page,
  path: string,
  run: (part: any, given: any) => T,
  given?: unknown,
) =>
  page.evaluate(
    async ([path, run, given]) => {
      const part = await import(/* @vite-ignore */ path as string);
      return (0, eval)(`(${run})`)(part, given);
    },
    [path, String(run), given] as const,
  ) as Promise<Awaited<T>>;
const NOTES = "/src/platform/sync/notes.ts";
/** ADA is signed in, with keys the server has. */
async function ready(page: Page) {
  // With a bucket for the locked files.
  const { w, asked } = await invited(page, await site());
  await signInLater(page, w);
  const made = await part(page, "/src/platform/account/keys.ts", async (keys) =>
    (await keys.newRecoveryKey()).save(),
  );
  expect(made.keys).toBe("ready");
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  const kept = await part(page, "/src/platform/account/store.ts", (store) =>
    store.readStore().then((kept: any) => kept.session),
  );
  const { set, account } = kept as { set: string; account: string };
  const switchTo = (on: boolean, tab = page) =>
    part(
      tab,
      NOTES,
      (n, [set, account, on]) => n.switchSending(set, account, on),
      [set, account, on],
    );
  return { w, asked, switchTo };
}
const databases = (page: Page) =>
  page.evaluate(async () =>
    (await indexedDB.databases()).map(({ name }) => name),
  );
/** How the last round ended. */
const ended = (page: Page) =>
  expect.poll(() =>
    part(page, "/src/platform/sync/driver.ts", (d) => d.sending()?.is.is),
  );
/** The texts of the files on the server, opened with the account's key. */
const there = (page: Page) =>
  page.evaluate(async () => {
    const part = (path: string) => import(/* @vite-ignore */ path);
    const { connection } = await part("/src/platform/account/connection.ts");
    const { askChanges, fetchItem } = await part(
      "/src/platform/sync/requests.ts",
    );
    const { openUnit } = await part("/src/core/sync/items.ts");
    const { connection: by } = await connection();
    const texts = [];
    const { changes } = await askChanges(by, 0, 0);
    for (const { id } of changes) {
      const unit = await openUnit(by.key, id, await fetchItem(by, id, 0));
      if (unit.kind === "file") texts.push(unit.file.markdown.trim());
    }
    by.end();
    return texts.sort();
  });
const requests = (w: Site) => w.rows("item").then((rows: any[]) => rows.length);

test("nobody signed in: nothing of sync loads, is stored or asked", async ({
  page,
}) => {
  const { asked } = await invited(page);
  const loaded: string[] = [];
  page.on("request", (r) => loaded.push(new URL(r.url()).pathname));
  await open(page);
  await page.locator(".tiptap").fill("Only here.");
  await waitForSave(page);
  expect(loaded.filter((path) => /\/sync\/(?!here)/.test(path))).toEqual([]);
  expect(await databases(page)).not.toContain("faden-sync");
  expect(asked).toEqual([]);
});

test("switched off by the writer, nothing is asked of sync, also once they signed in again", async ({
  page,
}) => {
  const { w, asked, switchTo } = await ready(page);
  await ended(page).toBe("done");
  await switchTo(false);
  await ended(page).toBe("off");
  asked.length = 0;
  await page.locator(".tiptap").fill("Only here.");
  await waitForSave(page);
  await page.reload();
  await ended(page).toBe("off");
  await part(page, "/src/platform/account/account.ts", (a) => a.signOut());
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  // Another code may be asked for after a minute.
  w.now += 61_000;
  await signIn(page, w);
  await page.reload();
  await ended(page).toBe("needed");
  expect(asked.filter((path) => path.startsWith("/api/sync"))).toEqual([]);
  // Also with other keys.
  await part(
    page,
    NOTES,
    async (n, account) => n.startSending("52".repeat(16), account),
    (await part(page, "/src/platform/account/store.ts", (store) =>
      store.readStore().then((kept: any) => kept.session.account),
    )) as string,
  );
  const about = await part(page, NOTES, (n) => n.openAbout("52".repeat(16)));
  expect(about).toBe("nothing");
});

test("once the keys are ready, what is written is sent by itself, and the writing stays as it is", async ({
  page,
}) => {
  await ready(page);
  await ended(page).toBe("done");
  await page.locator(".tiptap").fill("It was night.");
  await waitForSave(page);
  const before = JSON.stringify(await storedEntries(page));
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => there(page)).toContain("It was night.");
  expect(JSON.stringify(await storedEntries(page))).toBe(before);
  // Opened again: only what is new goes.
  await page.locator(".tiptap").fill("It was day.");
  await waitForSave(page);
  await page.reload();
  await ended(page).toBe("done");
  const now = await there(page);
  expect(now).toContain("It was day.");
  expect(now).not.toContain("It was night.");
});

test("deleted for good: where somebody signed in a trace without words stays", async ({
  page,
}) => {
  const trashed = () =>
    part(page, "/src/platform/trash.ts", async (t) => {
      const all = await t.storedInTrash();
      return all.filter((one: unknown) => typeof one === "object");
    }) as Promise<object[]>;
  /** Deletes the open file, and then for good. */
  const deleteOpen = async () => {
    const id = (await savedWorkspace(page)).activeId;
    await part(
      page,
      "/src/platform/trash.ts",
      async (t, doc) => {
        await t.trash.keep({ version: 1, id: "t", deletedAt: Date.now(), doc });
        await t.removeForGood("t");
      },
      (await savedWorkspace(page)).docs.find((doc: any) => doc.id === id),
    );
  };
  await open(page);
  await page.locator(".tiptap").fill("It was night.");
  await waitForSave(page);
  // Nobody signed in here: nothing is left.
  await deleteOpen();
  expect(await trashed()).toEqual([]);
  await ready(page);
  await ended(page).toBe("done");
  await deleteOpen();
  const left = await trashed();
  expect(left.map((one) => Object.keys(one).sort())).toEqual([
    ["deletedAt", "gone", "id", "version"],
  ]);
  expect(JSON.stringify(left)).not.toContain("night");
  // Once the server knows, only a trace goes: not a file with its id.
  const forget = () =>
    part(page, "/src/platform/trash.ts", async (t) => {
      const path = "/src/core/trashTrace.ts";
      const { isTrace } = await import(/* @vite-ignore */ path);
      await t.removeOnly("t", isTrace);
    });
  await forget();
  expect(await trashed()).toEqual([]);
  await part(
    page,
    "/src/platform/trash.ts",
    (t, doc) =>
      t.trash.keep({ version: 1, id: "t", deletedAt: Date.now(), doc }),
    (await savedWorkspace(page)).docs[0],
  );
  await forget();
  expect(await trashed()).toHaveLength(1);
  // One whose time is over goes, but not a file that took its place just then.
  const kept = await part(page, "/src/platform/trash.ts", async (t) => {
    // Beside when the trash was last looked at.
    const all = async () =>
      (await t.storedInTrash()).filter((one: any) => one.id);
    const [now] = await all();
    await t.trash.keep({ ...now, deletedAt: Date.now() - 40 * 86_400_000 });
    t.leaveTraces(async () => {
      await t.trash.keep(now);
      return null;
    });
    await t.emptyExpired();
    t.leaveTraces(async () => null);
    const left = (await all()).length;
    await t.trash.keep({ ...now, deletedAt: Date.now() - 40 * 86_400_000 });
    await t.emptyExpired();
    const none = (await all()).length;
    await t.trash.keep(now);
    return [left, none];
  });
  expect(kept).toEqual([1, 0]);
  // Copies come together or not at all, and what was there stays.
  const copies = await part(page, "/src/platform/trash.ts", async (t) => {
    const [{ doc }] = await t.storedInTrash();
    const copy = (id: string, more = {}) => ({
      ...{ version: 1, id, deletedAt: Date.now(), doc },
      ...more,
    });
    const ids = async () =>
      (await t.storedInTrash()).flatMap((one: any) => one.id ?? []);
    const spoiled = [copy("t"), copy("u"), copy("v", { no: () => {} })];
    const failed = await t.keepAll(spoiled).then(
      () => false,
      () => true,
    );
    const before = await ids();
    return [
      failed,
      before,
      await t.keepAll([copy("t"), copy("u")]),
      await ids(),
    ];
  });
  expect(copies).toEqual([true, ["t"], ["u"], ["t", "u"]]);
});

test("deleted for good as Trash has no room: the server is told, too", async ({
  page,
}) => {
  await ready(page);
  await page.locator(".tiptap").fill("It was night.");
  await waitForSave(page);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => there(page)).toContain("It was night.");
  // A trace is much smaller than a file.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === "faden-trash" && args[0]?.doc)
        throw new DOMException("Full.", "QuotaExceededError");
      return put.apply(this, args);
    };
  });
  const { docs, activeId } = await savedWorkspace(page);
  const { title } = docs.find((doc: any) => doc.id === activeId);
  const show = page.getByRole("button", { name: "Show files", exact: true });
  const actions = page.getByRole("button", { name: `File actions: ${title}` });
  await expect(actions.or(show).first()).toBeVisible();
  if (!(await actions.isVisible())) await show.click();
  await actions.click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Move to Trash" }).click();
  await page.getByRole("button", { name: "Delete for good" }).click();
  await expect
    .poll(() =>
      part(page, "/src/platform/trash.ts", async (t) =>
        (await t.storedInTrash()).flatMap((one: any) => one.gone?.id ?? []),
      ),
    )
    .toEqual([activeId]);
  expect((await savedWorkspace(page)).docs.map((d: any) => d.id)).not.toContain(
    activeId,
  );
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => there(page)).not.toContain("It was night.");
});

test("switched off in another tab, this one stops", async ({
  page,
  context,
}) => {
  const { w, asked, switchTo } = await ready(page);
  await ended(page).toBe("done");
  const other = await context.newPage();
  await reach(other, w);
  await open(other);
  await switchTo(false, other);
  await other.close();
  // Or the other tab was just finding out the same.
  await ended(page).toMatch(/^(off|elsewhere)$/);
  const before = asked.length;
  await page.locator(".tiptap").fill("Not to be sent.");
  await waitForSave(page);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForTimeout(500);
  const since = asked.slice(before);
  expect(since.filter((path) => path.includes("/sync"))).toEqual([]);
  expect(await there(page)).not.toContain("Not to be sent.");
});

test("two tabs: what is written in either arrives, with no other device found", async ({
  page,
  context,
}) => {
  const { w } = await ready(page);
  await ended(page).toBe("done");
  const other = await context.newPage();
  await reach(other, w);
  await open(other);
  await other.locator(".tiptap").fill("From the other tab.");
  await waitForSave(other);
  await other.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => there(page)).toContain("From the other tab.");
  await other.close();
  await expect(page.locator(".tiptap")).toHaveText("From the other tab.");
  await page.locator(".tiptap").fill("And from this one.");
  await waitForSave(page);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => there(page)).toContain("And from this one.");
  await ended(page).toBe("done");
});

test("signed out, the notes stay, and a save without room frees their texts", async ({
  page,
}) => {
  await ready(page);
  await ended(page).toBe("done");
  await part(page, NOTES, async (n) => {
    const { connection } = await import(
      /* @vite-ignore */ "/src/platform/account/connection.ts" as string
    );
    const { connection: by } = await connection();
    const from = await n.openNotes(by.set);
    by.end();
    const [file] = from.progress.files.values();
    from.progress.sent.set("x", [{ ...file, print: "p", markdown: "Sent." }]);
    await n.saveNotes(from, from);
  });
  await part(page, "/src/platform/account/account.ts", (a) => a.signOut());
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  const texts = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const open = indexedDB.open("faden-sync");
          open.onsuccess = () => {
            const names = open.result
              .transaction("notes")
              .objectStore("notes")
              .getAllKeys();
            names.onsuccess = () => {
              open.result.close();
              resolve(
                names.result.filter((n) => /\.text\./.test(String(n))).length,
              );
            };
          };
        }),
    );
  expect(await texts()).toBe(1);
  // Loaded without a sign-in, as there are notes.
  await expect
    .poll(() =>
      page.evaluate(() =>
        performance
          .getEntriesByType("resource")
          .some(({ name }) => name.includes("/platform/sync/driver.ts")),
      ),
    )
    .toBe(true);
  await page.waitForTimeout(300);
  // Two saves fail for lack of room, as in Firefox, where the first one after
  // a full disk does too.
  await page.evaluate(() => {
    let refuses = 2;
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === "keyval-store" && refuses) {
        refuses--;
        throw new DOMException("Full.", "QuotaExceededError");
      }
      return put.apply(this, args);
    };
  });
  await page.locator(".tiptap").fill("There was room after all.");
  await expect
    .poll(async () => JSON.stringify(await savedWorkspace(page)))
    .toContain("There was room after all.");
  expect(await texts()).toBe(0);
  // A browser that never says what is stored doesn't hold up a save: it fails,
  // and says so.
  await page.evaluate(() => {
    IDBFactory.prototype.databases = () => new Promise(() => {});
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === "keyval-store")
        throw new DOMException("Full.", "QuotaExceededError");
      return put.apply(this, args);
    };
  });
  await page.locator(".tiptap").fill("No room any more.");
  await expect(
    page.getByText("This browser has no more room for Faden").first(),
  ).toBeVisible({ timeout: 10_000 });
});

test("no version is thinned out before the notes have said which stay whole", async ({
  page,
}) => {
  /** Whether a version of last year without a name would stay. */
  const stays = () =>
    part(page, "/src/history.ts", (history) => {
      const old = { id: "old", markdown: "Old.", at: "2020-01-01T10:00:00Z" };
      return history.pruneRevisions([old]).length === 1;
    });
  // Without a sign-in and notes, also not for a moment.
  await page.addInitScript(() => {
    // On the prototype: WebKit may make `indexedDB` anew.
    const { databases } = IDBFactory.prototype;
    IDBFactory.prototype.databases = async function () {
      const all = await databases.call(this);
      (window as any).asked = true;
      return all;
    };
  });
  await open(page);
  expect(await page.evaluate(() => (window as any).asked)).toBe(true);
  expect(await stays()).toBe(false);
  await ready(page);
  await ended(page).toBe("done");
  await expect.poll(stays).toBe(false);
  let go = () => {};
  const held = new Promise<void>((resolve) => (go = resolve));
  await page.route(/\/platform\/sync\/driver\.ts/, async (route) => {
    await held;
    // The page that asked may be gone by then.
    await route.continue().catch(() => {});
  });
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  expect(await stays()).toBe(true);
  // Signed out, the notes are still there.
  await page.evaluate(() => localStorage.removeItem("faden.account"));
  await part(page, NOTES, (n) => n.openAbout("51".repeat(16)));
  await page.reload();
  await expect(page.locator(".tiptap")).toBeVisible();
  expect(await stays()).toBe(true);
  go();
  await expect.poll(stays).toBe(false);
});

test.describe("where accounts are hidden", () => {
  test.use({ flags: "-invited" });
  test("nothing of it loads, and versions are thinned out as ever", async ({
    page,
  }) => {
    const loaded: string[] = [];
    page.on("request", (r) => loaded.push(new URL(r.url()).pathname));
    await page.addInitScript(() => localStorage.setItem("faden.account", "1"));
    await open(page);
    expect(loaded.filter((x) => /\/sync\/|ui\/account\//.test(x))).toEqual([]);
    const kept = await part(page, "/src/history.ts", (history) => {
      const old = { id: "old", markdown: "Old.", at: "2020-01-01T10:00:00Z" };
      return history.pruneRevisions([old]).length;
    });
    expect(kept).toBe(0);
  });

  // Where the browser can't tell whether sync has notes, or never says so.
  for (const says of ["can't", "doesn't"])
    test(`a browser that ${says} say: a file deleted for good leaves a trace where somebody signed in, and only there`, async ({
      page,
    }) => {
      await page.addInitScript((says) => {
        // On the prototype: WebKit may make `indexedDB` anew.
        Object.defineProperty(IDBFactory.prototype, "databases", {
          value: says === "doesn't" ? () => new Promise(() => {}) : undefined,
        });
      }, says);
      await open(page);
      await page.locator(".tiptap").fill("Words.");
      await waitForSave(page);
      const left = async () =>
        part(
          page,
          "/src/platform/trash.ts",
          async (t, doc) => {
            const one = { version: 1, id: "t", deletedAt: Date.now(), doc };
            await t.trash.keep(one);
            await t.removeForGood("t");
            const all = await t.storedInTrash();
            return all.filter((one: any) => one.id === "t").length;
          },
          (await savedWorkspace(page)).docs[0],
        );
      expect(await left()).toBe(0);
      await page.evaluate(() => localStorage.setItem("faden.account", "1"));
      await page.reload();
      await expect(page.locator(".tiptap")).toBeVisible();
      expect(await left()).toBe(1);
    });
});
