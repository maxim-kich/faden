// /api/sync on Cloudflare (cloudflare/sync/): deleting items, what the hourly
// run clears up, and deleting an account with its files.
import assert from "node:assert/strict";
import test from "node:test";
import { cleanUp, MUCH } from "../cloudflare/sync/clean-up.js";
import { erase, SQL as ERASE } from "../cloudflare/sync/erase.js";
import { SQL } from "../cloudflare/sync/statements.js";
import { ADA, DAY, HOUR } from "./account-site.js";
import { id, KEY, LOCKED, site, some } from "./locked-files-site.js";

const FILE = id(1);
const LIMIT = 100_000_000;
const equal = assert.deepEqual;
const word = ([status, body]) => [status, body.error];
const row = async (w, item) =>
  (await w.sql("SELECT * FROM item WHERE id = ?1", item))[0];
const run = (w) => cleanUp(w.env, w.now);
const fileNames = (w) => [...w.files.keys()].filter((n) => n !== "site");

/** A file with `count` versions, their ids from 101 on. */
async function start(count = 3, more) {
  const w = await site(more);
  const mac = await w.start();
  await mac.save(FILE, 0, some(3000));
  const versions = Array.from({ length: count }, (_, n) => id(101 + n));
  for (const version of versions) await mac.save(version, 0, some(2000));
  return { w, mac, versions };
}

// ---- Deleting ----

test("deleting a file: it stays as a locked deletion, and its versions stay for now", async () => {
  const { w, mac, versions } = await start();
  const eve = await w.start("eve@example.com");
  await eve.save(versions[0], 0);
  const [status, said] = await mac.delete(FILE, 1, [
    ...versions,
    versions[0],
    id(999),
  ]);
  equal([status, said], [200, { version: 2, used: 7000, limit: LIMIT }]);
  const kept = await row(w, FILE);
  equal(
    [kept.state, kept.size, kept.locked, kept.clear_at],
    ["deleted", 0, LOCKED, w.now + 30 * DAY],
  );
  equal((await mac.get(FILE)).body, new Uint8Array(150).fill(10));
  equal((await w.rows("old_copy")).length, 1);
  equal(
    await w.sql("SELECT account_id, id, file FROM item WHERE file IS NOT NULL"),
    versions.map((version) => ({
      account_id: mac.account,
      id: version,
      file: FILE,
    })),
  );
  // 16 for what was new, 8 for the deletion, 2 for each id once. Eve's: 4.
  equal((await w.rows("site"))[0].sync_rows, 16 + 8 + 8 + 4);
  await w.holds();
  // Sent again after a lost answer, it is told what is there.
  const [, again] = await mac.delete(FILE, 1);
  equal(
    [again.error, again.item.state, again.item.locked],
    ["newer", "deleted", LOCKED],
  );
});

test("a deletion goes through in a full account, and one of something unknown is kept too", async () => {
  const { w, mac } = await start(0);
  equal((await mac.delete(id(5), 3))[0], 200);
  equal((await row(w, id(5))).version, 4);
  await w.sql("UPDATE account SET used = ?1", LIMIT + 5000);
  equal((await mac.delete(FILE, 1))[1].used, LIMIT + 3000);
  equal(word(await mac.delete(id(6), 0)), [413, "full"]);
});

test("what isn't as described is refused, and the size of it too", async () => {
  const { w, mac } = await start(1);
  const before = await w.kept();
  const bad = [400, "bad-request"];
  for (const more of [
    { base: "1" },
    { base: -1 },
    { base: 1.5 },
    { version: 1 },
    { version: 2 ** 32 },
    { version: null },
    { key: KEY.toUpperCase() },
    { locked: "0a".repeat(28) },
    { locked: "0a".repeat(4097) },
    { locked: `${LOCKED}a` },
    { locked: undefined },
    { versions: undefined },
    { versions: "x" },
    { versions: [FILE] },
    { versions: ["x"] },
    { versions: [1] },
    { versions: Array.from({ length: 1001 }, (_, n) => id(n + 100)) },
  ])
    equal(
      word(await mac.delete(FILE, 1, [], more)),
      bad,
      JSON.stringify(more).slice(0, 60),
    );
  for (const body of ["", "[]", "null", `{"a":"${"x".repeat(65_536)}"}`])
    equal(word(await mac.post(`/items/${FILE}/delete`, body)), bad);
  for (const versions of [[], [FILE], undefined])
    equal(word(await mac.name(FILE, versions)), bad);
  equal(word(await mac.read(`/items/${FILE}/delete`)), [405, "wrong-method"]);
  equal(await w.kept(), before);
  // The most of everything.
  const most = Array.from({ length: 1000 }, (_, n) => id(n + 100));
  equal(
    (await mac.delete(FILE, 1, most, { locked: "0a".repeat(4096) }))[0],
    200,
  );
});

test("naming the versions of a file, before or after it is deleted", async () => {
  const { w, mac, versions } = await start();
  const named = async () =>
    (await w.sql("SELECT id FROM item WHERE file = ?1", FILE)).map((r) => r.id);
  equal(await mac.name(FILE, versions.slice(0, 2)), [200, {}]);
  equal(await named(), versions.slice(0, 2));
  // Nothing is left to note. It costs the same: 2 and 2 for each id.
  const before = await w.kept();
  equal(await mac.name(FILE, [...versions.slice(0, 2), id(999)]), [200, {}]);
  const after = await w.kept();
  equal(after.item, before.item);
  equal(after.account[0].rows_until - before.account[0].rows_until, 8 * 1250);
  equal(after.site[0].sync_rows - before.site[0].sync_rows, 8);
  await mac.delete(FILE, 1, [versions[2]]);
  equal(await named(), versions);
  // One that is saved again is wanted again.
  await mac.save(versions[1], 1);
  equal(await named(), [versions[0], versions[2]]);
  await w.holds();
});

test("naming what isn't there uses up the allowance like anything else", async () => {
  const { w, mac } = await start(0);
  const none = Array.from({ length: 1000 }, (_, n) => id(n + 5000));
  const answers = [];
  for (let n = 0; n < 20; n++) answers.push((await mac.name(FILE, none))[0]);
  // 40,000 rows at once, 2,002 each time.
  equal(answers, [...Array(19).fill(200), 429]);
  // Then the ids aren't even looked for.
  const { db } = w;
  w.env.ACCOUNTS = {
    ...db,
    batch: (statements) => {
      assert.ok(!statements.some(({ sql }) => sql === SQL.name));
      return db.batch(statements);
    },
  };
  equal(word(await mac.name(FILE, none)), [429, "later"]);
});

test("naming and deleting ask the same as saving, at the moment of writing", async () => {
  const today = (w) => Math.floor(w.now / DAY);
  const cases = {
    set: ["UPDATE account SET key_set = 'x'", 409, "other-set"],
    proof: ["UPDATE account SET proof_hash = 'x'", 403, "proof"],
    session: ["DELETE FROM session", 401, "signed-out"],
    restored: ["UPDATE site SET restored = 1", 503, "not-available"],
    rows: [
      (w) => `UPDATE account SET rows_until = ${w.now + 5e7}`,
      429,
      "later",
    ],
    site: [
      (w) => `UPDATE site SET sync_day = ${today(w)}, sync_rows = 59999`,
      429,
      "today",
    ],
  };
  for (const [name, [sql, status, said]] of Object.entries(cases))
    for (const ask of ["name", "delete"]) {
      const { w, mac, versions } = await start(1);
      const { db } = w;
      let before;
      // It happens after the first look and before the statement that decides.
      w.env.ACCOUNTS = {
        ...db,
        async batch(statements) {
          if (!before && statements[0].sql.includes("SET act = ?2")) {
            await w.sql(typeof sql === "string" ? sql : sql(w));
            before = await w.kept();
          }
          return db.batch(statements);
        },
      };
      const answer =
        ask === "name"
          ? await mac.name(FILE, versions)
          : await mac.delete(FILE, 1, versions);
      equal(word(answer), [status, said], `${ask}: ${name}`);
      equal(await w.kept(), before);
    }
});

// ---- The hourly run ----

test("30 days after a file was deleted its versions are emptied, and their files go 8 days later", async () => {
  const { w, mac, versions } = await start();
  await mac.delete(FILE, 1, versions);
  const before = await w.kept();
  w.now += 30 * DAY;
  await run(w);
  // The file's own old copy is gone by then. The rest only just after.
  const { item, account } = await w.kept();
  equal([item, account], [before.item, before.account]);
  equal(fileNames(w).length, 3);
  w.now += 1;
  await run(w);
  const [, list] = await mac.changes(5);
  equal(
    list.changes.map((c) => [c.id, c.version, c.state, c.size, c.seq]),
    versions.map((version, n) => [version, 1, "emptied", 0, 6 + n]),
  );
  equal([list.used, (await row(w, FILE)).clear_at], [4000, null]);
  equal(fileNames(w).length, 3);
  await w.holds();
  // Again: nothing is due any more.
  const after = await w.kept();
  await run(w);
  equal(await w.kept(), after);
  w.now += 8 * DAY;
  await run(w);
  equal(fileNames(w).length, 3);
  w.now += 1;
  await run(w);
  equal([fileNames(w).length, (await w.rows("old_copy")).length], [0, 0]);
  // A version that is sent again after all is there again.
  equal((await mac.save(versions[0], 1))[0], 200);
  await w.holds();
});

test("a file that came back keeps its versions, until it is deleted again", async () => {
  const { w, mac, versions } = await start();
  await mac.delete(FILE, 1, versions.slice(0, 2));
  w.now += 29 * DAY;
  await mac.save(FILE, 2);
  w.now += 10 * DAY;
  await run(w);
  equal((await row(w, versions[0])).state, "there");
  // What was named the first time still counts.
  await mac.delete(FILE, 3);
  w.now += 30 * DAY + 1;
  await run(w);
  equal(await Promise.all(versions.map(async (v) => (await row(w, v)).state)), [
    "emptied",
    "emptied",
    "there",
  ]);
  await w.holds();
});

test("a file with more than 1,000 versions is cleared in one run, and stops at the day's end", async () => {
  const { w, mac } = await start(0);
  const many = Array.from({ length: 1100 }, (_, n) => id(1000 + n));
  for (const version of many) await mac.save(version, 0, some(29));
  equal((await mac.name(FILE, many.slice(1000)))[0], 200);
  equal((await mac.delete(FILE, 1, many.slice(0, 1000)))[0], 200);
  w.now += 30 * DAY + 1;
  const states = async () =>
    (await w.sql("SELECT COUNT(*) AS n FROM item WHERE state = 'emptied'"))[0]
      .n;
  const day = Math.floor(w.now / DAY);
  await w.sql("UPDATE site SET sync_day = ?1, sync_rows = 72000", day);
  await run(w);
  equal(await states(), 500);
  equal((await w.rows("site"))[0].sync_rows, 75_000);
  await w.sql("UPDATE site SET sync_rows = 0");
  await run(w);
  equal(await states(), 1100);
  equal((await row(w, FILE)).clear_at, null);
  await w.holds();
});

test("clearing a file reads its versions, not all items of the account", async () => {
  const { w } = await start(0);
  for (const name of ["clear", "keepCleared", "empty", "cleared", "clearNone"])
    for (const { detail } of await w.sql(`EXPLAIN QUERY PLAN ${SQL[name]}`))
      assert.doesNotMatch(detail, /item.*\(account_id=\?\)|SCAN (item|v|f)\b/);
});

test("many deleted files without versions don't hold up another account's", async () => {
  const { w, mac, versions } = await start(1);
  const eve = await w.start("eve@example.com");
  await w.sql(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1500)
      INSERT INTO item (account_id, id, version, seq, state, key, save, size, changed_at, clear_at)
      SELECT ?1, 'n' || i, 1, i, 'deleted', 'k', 's', 0, 0, i FROM n`,
    eve.account,
  );
  await w.sql(
    "UPDATE account SET used = 1500000, seq = 1500 WHERE id = ?1",
    eve.account,
  );
  await mac.delete(FILE, 1, versions);
  w.now += 30 * DAY + 1;
  const left = async () =>
    (await w.sql("SELECT COUNT(*) AS n FROM item WHERE clear_at > 0"))[0].n;
  await run(w);
  // 1,000 at once, and 20 one by one.
  equal(await left(), 1501 - 1020);
  equal((await w.rows("site"))[0].sync_rows, 2000);
  await run(w);
  equal([await left(), (await row(w, versions[0])).state], [0, "emptied"]);
  equal((await w.rows("site"))[0].sync_rows, 2000 + 480 * 2 + 6);
  // At the day's end they wait.
  await mac.save(id(60), 0);
  await mac.delete(id(60), 1);
  w.now += 30 * DAY + 1;
  const day = Math.floor(w.now / DAY);
  await w.sql("UPDATE site SET sync_day = ?1, sync_rows = 73001", day);
  await run(w);
  equal(await left(), 1);
  await w.holds();
});

test("a file whose versions can't be cleared doesn't hold up the next", async () => {
  const { w, mac, versions } = await start(2);
  await mac.save(id(2), 0);
  await mac.delete(FILE, 1, [versions[0]]);
  w.now += 1000;
  await mac.delete(id(2), 1, [versions[1]]);
  w.now += 30 * DAY + 1;
  const { db } = w;
  let first = true;
  w.env.ACCOUNTS = {
    ...db,
    async batch(statements) {
      if (statements[0].sql === SQL.clear && first) {
        first = false;
        throw new Error("no answer");
      }
      return db.batch(statements);
    },
  };
  await assert.rejects(run(w), /no answer/);
  equal(
    [(await row(w, versions[0])).state, (await row(w, versions[1])).state],
    ["there", "emptied"],
  );
});

test("replaced files go after 8 days, but never one that a row names", async () => {
  const { w, mac } = await start(0);
  await mac.save(FILE, 1, some(40));
  await mac.save(FILE, 2, some(50));
  w.now += 8 * DAY;
  await run(w);
  equal(fileNames(w).length, 3);
  // As a restored database could have it: the note, and the row as well.
  const { save } = await row(w, FILE);
  await w.sql(
    "INSERT INTO old_copy VALUES (?1, ?2, ?3, 0)",
    mac.account,
    FILE,
    save,
  );
  w.now += 1;
  await run(w);
  equal(fileNames(w), [`files/${mac.account}/${FILE}/${save}`]);
  equal((await w.rows("old_copy")).length, 0);
  // The bucket fails: the notes stay, for the next run.
  await mac.save(FILE, 3);
  w.now += 9 * DAY;
  const { delete: remove } = w.env.FILES;
  w.env.FILES.delete = async () => {
    throw new Error("no answer");
  };
  await assert.rejects(run(w), /no answer/);
  equal((await w.rows("old_copy")).length, 1);
  w.env.FILES.delete = remove;
  await run(w);
  equal((await w.rows("old_copy")).length, 0);
});

test("a file no row names is noted after a day and goes 8 days later; one of an unknown account stays", async () => {
  const { w, mac } = await start(1);
  const lost = `files/${mac.account}/${FILE}/${"0".repeat(32)}`;
  const strange = `files/${"f".repeat(32)}/${FILE}/${"0".repeat(32)}`;
  await w.env.FILES.put(lost, "x");
  await w.env.FILES.put(strange, "x");
  w.now += DAY;
  await run(w);
  equal(await w.rows("old_copy"), []);
  w.now += 1;
  await run(w);
  equal(
    (await w.rows("old_copy")).map((r) => [r.id, r.since]),
    [[FILE, w.now]],
  );
  await run(w);
  equal((await w.rows("old_copy")).length, 1);
  w.now += 8 * DAY + 1;
  await run(w);
  assert.ok(!w.files.has(lost));
  assert.ok(w.files.has(strange));
  equal(fileNames(w).length, 3);
  await w.holds();
});

test("the round through the bucket goes on where it was, page by page", async () => {
  const { w, mac } = await start(0);
  for (let n = 0; n < 1500; n++)
    await w.env.FILES.put(
      `files/${mac.account}/${id(n)}/${"0".repeat(32)}`,
      "xy",
    );
  w.now += DAY + 1;
  await run(w);
  const noted = async () => (await w.rows("old_copy")).length;
  const round = async () => {
    const [{ sweep, sweep_bytes }] = await w.rows("site");
    return [sweep !== null, sweep_bytes];
  };
  // Among the first thousand is the file that has a row.
  equal(await noted(), 999);
  equal(await round(), [true, 999 * 2 + 3000]);
  await run(w);
  equal(await noted(), 1500);
  equal(await round(), [false, 1500 * 2 + 3000]);
  equal((await w.rows("site"))[0].sync_rows, 1500 * 4);
  await run(w);
  equal(await round(), [true, 999 * 2 + 3000]);
});

test("one part that fails doesn't stop the others", async () => {
  const { w, mac, versions } = await start(1);
  await mac.delete(FILE, 1, versions);
  w.now += 31 * DAY;
  w.env.FILES.delete = async () => {
    throw new Error("no answer");
  };
  await assert.rejects(run(w), /no answer/);
  equal((await row(w, versions[0])).state, "emptied");
  assert.ok((await w.rows("site"))[0].sweep_bytes > 0);
});

test("the run does nothing while closed, or if database and bucket don't belong together", async () => {
  const { w, mac, versions } = await start(1);
  await mac.delete(FILE, 1, versions);
  w.now += 60 * DAY;
  const before = await w.kept();
  w.env.ACCOUNTS_CLOSED = "1";
  await run(w);
  delete w.env.ACCOUNTS_CLOSED;
  await w.env.FILES.put("site", '{"site":"live","restored":1}');
  await run(w);
  await w.env.FILES.put("site", '{"site":"staging","restored":0}');
  w.now += HOUR;
  await run(w);
  const { FILES } = w.env;
  delete w.env.FILES;
  await run(w);
  w.env.FILES = FILES;
  equal(await w.kept(), before);
});

// ---- Deleting an account ----

const deleteAccount = (w, { token, account }) =>
  w.ask("POST", "/delete", { account }, { token });
const markOf = (w, { account }) => {
  const mark = w.files.get(`deleted/${account}`);
  return mark && JSON.parse(Buffer.from(mark.bytes));
};

test("deleting an account takes all its files, and its mark stays for a month", async () => {
  const { w, mac } = await start();
  const eve = await w.start("eve@example.com");
  await eve.save(FILE, 0);
  await mac.save(FILE, 1);
  equal((await deleteAccount(w, mac))[0], 204);
  await w.sent();
  equal(markOf(w, mac), { at: w.now, done: true });
  equal(
    fileNames(w).filter((n) => n.startsWith(`files/${mac.account}/`)),
    [],
  );
  for (const table of ["item", "old_copy"])
    equal(
      (await w.rows(table)).filter((r) => r.account_id === mac.account),
      [],
    );
  equal(await w.rows("gone"), [{ account_id: mac.account, at: w.now }]);
  equal((await eve.get(FILE)).status, 200);

  // An upload that comes late is found, for a month.
  w.now += DAY;
  await run(w);
  assert.ok(markOf(w, mac));
  const late = `files/${mac.account}/${FILE}/${"0".repeat(32)}`;
  await w.env.FILES.put(late, "x");
  w.now += 30 * DAY;
  await run(w);
  assert.ok(!w.files.has(late));
  assert.ok(markOf(w, mac));
  w.now += 1;
  await run(w);
  equal([markOf(w, mac), await w.rows("gone")], [undefined, []]);
  await w.holds();
});

test("two deletions at once: the second one's mark doesn't stay as not done", async () => {
  const { w, mac } = await start(1);
  const phone = await w.add(mac);
  const { FILES } = w.env;
  let late;
  w.env.FILES = {
    ...FILES,
    async put(name, text) {
      if (!name.startsWith("deleted/") || late) return FILES.put(name, text);
      // All of the other deletion comes before this mark.
      late = true;
      equal((await deleteAccount(w, phone))[0], 204);
      await w.sent();
      return FILES.put(name, text);
    },
  };
  equal((await deleteAccount(w, mac))[0], 204);
  await w.sent();
  equal(markOf(w, mac), { at: w.now, done: true });
});

test("a note without a mark gets one again, and goes with it after a month", async () => {
  const { w, mac } = await start(1);
  equal((await deleteAccount(w, mac))[0], 204);
  await w.sent();
  const at = w.now;
  // The mark went and the run stopped before the note did.
  w.files.delete(`deleted/${mac.account}`);
  await run(w);
  equal(markOf(w, mac), { at, done: true });
  w.files.delete(`deleted/${mac.account}`);
  w.now += 32 * DAY;
  await run(w);
  await run(w);
  equal([markOf(w, mac), await w.rows("gone")], [undefined, []]);
  // Not if the account is there.
  const eve = await w.start("eve@example.com");
  await w.sql("INSERT INTO gone VALUES (?1, 1)", eve.account);
  await run(w);
  equal(markOf(w, eve), undefined);
});

test("without a bucket the note of a deleted account goes after a month too", async () => {
  const { w, mac } = await start(1);
  const { FILES } = w.env;
  delete w.env.FILES;
  const eve = await w.start("eve@example.com");
  equal((await deleteAccount(w, eve))[0], 204);
  // One that had files keeps it until they are gone.
  await w.sql("INSERT INTO gone VALUES (?1, 1)", mac.account);
  await w.sql("INSERT INTO gone VALUES ('copy', 1)");
  await w.sql("INSERT INTO old_copy VALUES ('copy', 'i', 's', 1)");
  const left = async () => (await w.rows("gone")).map((g) => g.account_id);
  w.now += 31 * DAY;
  await run(w);
  equal((await left()).length, 3);
  w.now += 1;
  await w.sql("UPDATE site SET name = 'staging'");
  await run(w);
  equal((await left()).length, 3);
  await w.sql("UPDATE site SET name = 'live'");
  await run(w);
  equal((await left()).sort(), [mac.account, "copy"].sort());
  w.env.FILES = FILES;
});

test("a mark that is written anew while the run reads the old one isn't lost", async () => {
  const { w, mac } = await start(1);
  const mark = `deleted/${mac.account}`;
  await w.env.FILES.put(mark, `{"at":${w.now},"done":false}`);
  w.now += 2 * DAY;
  const { delete: remove } = w.env.FILES;
  w.env.FILES.delete = async (names) => {
    if (names === mark) {
      w.env.FILES.delete = remove;
      equal((await deleteAccount(w, mac))[0], 204);
      await w.sent();
      equal(markOf(w, mac).done, true);
    }
    return remove(names);
  };
  await run(w);
  equal(markOf(w, mac), { at: w.now, done: true });
});

test("a mark nobody can read, or that fails, doesn't stop those after it", async () => {
  const { w, mac } = await start(1);
  const eve = await w.start("eve@example.com");
  await eve.save(FILE, 0);
  for (const device of [mac, eve]) {
    equal((await deleteAccount(w, device))[0], 204);
    await w.sent();
  }
  const [first, second] = [mac.account, eve.account].sort();
  const late = `files/${second}/${FILE}/${id(9)}`;
  for (const text of ["null", "5", "[]"]) {
    await w.env.FILES.put(`deleted/${first}`, text);
    await w.env.FILES.put(late, "x");
    await run(w);
    assert.ok(!w.files.has(late));
  }
  // The bucket fails for the first one only.
  const { get } = w.env.FILES;
  w.env.FILES.get = async (name) => {
    if (name === `deleted/${first}`) throw new Error("no answer");
    return get(name);
  };
  await w.env.FILES.put(late, "x");
  await assert.rejects(run(w), /no answer/);
  assert.ok(!w.files.has(late));
});

test("a deleted account's rows count for the site's day, and stop at its end", async () => {
  const { w, mac } = await start(0);
  await w.sql(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2500)
      INSERT INTO old_copy (account_id, id, save, since) SELECT ?1, 'one', i, ?2 FROM n`,
    mac.account,
    w.now,
  );
  const day = Math.floor(w.now / DAY);
  await w.sql("UPDATE site SET sync_day = ?1, sync_rows = 60000", day);
  equal((await deleteAccount(w, mac))[0], 204);
  await w.sent();
  // A thousand copies of one item each time, and the item: 4 for each row.
  // After two times less than 8,000 are left of the 75,000.
  equal((await w.rows("site"))[0].sync_rows, 60_000 + 1001 * 4 + 1000 * 4);
  equal((await w.rows("old_copy")).length, 500);
  w.now += DAY;
  await run(w);
  equal((await w.rows("old_copy")).length, 0);
  equal((await w.rows("site"))[0].sync_rows, 500 * 4);
});

test("an account with files isn't deleted while the bucket can't be reached or marked", async () => {
  const { w, mac } = await start();
  const { FILES } = w.env;
  const nothing = async (change) => {
    change();
    const before = await w.kept();
    equal(word(await deleteAccount(w, mac)), [503, "not-available"]);
    equal(await w.kept(), before);
    w.env.FILES = FILES;
    w.now += 2 * HOUR;
  };
  await nothing(() => delete w.env.FILES);
  await nothing(() => {
    w.env.FILES = {
      ...FILES,
      put: async () => {
        throw new Error("no answer");
      },
    };
  });
  await nothing(() => {
    w.env.FILES = { ...FILES, get: async () => null };
  });
  // One without files needs no bucket.
  const eve = await w.start("eve@example.com");
  delete w.env.FILES;
  equal((await deleteAccount(w, eve))[0], 204);
});

test("only an account that is gone and not there is erased", async () => {
  const { w, mac } = await start(1);
  const before = await w.kept();
  equal(await erase(w.env, mac.account), { more: false, rows: 0 });
  equal(await w.kept(), before);
  await w.sql("INSERT INTO gone VALUES (?1, 1)", mac.account);
  await erase(w.env, mac.account);
  for (const sql of Object.values(ERASE)) await w.sql(sql, mac.account);
  equal({ ...(await w.kept()), gone: [] }, before);
});

test("a device that is signed out right after it was checked deletes nothing", async () => {
  const { w, mac } = await start(1);
  const { db } = w;
  let before;
  w.env.ACCOUNTS = {
    ...db,
    async batch(statements) {
      if (statements[0].sql.includes("INTO gone")) {
        await w.sql("DELETE FROM session");
        before = await w.kept();
      }
      return db.batch(statements);
    },
  };
  equal(word(await deleteAccount(w, mac)), [401, "signed-out"]);
  equal(await w.kept(), before);
  w.env.ACCOUNTS = db;
  equal(markOf(w, mac).done, false);
  w.now += DAY + 1;
  await run(w);
  equal(markOf(w, mac), undefined);
  equal((await w.rows("item")).length, 2);
});

test("a deletion that stopped halfway: the run finds out what happened", async () => {
  // The database fails, once before and once after it was done.
  for (const taken of [false, true]) {
    const { w, mac } = await start(1);
    const { db } = w;
    w.env.ACCOUNTS = {
      ...db,
      async batch(statements) {
        if (!statements[0].sql.includes("INTO gone"))
          return db.batch(statements);
        if (taken) await db.batch(statements);
        throw new Error("The connection was lost.");
      },
    };
    equal(word(await deleteAccount(w, mac)), [503, "not-available"]);
    w.env.ACCOUNTS = db;
    equal(markOf(w, mac).done, false);
    const files = fileNames(w).length;
    w.now += HOUR;
    await run(w);
    if (taken) {
      equal(markOf(w, mac).done, true);
      await run(w);
      equal(fileNames(w), [`deleted/${mac.account}`]);
      equal(await w.rows("item"), []);
    } else {
      equal(fileNames(w).length, files);
      w.now += DAY;
      await run(w);
      equal([markOf(w, mac), fileNames(w).length], [undefined, files - 1]);
      equal((await mac.get(FILE)).status, 200);
    }
  }
});

test("nothing of an account that is there or unknown is deleted because of a mark", async () => {
  const w = await site({ OPERATOR_EMAIL: "operator@example.com" });
  const mac = await w.start();
  await mac.save(FILE, 0);
  // Deleted, says the bucket, and the database has it: put back by hand.
  await w.env.FILES.put(`deleted/${mac.account}`, '{"at":1,"done":true}');
  await w.env.FILES.put(`deleted/${"e".repeat(32)}`, '{"at":1,"done":true}');
  await w.env.FILES.put(`files/${"e".repeat(32)}/${FILE}/${id(3)}`, "x");
  await w.env.FILES.put(`deleted/${"d".repeat(32)}`, "not a mark");
  await w.sql("INSERT INTO gone VALUES (?1, 0)", "d".repeat(32));
  const before = await w.kept();
  w.mails.length = 0;
  await run(w);
  const { site: _, ...after } = await w.kept();
  delete before.site;
  equal(after, before);
  const [{ to, subject, text }] = w.mails;
  equal(
    [to, subject],
    ["operator@example.com", "Faden, live site: look at the locked files"],
  );
  for (const account of [mac.account, "e".repeat(32), "d".repeat(32)])
    assert.ok(text.includes(account));
  assert.ok(!text.includes(ADA));
});

// ---- The report ----

test("the operator gets one email a day at most, and only if something is odd", async () => {
  const w = await site({ OPERATOR_EMAIL: "operator@example.com" });
  const mac = await w.start();
  await mac.save(FILE, 0);
  w.mails.length = 0;
  await run(w);
  equal(w.mails, []);
  const day = () => Math.floor(w.now / DAY);
  await w.sql("UPDATE site SET sync_day = ?1, sync_rows = 59000", day());
  await run(w);
  await run(w);
  equal(w.mails.length, 1);
  assert.match(w.mails[0].text, /used up its writing/);
  w.now += DAY;
  await run(w);
  equal(w.mails.length, 2);
  w.now += DAY;
  await run(w);
  equal(w.mails.length, 2);

  // Much in the bucket.
  const { list } = w.env.FILES;
  w.env.FILES.list = async (options) => {
    const page = await list(options);
    for (const object of page.objects) object.size = MUCH + 1;
    return page;
  };
  await run(w);
  assert.match(w.mails.at(-1).text, /take up 7\.0 GB/);
  // The email isn't sent: it is tried again in an hour.
  w.now += DAY;
  const { MAIL } = w.env;
  w.env.MAIL = async () => {
    throw new Error("no answer");
  };
  await assert.rejects(run(w));
  w.env.MAIL = MAIL;
  await run(w);
  equal(w.mails.length, 4);
  // The day can't be noted: no email, instead of one every hour.
  w.now += DAY;
  const { db } = w;
  w.env.ACCOUNTS = {
    ...db,
    prepare: (sql) => {
      if (sql.includes("SET reported_day")) throw new Error("no answer");
      return db.prepare(sql);
    },
  };
  await assert.rejects(run(w), /no answer/);
  w.env.ACCOUNTS = db;
  equal(w.mails.length, 4);
  // Without an address nobody is told, and nothing fails.
  delete w.env.OPERATOR_EMAIL;
  w.now += DAY;
  await run(w);
  equal(w.mails.length, 4);
});

test("clearing asks at the moment of writing whether the file is still deleted", async () => {
  const { w, mac, versions } = await start(2);
  await mac.delete(FILE, 1, versions);
  w.now += 31 * DAY;
  const { db } = w;
  w.env.ACCOUNTS = {
    ...db,
    async batch(statements) {
      if (statements[0].sql === SQL.clear) {
        w.env.ACCOUNTS = db;
        equal((await mac.save(FILE, 2))[0], 200);
      }
      return db.batch(statements);
    },
  };
  await run(w);
  equal((await row(w, versions[0])).state, "there");
  // Only the one that was deleted and is replaced now, not the versions.
  equal(
    (await w.rows("old_copy")).filter((r) => r.id !== FILE),
    [],
  );
  await w.holds();
});

test("a transaction the database runs twice does it once: deleting, naming and clearing", async () => {
  const { w, mac, versions } = await start(3);
  const { db } = w;
  let twice = 0;
  w.env.ACCOUNTS = {
    ...db,
    async batch(statements) {
      const isIt = statements[0].sql.includes("SET act = ?2");
      if (isIt) await db.batch(statements);
      twice += isIt;
      return db.batch(statements);
    },
  };
  equal(await mac.name(FILE, versions.slice(0, 2)), [200, {}]);
  equal((await mac.delete(FILE, 1, versions.slice(2)))[1], {
    version: 2,
    used: 7000,
    limit: LIMIT,
  });
  equal((await w.rows("old_copy")).length, 1);
  await w.holds();
  w.now += 30 * DAY + 1;
  await run(w);
  equal(twice, 3);
  // The file's own copy is gone by now, and each version's is noted once.
  equal(
    (await w.rows("old_copy")).map((r) => r.id),
    versions,
  );
  for (const version of versions)
    equal((await row(w, version)).state, "emptied");
  equal((await row(w, FILE)).clear_at, null);
  await w.holds();
  // All of them can be saved again.
  for (const item of [versions[0], FILE])
    equal((await mac.save(item, item === FILE ? 2 : 1))[0], 200);
  await w.holds();
});

test("what a run that counts on one thing would break: marks, rows and files that don't fit", async () => {
  const { w, mac, versions } = await start(2);
  const eve = await w.start("eve@example.com");
  // Only what is there is named, and it isn't a version any more once emptied.
  await w.sql(
    "UPDATE item SET state = 'emptied', size = 0 WHERE id = ?1",
    versions[0],
  );
  await w.sql(
    "UPDATE account SET used = used - 1000 WHERE id = ?1",
    mac.account,
  );
  await mac.delete(FILE, 1, versions);
  equal((await row(w, versions[0])).file, null);
  w.now += 31 * DAY;
  await run(w);
  equal((await row(w, versions[1])).file, null);
  // `gone` and `account` both have it: nothing of it goes, whatever the mark.
  await w.env.FILES.put(`deleted/${eve.account}`, '{"at":1,"done":false}');
  await w.sql("INSERT INTO gone VALUES (?1, 1)", eve.account);
  await eve.save(FILE, 0);
  await run(w);
  equal((await eve.get(FILE)).status, 200);
  equal(markOf(w, eve).done, false);
  // Rows of an account that isn't there don't hold up the others.
  for (let n = 0; n < 20; n++)
    await w.sql(
      `INSERT INTO item (account_id, id, version, seq, state, key, save, size, changed_at, clear_at)
        VALUES ('x', ?1, 1, ?2, 'deleted', 'k', 's', 0, 0, 1)`,
      id(n),
      n,
    );
  await mac.save(id(50), 0);
  await mac.delete(id(50), 1);
  w.now += 31 * DAY;
  await run(w);
  equal((await row(w, id(50))).clear_at, null);
  await w.holds();
});

test("a deleted account's mark stays while there is anything left, and the day's end stops the rest", async () => {
  const { w, mac } = await start(1);
  const { FILES } = w.env;
  w.env.FILES = {
    ...FILES,
    list: async () => {
      throw new Error("no answer");
    },
  };
  equal((await deleteAccount(w, mac))[0], 204);
  await w.sent();
  w.env.FILES = FILES;
  equal((await w.rows("item")).length, 2);
  w.now += 40 * DAY;
  const day = Math.floor(w.now / DAY);
  await w.sql("UPDATE site SET sync_day = ?1, sync_rows = 72000", day);
  await run(w);
  equal((await w.rows("item")).length, 2);
  equal((await w.rows("site"))[0].sweep_bytes, 0);
  await w.sql("UPDATE site SET sync_rows = 0");
  await run(w);
  equal([await w.rows("item"), markOf(w, mac)?.done], [[], true]);
  await run(w);
  equal([markOf(w, mac), await w.rows("gone")], [undefined, []]);
});

test("what a save left behind when the database failed is counted in the report", async () => {
  const w = await site({ OPERATOR_EMAIL: "operator@example.com" });
  const mac = await w.start();
  const { db } = w;
  w.env.ACCOUNTS = {
    ...db,
    batch: (statements) => {
      if (statements[0].sql === SQL.decide) throw new Error("no answer");
      return db.batch(statements);
    },
  };
  for (const n of [1, 2]) equal((await mac.save(id(n), 0))[0], 503);
  w.env.ACCOUNTS = db;
  w.mails.length = 0;
  w.now += DAY + 1;
  await run(w);
  assert.match(w.mails[0].text, /saves that failed: 2 found/);
  w.now += 8 * DAY + 1;
  await run(w);
  equal(fileNames(w), []);
});
