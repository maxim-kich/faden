import { test, expect, type Page } from "./test";
import { storedEntries } from "./helpers";

// What a device keeps of an account (src/platform/account/store.ts), in each
// browser's own database. Nothing in the app uses it yet, so it is loaded into
// the running app beside the writing. Its rules are in
// tests/account-kept.test.js.
const TOKEN = "71".repeat(32);
const SET = "51".repeat(16);

// Without the app's own accounts, which would come with a sign-in.
test.use({ flags: "-invited" });
test.beforeEach(({ page }) => page.goto("/"));

/** Loads the store and the rules, as `account` on the page. */
const load = (page: Page) =>
  page.evaluate(async () => {
    const part = (path: string) => import(/* @vite-ignore */ path);
    (window as any).account = {
      ...(await part("/src/core/account/kept.ts")),
      ...(await part("/src/platform/account/store.ts")),
    };
  });
/** Signs in with `token`: what is kept then, or why not. */
const signIn = (page: Page, token = TOKEN) =>
  page.evaluate((token) => {
    const { change, signedIn } = (window as any).account;
    const [account, device] = ["a1".repeat(16), "d1".repeat(16)];
    const email = "writer@example.org";
    return change(signedIn(null, { account, device, token, email }));
  }, token);
const addKeys = (page: Page) =>
  page.evaluate(
    ([token, set]) => {
      const { change, firstKeys } = (window as any).account;
      const [key, locked] = [new Uint8Array(32), new Uint8Array(97)];
      return change(firstKeys(token, set, key, locked)).then(
        (kept: unknown) => typeof kept,
      );
    },
    [TOKEN, SET] as const,
  );
/** The token kept and the names of the keys; or why it can't be read. */
const kept = (page: Page) =>
  page.evaluate(async () => {
    const all = await (window as any).account.readStore();
    return typeof all === "string"
      ? all
      : [all.session?.token ?? null, [...all.keys.keys()]];
  });
const mark = (page: Page) =>
  page.evaluate(() => localStorage.getItem("faden.account"));
const databases = (page: Page) =>
  page.evaluate(async () =>
    (await indexedDB.databases()).map(({ name }) => name),
  );

/** All of the writing as stored, byte for byte. */
const writing = async (page: Page) => JSON.stringify(await storedEntries(page));

test("the writing stays byte for byte the same, and nothing is made before", async ({
  page,
}) => {
  const text = page.locator(".ProseMirror");
  await text.fill("What I wrote.");
  await expect.poll(() => writing(page)).toContain("What I wrote.");
  await page.reload();
  await expect(text).toHaveText("What I wrote.");
  expect(await databases(page)).not.toContain("faden-account");
  const before = await writing(page);
  const others = (await databases(page)).sort();

  await load(page);
  await signIn(page);
  expect(await addKeys(page)).toBe("object");
  expect(await writing(page)).toBe(before);

  await page.reload();
  await load(page);
  expect(await kept(page)).toEqual([TOKEN, [SET]]);
  expect(await mark(page)).toBe("1");
  expect(await writing(page)).toBe(before);

  const token = await page.evaluate(
    async () => (await (window as any).account.forgetAll()).token,
  );
  expect(token, "for the server").toBe(TOKEN);
  expect(await kept(page)).toEqual([null, []]);
  expect(await mark(page)).toBeNull();
  expect(await writing(page)).toBe(before);
  expect((await databases(page)).sort()).toEqual(
    [...others, "faden-account"].sort(),
  );
  await expect(text).toHaveText("What I wrote.");
});

test("of two tabs at once only one signs in, and each hears of the other", async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  await other.goto("/");
  for (const tab of [page, other]) {
    await load(tab);
    await tab.evaluate(() => {
      (window as any).heard = 0;
      (window as any).account.onKeptChange(() => (window as any).heard++);
    });
  }
  const second = "72".repeat(32);
  const results = await Promise.all([signIn(page), signIn(other, second)]);
  expect(results.filter((result) => result === "changed")).toHaveLength(1);
  const token = results[0] === "changed" ? second : TOKEN;
  for (const tab of [page, other]) {
    await expect.poll(() => tab.evaluate(() => (window as any).heard)).toBe(1);
    expect(await kept(tab)).toEqual([token, []]);
  }
});

test("where other tabs can't be told, what was stored still counts", async ({
  page,
}) => {
  await load(page);
  await page.evaluate(() => {
    window.BroadcastChannel = class {
      constructor() {
        throw new DOMException("No.", "SecurityError");
      }
    } as any;
    (window as any).heard = 0;
    (window as any).account.onKeptChange(() => (window as any).heard++);
  });
  expect(await signIn(page)).toMatchObject({ session: { token: TOKEN } });
  expect(await kept(page)).toEqual([TOKEN, []]);
  await page.evaluate(() => (window as any).account.forgetAll());
  expect(await kept(page)).toEqual([null, []]);
  expect(await page.evaluate(() => (window as any).heard)).toBe(2);
});

test("an open tab isn't in the way of another that deletes the database", async ({
  page,
  context,
}) => {
  await load(page);
  await signIn(page);
  const other = await context.newPage();
  await other.goto("/");
  const deleted = await other.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.deleteDatabase("faden-account");
        request.onsuccess = () => resolve("deleted");
        request.onblocked = () => resolve("blocked");
      }),
  );
  expect(deleted).toBe("deleted");
  // And it goes on.
  expect(await kept(page)).toEqual([null, []]);
  await signIn(page);
  expect(await kept(page)).toEqual([TOKEN, []]);
});

test("what a newer Faden wrote is left alone until the writer forgets it", async ({
  page,
}) => {
  await load(page);
  await signIn(page);
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open("faden-account");
        open.onsuccess = () => {
          const tx = open.result.transaction("kept", "readwrite");
          tx.objectStore("kept").put({ format: 2 }, "session");
          tx.oncomplete = resolve;
          tx.onabort = reject;
        };
      }),
  );
  expect(await signIn(page)).toBe("newer");
  expect(await kept(page)).toBe("newer");
  await page.evaluate(() => (window as any).account.forgetAll());
  expect(await kept(page)).toEqual([null, []]);
});

test("a browser that refuses to store it says so, and keeps what there was", async ({
  page,
}) => {
  await load(page);
  await signIn(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === "faden-account")
        throw new DOMException("Full.", "QuotaExceededError");
      return put.apply(this, args);
    };
  });
  const failed = await addKeys(page).catch((error) => String(error));
  expect(failed).toContain("Full.");
  expect(await kept(page)).toEqual([TOKEN, []]);
});

test("the mark for the start follows the database, which counts", async ({
  page,
}) => {
  await load(page);
  await signIn(page);
  // Lost, or left over: put right as the store is read.
  await page.evaluate(() => localStorage.removeItem("faden.account"));
  await kept(page);
  expect(await mark(page)).toBe("1");
  // Refused: signing out and in works all the same.
  await page.evaluate(() => {
    const refuse = () => {
      throw new DOMException("No.", "SecurityError");
    };
    Storage.prototype.setItem = refuse;
    Storage.prototype.removeItem = refuse;
  });
  await page.evaluate(() => (window as any).account.forgetAll());
  expect(await kept(page)).toEqual([null, []]);
  await signIn(page);
  expect(await kept(page)).toEqual([TOKEN, []]);
});

test("without its database nobody is signed in, and the app opens", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name, ...args) {
      if (name === "faden-account")
        throw new DOMException("No.", "UnknownError");
      return open.call(this, name, ...args);
    };
  });
  await page.reload();
  await expect(page.locator(".ProseMirror")).toBeVisible();
  await load(page);
  expect(await signIn(page).catch((error) => String(error))).toContain("No.");
});

test("a database that can't be changed, or not even opened, is deleted to forget it", async ({
  page,
}) => {
  const text = page.locator(".ProseMirror");
  await text.fill("What I wrote.");
  await expect.poll(() => writing(page)).toContain("What I wrote.");
  await page.reload();
  await expect(text).toHaveText("What I wrote.");
  const before = await writing(page);
  await load(page);
  await signIn(page);
  const forget = () =>
    page.evaluate(async () => (window as any).account.forgetAll());
  await page.evaluate(() => {
    const clear = IDBObjectStore.prototype.clear;
    IDBObjectStore.prototype.clear = function () {
      IDBObjectStore.prototype.clear = clear;
      throw new DOMException("No.", "UnknownError");
    };
  });
  expect(await forget()).toEqual({ token: TOKEN, sure: true, kept: false });
  expect(await databases(page)).not.toContain("faden-account");
  expect(await kept(page)).toEqual([null, []]);

  await signIn(page);
  await page.reload();
  await load(page);
  await page.evaluate(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name, ...args) {
      if (name !== "faden-account") return open.call(this, name, ...args);
      IDBFactory.prototype.open = open;
      throw new DOMException("No.", "UnknownError");
    };
  });
  expect(await forget()).toEqual({ token: null, sure: false, kept: false });
  expect(await databases(page)).not.toContain("faden-account");
  expect(await mark(page)).toBeNull();
  expect(await writing(page)).toBe(before);
});

/** Nothing in the account's database can be taken away, only all of it. */
const cantClear = (page: Page) =>
  page.evaluate(() => {
    IDBObjectStore.prototype.clear = () => {
      throw new DOMException("No.", "UnknownError");
    };
  });

test("forgetting one account never takes another's keys, also where it fails", async ({
  page,
}) => {
  await load(page);
  await signIn(page);
  await addKeys(page);
  const forget = (account: string) =>
    page.evaluate(
      (account) =>
        (window as any).account.forgetAll(account).then(
          ({ kept }: { kept: boolean }) => kept,
          () => "failed",
        ),
      account,
    );
  expect(await forget("b2".repeat(16))).toBe(true);
  await cantClear(page);
  expect(await forget("b2".repeat(16))).toBe(true);
  expect(await forget("a1".repeat(16))).toBe("failed");
  expect(await kept(page)).toEqual([TOKEN, [SET]]);
  expect(await mark(page)).toBe("1");
});

test("another sign-in is here, and the browser fails: nothing is deleted", async ({
  page,
}) => {
  await load(page);
  await signIn(page);
  await addKeys(page);
  const left = await page.evaluate(() => {
    const own = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...given) {
      const asked = own.apply(this, given);
      const { mode } = this.transaction;
      // After the store has looked at it.
      if (mode === "readwrite")
        queueMicrotask(() =>
          asked.addEventListener("success", () => asked.transaction!.abort()),
        );
      return asked;
    };
    const device = "e1".repeat(16);
    return (window as any).account.forgetAll(undefined, { device });
  });
  expect(left.kept).toBe(true);
  expect(await kept(page)).toEqual([TOKEN, [SET]]);
  expect(await databases(page)).toContain("faden-account");
});

test("another tab holds the database that is deleted: gone at once, and a second time doesn't hang", async ({
  page,
  context,
}) => {
  await load(page);
  await signIn(page);
  const other = await context.newPage();
  await other.goto("/");
  await other.evaluate(() =>
    new Promise((done) => {
      const opening = indexedDB.open("faden-account");
      opening.onsuccess = () => done(((window as any).held = opening.result));
    }).then(() => null),
  );
  await cantClear(page);
  const forget = () =>
    page.evaluate(
      () =>
        new Promise((waits) => {
          const { forgetAll } = (window as any).account;
          const done = forgetAll(undefined, { waits });
          ((window as any).done ??= []).push(done);
        }),
    );
  expect(await forget()).toEqual({ token: TOKEN, sure: true });
  expect(await mark(page)).toBeNull();
  expect(await forget()).toEqual({ token: null, sure: false });
  expect(await signIn(page).catch((error) => String(error))).toContain(
    "Being deleted.",
  );
  await other.close();
  await page.evaluate(() => Promise.all((window as any).done));
  expect(await kept(page)).toEqual([null, []]);
  await signIn(page);
  expect(await kept(page)).toEqual([TOKEN, []]);
});
