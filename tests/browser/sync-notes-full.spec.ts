import { test, expect } from "./test";

// The writing and sync's notes share the room the browser gives. Here the
// writing has filled it, for real: tests/browser/sync-notes.spec.ts has the
// rest. In a file of its own, as the browser is started with less room.

// Firefox can be told how much there is, in kB.
const firefoxUserPrefs = {
  "dom.quotaManager.temporaryStorage.fixedLimit": 100_000,
};
test.use({ launchOptions: { firefoxUserPrefs } });
test("the writing filled it: the texts of sends still go", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "firefox", "Only there it can be made small.");
  await page.goto("/");
  const did = await page.evaluate(async () => {
    const path = "/src/platform/sync/notes.ts";
    const sync = await import(/* @vite-ignore */ path);
    const [set, account] = ["51".repeat(16), "a1".repeat(16)];
    const random = (length: number) => {
      let text = "";
      while (text.length < length) text += crypto.randomUUID();
      return text;
    };
    await sync.switchSending(set, account, true);
    const from = await sync.openNotes(set);
    const one = { rev: 0, title: "", updated: "", editedOn: "", comments: [] };
    const markdown = random(10_000_000);
    from.progress.sent.set("a", [{ ...one, sends: [], print: "p", markdown }]);
    await sync.saveNotes(from, from);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("keyval-store");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    let count = 0;
    const save = (length: number) =>
      new Promise<string>((resolve) => {
        try {
          const tx = db.transaction("keyval", "readwrite");
          tx.objectStore("keyval").put(random(length), `test ${count++}`);
          tx.oncomplete = () => resolve("saved");
          tx.onabort = () => resolve(String(tx.error?.name));
        } catch (error) {
          resolve((error as Error).name);
        }
      });
    // Not tried again before room is made: the second try would do.
    let full = "saved";
    while (full === "saved" && count < 400) full = await save(500_000);
    const freed = await sync.freeTexts();
    // Firefox needs a try or two before it saves again.
    const again = [];
    for (let i = 0; i < 3; i++) again.push(await save(100_000));
    return { full, freed, again: again.at(-1) };
  });
  expect(did.full).toBe("QuotaExceededError");
  expect(did.freed).toBe(true);
  expect(did.again).toBe("saved");
});
