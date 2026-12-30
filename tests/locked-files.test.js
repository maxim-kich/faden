// /api/sync on Cloudflare (cloudflare/sync/): saving and reading locked files,
// with the server's own code on SQLite and a bucket in memory.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { forgetOver } from "../cloudflare/account/index.js";
import { MAY } from "../cloudflare/sync/statements.js";
import worker from "../cloudflare/worker.js";
import {
  loadConfig,
  speechBinding,
  syncBinding,
} from "../scripts/wrangler.mjs";
import { startServer } from "../server/index.js";
import { ADA, DAY, error, SITE } from "./account-site.js";
import { hex, id, KEY, keys, sha256, site, some } from "./locked-files-site.js";

const FILE = id(1);
const LIMIT = 100_000_000;
const STEP = 2 ** 32;
const equal = assert.deepEqual;
const word = ([status, body]) => [status, body.error];

test("what one device saves, the other reads, and the replaced file stays for now", async () => {
  const w = await site();
  const mac = await w.start();
  const phone = await w.add(mac);
  equal(await mac.changes(), [
    200,
    { restored: 0, changes: [], next: 0, more: false, used: 0, limit: LIMIT },
  ]);
  const [status, first] = await mac.save(FILE, 0, some(5000));
  equal([status, first], [200, { version: 1, used: 5000, limit: LIMIT }]);
  await mac.save(id(2), 0, some(29));
  w.now += 1000;
  const [, second] = await phone.save(FILE, 1, some(3000), {
    version: 9,
    key: "cd".repeat(61),
  });
  equal(second, { version: 9, used: 4000, limit: LIMIT });

  const [, list] = await mac.changes();
  equal(list.changes, [
    {
      id: id(2),
      version: 1,
      seq: 2,
      state: "there",
      key: KEY,
      size: 29,
      at: w.now - 1000,
    },
    {
      id: FILE,
      version: 9,
      seq: 3,
      state: "there",
      key: "cd".repeat(61),
      size: 3000,
      at: w.now,
    },
  ]);
  equal([list.next, list.more, list.used], [3, false, 4000]);
  equal((await mac.changes(2))[1].changes.length, 1);
  equal((await mac.changes(3))[1].next, 3);
  equal(await mac.get(FILE), {
    status: 200,
    version: 9,
    state: "there",
    key: "cd".repeat(61),
    body: some(3000),
  });

  const [old] = await w.rows("old_copy");
  equal([old.id, old.since], [FILE, w.now]);
  assert.ok(w.files.has(`files/${mac.account}/${FILE}/${old.save}`));
  const [row] = await w.sql("SELECT save FROM item WHERE id = ?1", FILE);
  equal(
    w.files.get(`files/${mac.account}/${FILE}/${row.save}`).customMetadata,
    {
      version: "9",
      key: "cd".repeat(61),
      restored: "0",
    },
  );
  equal(w.files.size, 4);
  await w.holds();
});

test("nobody reaches the items of another account", async () => {
  const w = await site();
  const ada = await w.start();
  const eve = await w.start("eve@example.com");
  await ada.save(FILE, 0);
  equal((await eve.changes())[1].changes, []);
  equal(word(await eve.read(`/items/${FILE}`)), [404, "not-found"]);
  // The same id is an item of her own.
  equal((await eve.save(FILE, 0, some(50)))[0], 200);
  equal((await ada.get(FILE)).body, some());
  equal((await w.rows("old_copy")).length, 0);
  await w.holds();
});

test("the checks are made in their order: with everything wrong, each answers once those before it are right", async () => {
  const w = await site();
  const mac = await w.start();
  await mac.save(FILE, 0, some(2000));
  const right = { ...w.env };
  const set = (sql) => w.sql(sql);
  const body = some(5000);
  const ok = mac.saveHeaders({ base: 1, body });
  const no = { limit: async () => ({ success: false }) };
  const ask = {
    path: "/item",
    method: "DELETE",
    headers: {
      Origin: "https://evil.example",
      Authorization: `Bearer ${"0".repeat(64)}`,
      "Faden-Set": "0".repeat(32),
      "Faden-Proof": "0".repeat(64),
      "Faden-Restored": "3",
      "Faden-Base": "2",
      "Faden-Version": "1",
      "Faden-Key": KEY,
      "Faden-Sum": ok["Faden-Sum"],
      "Content-Type": "text/plain",
    },
  };
  Object.assign(w.env, {
    ACCOUNTS_CLOSED: "1",
    SYNC_NETWORK: no,
    SYNC_LIMIT: no,
  });
  delete w.env.FILES;
  await set("UPDATE site SET name = 'staging'");
  await set(`UPDATE account SET used = ${LIMIT}, rows_until = ${w.now + 5e7}`);
  await set(
    `UPDATE site SET sync_day = ${Math.floor(w.now / DAY)}, sync_rows = 60000`,
  );
  const header = (name) => () => (ask.headers[name] = ok[name]);
  const steps = [
    [403, "wrong-site", () => delete ask.headers.Origin],
    [404, "not-found", () => (ask.path = `/items/${FILE}`)],
    [405, "wrong-method", () => (ask.method = "PUT")],
    [503, "not-available", () => delete w.env.ACCOUNTS_CLOSED],
    [503, "not-available", () => (w.env.FILES = right.FILES)],
    [429, "too-many", () => delete w.env.SYNC_NETWORK],
    [400, "bad-request", header("Content-Type")],
    [503, "not-available", () => set("UPDATE site SET name = 'live'")],
    [401, "signed-out", header("Authorization")],
    [429, "too-many", () => delete w.env.SYNC_LIMIT],
    [409, "other-set", header("Faden-Set")],
    [403, "proof", header("Faden-Proof")],
    [409, "restored", header("Faden-Restored")],
    [411, "no-length", () => (ask.headers["Content-Length"] = "28")],
    [400, "bad-request", () => (ask.headers["Content-Length"] = "10000001")],
    [413, "too-large", header("Content-Length")],
    [409, "newer", header("Faden-Base")],
    [400, "bad-request", header("Faden-Version")],
    [413, "full", () => set("UPDATE account SET used = 2000")],
    [429, "later", () => set("UPDATE account SET rows_until = 0")],
    [429, "today", () => set("UPDATE site SET sync_rows = 0")],
  ];
  for (const [status, said, repair] of steps) {
    const before = await w.kept();
    const response = await w.fetch(ask.method, ask.path, {
      headers: ask.headers,
      body,
    });
    equal([response.status, (await response.json()).error], [status, said]);
    equal(await w.kept(), before);
    await repair();
  }
  const last = await w.fetch(ask.method, ask.path, {
    headers: ask.headers,
    body,
  });
  equal(last.status, 200);
  await w.holds();
});

test("a header, an address or a number that isn't as described is refused", async () => {
  const w = await site();
  const mac = await w.start();
  const before = await w.kept();
  const bad = [400, "bad-request"];
  for (const [name, values] of Object.entries({
    Authorization: ["", `Bearer ${"A".repeat(64)}`, `Bearer ${"a".repeat(63)}`],
    "Faden-Set": ["", "A".repeat(32), "a".repeat(34)],
    "Faden-Proof": ["", "g".repeat(64)],
    "Faden-Restored": ["", "-1", "+1", "1.0", "01", "1e3", "9007199254740992"],
    "Faden-Base": ["", "-1", "00", "0x1"],
    "Faden-Version": ["", "01", "99999999999999999"],
    "Faden-Key": ["", KEY.slice(2), KEY.toUpperCase()],
    "Faden-Sum": ["", "0".repeat(63)],
    "Content-Type": ["", "text/plain", "application/json"],
    "Content-Length": ["", "abc", "1e3", "28"],
  }))
    for (const value of values)
      equal(
        word(await mac.save(FILE, 0, some(), {}, { [name]: value })),
        bad,
        `${name}: ${value}`,
      );
  for (const path of [
    "/changes",
    "/changes?after=",
    "/changes?after=-1",
    "/changes?after=01",
    "/changes?after=1&after=2",
    "/changes?before=1",
    `/items/${FILE}?a`,
    `/items/${FILE.toUpperCase().replace("0", "A")}`,
    "/items/1",
  ])
    equal(word(await mac.read(path)), bad, path);
  for (const path of [
    "",
    "/",
    "/items",
    "/items/",
    `/items/${FILE}/x`,
    "/site",
  ])
    equal(word(await mac.read(path)), [404, "not-found"], path);
  // Also before anybody asks who it is.
  const unknown = {
    Authorization: `Bearer ${"0".repeat(64)}`,
    "Content-Length": "1e3",
  };
  equal(word(await mac.save(FILE, 0, some(), {}, unknown)), bad);
  // Only who starts from the beginning may not know of a restore.
  const { "Faden-Restored": _, ...unknowing } = mac.headers;
  const from = async (after) =>
    (await w.fetch("GET", `/changes?after=${after}`, { headers: unknowing }))
      .status;
  equal([await from(0), await from(1)], [200, 400]);
  equal(await w.kept(), before);
});

test("a save on an older version is told what is there", async () => {
  const w = await site();
  const mac = await w.start();
  await mac.save(FILE, 0);
  await mac.save(FILE, 1);
  const [status, said] = await mac.save(FILE, 1);
  const item = {
    id: FILE,
    version: 2,
    state: "there",
    key: KEY,
    size: 100,
    at: w.now,
  };
  equal([status, said], [409, { error: "newer", item }]);
  // Also one that builds on more than the server has.
  equal(word(await mac.save(FILE, 3)), [409, "newer"]);
  await w.sql("UPDATE item SET state = 'deleted', size = 0, locked = 'abcd'");
  const [, gone] = await mac.save(FILE, 1);
  equal(gone.item, { ...item, state: "deleted", size: 0, locked: "abcd" });
  // It comes back by a save on the deletion.
  await w.sql("UPDATE account SET used = 1000");
  await w.sql("UPDATE item SET file = 'x', clear_at = 5");
  equal((await mac.save(FILE, 2))[0], 200);
  const [row] = await w.rows("item");
  equal(
    [row.state, row.locked, row.file, row.clear_at],
    ["there", null, null, null],
  );
  // A deletion has no file that could be kept: only version 1 had one.
  equal((await w.rows("old_copy")).length, 1);
  await w.holds();
});

test("versions go up, and start higher after each restore", async () => {
  const w = await site();
  const mac = await w.start();
  const save = async (item, base, version) =>
    word(await mac.save(id(item), base, some(), { version }));
  const taken = [200, undefined];
  const bad = [400, "bad-request"];
  equal(await save(1, 0, 0), bad);
  equal(await save(1, 5, 5), bad);
  equal(await save(1, 0, STEP), bad);
  equal(await save(1, 0, STEP - 1), taken);
  // An item the server doesn't know may build on anything.
  equal(await save(2, 5, 6), taken);

  // The database and the bucket are both said to be restored.
  await w.sql("UPDATE site SET restored = 3");
  equal(word(await mac.changes()), [503, "not-available"]);
  await w.env.FILES.put("site", '{"site":"live","restored":3}');
  equal(word(await mac.changes()), [503, "not-available"]);
  w.now += 60_000;
  equal(await mac.changes(), [409, { error: "restored", restored: 3 }]);
  mac.headers["Faden-Restored"] = "3";
  const { "Faden-Restored": _, ...unknowing } = mac.headers;
  const start = await w.fetch("GET", "/changes?after=0", {
    headers: unknowing,
  });
  equal((await start.json()).restored, 3);
  equal(await save(2, 6, 7), bad);
  equal(await save(2, 6, 3 * STEP - 1), bad);
  equal(await save(2, 6, 4 * STEP), bad);
  equal(await save(2, 6, 3 * STEP), taken);
  equal(await save(2, 3 * STEP, 3 * STEP + 1), taken);
  const [row] = await w.sql("SELECT save FROM item WHERE id = ?1", id(2));
  equal(
    w.files.get(`files/${mac.account}/${id(2)}/${row.save}`).customMetadata
      .restored,
    "3",
  );
});

/**
 * One for each condition of the statement that decides, by the same name:
 * what happens while the file is on its way, and the answer. Nothing else
 * stands between that and a wrong save, because the checks before have passed.
 */
const MEANWHILE = {
  set: [(w) => w.sql("UPDATE account SET key_set = 'x'"), 409, "other-set"],
  proof: [(w) => w.sql("UPDATE account SET proof_hash = 'x'"), 403, "proof"],
  session: [(w) => w.sql("DELETE FROM session"), 401, "signed-out"],
  restored: [
    (w) => w.sql("UPDATE site SET restored = 1"),
    503,
    "not-available",
  ],
  base: [(w, d) => d.save(FILE, 1, some(70)), 409, "newer"],
  space: [(w) => w.sql(`UPDATE account SET used = ${LIMIT}`), 413, "full"],
  rows: [
    (w) => w.sql(`UPDATE account SET rows_until = ${w.now + 5e7}`),
    429,
    "later",
  ],
  bytes: [
    (w) => w.sql(`UPDATE account SET bytes_until = ${w.now + 83333333}`),
    429,
    "later",
  ],
  site: [
    (w) =>
      w.sql(
        `UPDATE site SET sync_day = ${Math.floor(w.now / DAY)}, sync_rows = 59993`,
      ),
    429,
    "today",
  ],
};
test("whatever changes while a file is on its way, the statement that decides sees it", async (t) => {
  equal(Object.keys(MEANWHILE).sort(), Object.keys(MAY).sort());
  const more = {
    "session, after 180 days": [
      (w) => w.sql("UPDATE session SET seen_day = seen_day - 181"),
      401,
      "signed-out",
    ],
    "session, of another account": [
      async (w) => {
        await w.sql(
          "INSERT INTO account (id, email, made_at) VALUES ('x', 'x', 0)",
        );
        await w.sql("UPDATE session SET account_id = 'x'");
      },
      409,
      "other-set",
    ],
    "the account": [
      async (w) => {
        await w.sql("DELETE FROM session");
        await w.sql("DELETE FROM account");
      },
      401,
      "signed-out",
    ],
  };
  for (const [name, [happens, status, said]] of [
    ...Object.entries(MEANWHILE),
    ...Object.entries(more),
  ])
    await t.test(name, async () => {
      const w = await site();
      const mac = await w.start();
      await mac.save(FILE, 0, some(2000));
      let before;
      w.meanwhile = async () => {
        await happens(w, mac);
        before = await w.kept();
      };
      equal(word(await mac.save(FILE, 1, some(5000))), [status, said]);
      // Nothing is written, and the file that came is gone again.
      equal(await w.kept(), before);
    });
});

test("two devices at once: one is taken, the other told", async () => {
  const w = await site();
  const mac = await w.start();
  const phone = await w.add(mac);
  for (const base of [0, 1]) {
    const both = await Promise.all([
      mac.save(FILE, base, some(50)),
      phone.save(FILE, base, some(60)),
    ]);
    equal(both.map(([status]) => status).sort(), [200, 409]);
  }
  equal((await w.rows("item")).length, 1);
  equal((await w.rows("old_copy")).length, 1);
  // The two files and "site": those that weren't taken are gone.
  equal(w.files.size, 3);
  await w.holds();
});

test("a full account takes only what needs no more space", async () => {
  const w = await site();
  const mac = await w.start();
  await mac.save(FILE, 0, some(3000));
  await mac.save(id(2), 0, some(29));
  const use = (used) => w.sql("UPDATE account SET used = ?1", used);
  await use(LIMIT - 1000);
  equal((await mac.save(id(3), 0, some(1000)))[1].used, LIMIT);
  equal(await mac.save(id(4), 0, some(29)).then((x) => x.slice(0, 2)), [
    413,
    { error: "full", used: LIMIT, limit: LIMIT },
  ]);
  equal(word(await mac.save(FILE, 1, some(3001))), [413, "full"]);
  equal((await mac.save(FILE, 1, some(3000)))[1].used, LIMIT);
  equal((await mac.save(FILE, 2, some(2000)))[1].used, LIMIT - 1000);
  equal(word(await mac.save(FILE, 3, some(3001))), [413, "full"]);
  // Less than 1,000 bytes count as 1,000.
  equal((await mac.save(id(2), 1, some(1000)))[1].used, LIMIT - 1000);
  // Over the limit already, in whatever way.
  await use(LIMIT + 5000);
  equal((await mac.save(FILE, 3, some(1500)))[1].used, LIMIT + 4500);
});

test("the allowance of an account refills all the time", async () => {
  const w = await site();
  const mac = await w.start();
  await mac.save(FILE, 0, some(29));
  const until = async () => {
    const [a] = await w.rows("account");
    return [a.rows_until - w.now, a.bytes_until - w.now];
  };
  // A new item writes 4 rows of 1,250 ms, a change 8. 29 bytes are 5 ms.
  equal(await until(), [5000, 5]);
  await mac.save(FILE, 1, some(600));
  equal(await until(), [15000, 105]);
  w.now += 20_000;
  await mac.save(FILE, 2, some(600));
  equal(await until(), [10000, 100]);

  const set = (column, ahead) =>
    w.sql(`UPDATE account SET ${column} = ?1`, w.now + ahead);
  await set("rows_until", 50_000_000 - 10_000);
  equal((await mac.save(FILE, 3))[0], 200);
  const [status, said, response] = await mac.save(FILE, 4);
  equal([status, said], [429, { error: "later", seconds: 10 }]);
  equal(response.headers.get("Retry-After"), "10");
  equal(word(await mac.save(id(2), 0)), [429, "later"]);
  w.now += 5000;
  equal((await mac.save(id(2), 0))[0], 200);
  w.now += 9999;
  equal((await mac.save(FILE, 4))[1].seconds, 1);
  w.now += 1;
  equal((await mac.save(FILE, 4))[0], 200);

  await set("rows_until", 0);
  await set("bytes_until", 83_333_333 - 100);
  equal((await mac.save(FILE, 5, some(601)))[1], {
    error: "later",
    seconds: 1,
  });
  equal((await mac.save(FILE, 5, some(600)))[0], 200);
  await w.holds();
});

test("the whole site writes 60,000 rows a day, and more the next", async () => {
  const w = await site();
  const mac = await w.start();
  await mac.save(FILE, 0);
  const today = Math.floor(w.now / DAY);
  const rows = async () => {
    const [{ sync_day, sync_rows }] = await w.rows("site");
    return [sync_day - today, sync_rows];
  };
  equal(await rows(), [0, 4]);
  await mac.save(FILE, 1);
  equal(await rows(), [0, 12]);
  await w.sql("UPDATE site SET sync_rows = 59992");
  equal((await mac.save(FILE, 2))[0], 200);
  equal(await rows(), [0, 60_000]);
  const [status, said, response] = await mac.save(FILE, 3);
  // It is ten in the morning, UTC.
  const seconds = 14 * 60 * 60;
  equal([status, said], [429, { error: "today", seconds }]);
  equal(response.headers.get("Retry-After"), String(seconds));
  // Reading goes on.
  equal((await mac.changes())[0], 200);
  w.now += seconds * 1000;
  equal((await mac.save(FILE, 3))[0], 200);
  equal(await rows(), [1, 8]);
});

test("a file that takes until after midnight counts for the day it is saved", async () => {
  const w = await site();
  const mac = await w.start();
  await w.sql("UPDATE site SET sync_day = 1, sync_rows = 60000");
  w.now = Date.parse("2027-01-04T23:59:59Z");
  w.meanwhile = async () => {
    w.now += 2000;
    const today = Math.floor(w.now / DAY);
    await w.sql("UPDATE site SET sync_day = ?1, sync_rows = 100", today);
  };
  equal((await mac.save(FILE, 0))[0], 200);
  equal((await w.rows("site"))[0].sync_rows, 104);
  equal((await w.rows("item"))[0].changed_at, w.now);
});

test("the list of changes comes in pages, each item where it was saved last", async () => {
  const w = await site();
  const mac = await w.start();
  for (let n = 1; n <= 401; n++) await mac.save(id(n), 0, some(29));
  const [, one] = await mac.changes();
  equal([one.changes.length, one.next, one.more], [200, 200, true]);
  // While it reads, the first and one that is still to come are saved.
  await mac.save(id(1), 1);
  await mac.save(id(300), 1);
  const [, two] = await mac.changes(one.next);
  equal([two.changes.length, two.next, two.more], [200, 401, true]);
  const [, three] = await mac.changes(two.next);
  equal([three.next, three.more], [403, false]);
  equal(
    three.changes.map((c) => c.id),
    [id(1), id(300)],
  );
  const seen = [one, two, three].flatMap((x) => x.changes.map((c) => c.id));
  equal(new Set(seen).size, 401);
  // Exactly a page is the last.
  equal((await mac.changes(203))[1].more, false);
});

test("an item that is deleted, emptied, lost or was never there", async () => {
  const w = await site();
  const mac = await w.start();
  for (const n of [1, 2, 3]) await mac.save(id(n), 0);
  const set = (n, sql) => w.sql(`UPDATE item SET ${sql} WHERE id = ?1`, id(n));
  await set(1, "state = 'deleted', size = 0, locked = '0a0b0c'");
  await set(2, "state = 'emptied', size = 0");
  const got = { status: 200, version: 1, key: KEY };
  equal(await mac.get(id(1)), {
    ...got,
    state: "deleted",
    body: Uint8Array.of(10, 11, 12),
  });
  equal(await mac.get(id(2)), {
    ...got,
    state: "emptied",
    body: new Uint8Array(),
  });
  const [, { changes }] = await mac.changes();
  equal(
    changes.map((c) => [c.state, c.locked]),
    [
      ["deleted", "0a0b0c"],
      ["emptied", undefined],
      ["there", undefined],
    ],
  );
  equal(word(await mac.read(`/items/${id(9)}`)), [404, "not-found"]);
  // The bucket can't be reached: that is no reason to say it is lost.
  const { get } = w.env.FILES;
  w.env.FILES.get = async () => {
    throw new Error("no answer");
  };
  equal(word(await mac.read(`/items/${id(3)}`)), [503, "not-available"]);
  w.env.FILES.get = get;
  for (const name of w.files.keys()) if (name !== "site") w.files.delete(name);
  equal(await mac.read(`/items/${id(3)}`), [
    404,
    { error: "lost", version: 1 },
  ]);
  // A device that has it still repairs it.
  equal((await mac.save(id(3), 1))[0], 200);
  equal((await mac.get(id(3))).body, some());
});

test("a file with another sum or length is refused, and nothing of it stays", async () => {
  const w = await site();
  const mac = await w.start();
  await mac.save(FILE, 0);
  const before = await w.kept();
  equal(
    word(await mac.save(FILE, 1, some(), {}, { "Faden-Sum": "0".repeat(64) })),
    [503, "not-available"],
  );
  equal(await w.kept(), before);
  for (const length of ["99", "101"])
    equal(
      word(await mac.save(FILE, 1, some(), {}, { "Content-Length": length })),
      [400, "bad-request"],
    );
  equal(await w.kept(), before);
});

test("if the database fails after a file came, the file stays: it may have been saved", async () => {
  const w = await site();
  const mac = await w.start();
  const { db } = w;
  let run;
  w.env.ACCOUNTS = {
    ...db,
    batch: (statements) =>
      statements[0].sql.startsWith("UPDATE account SET act")
        ? run(statements)
        : db.batch(statements),
  };
  const fail = () => {
    throw new Error("The connection was lost.");
  };
  run = fail;
  equal(word(await mac.save(FILE, 0)), [503, "not-available"]);
  equal([(await w.rows("item")).length, w.files.size], [0, 2]);
  // Taken, and the answer lost on the way from the database.
  run = async (statements) => {
    await db.batch(statements);
    fail();
  };
  equal(word(await mac.save(FILE, 0)), [503, "not-available"]);
  equal([(await w.rows("item")).length, w.files.size], [1, 3]);
  await w.holds();
  // Run twice by the database: the second finds the first one's version.
  run = async (statements) => {
    await db.batch(statements);
    return db.batch(statements);
  };
  equal((await mac.save(FILE, 1))[1], { version: 2, used: 1000, limit: LIMIT });
  await w.holds();
  // Only version 1 is noted as replaced, and the next save goes on from here.
  equal((await w.rows("old_copy")).length, 1);
  equal((await mac.save(FILE, 2))[1], { version: 3, used: 1000, limit: LIMIT });
  equal((await w.rows("old_copy")).length, 2);
  // Signed out in between: the device is told so, and the file stays.
  run = async (statements) => {
    await db.batch(statements);
    const second = await db.batch(statements);
    await w.sql("DELETE FROM session");
    return second;
  };
  equal(word(await mac.save(FILE, 3)), [401, "signed-out"]);
  equal((await w.rows("item"))[0].version, 4);
  await w.holds();
});

test("a save is finished also if the device doesn't wait for it", async () => {
  const w = await site();
  const mac = await w.start();
  await w.sent();
  w.jobs.length = 0;
  let arrived;
  w.meanwhile = () => new Promise((resolve) => (arrived = resolve));
  mac.save(FILE, 0);
  while (!arrived) await new Promise((resolve) => setTimeout(resolve));
  equal((await w.rows("item")).length, 0);
  arrived();
  // Only what the Worker is told to wait for.
  await Promise.all(w.jobs);
  equal((await w.rows("item")).length, 1);
});

// ---- With the real keys ----

const item = { kind: "file", file: "chapter" };
const bytes = (text) => new Uint8Array(Buffer.from(text, "hex"));
/** A device that locks what it sends and opens what it gets. */
function writer(device) {
  const d = { ...device, itemKey: null };
  d.ready = async () => (d.id = hex(await keys.itemId(d.key, item)));
  d.lock = (version, content) =>
    keys.lockItem(d.key, d.itemKey, item, version, {
      deleted: false,
      content: { id: "chapter", ...content },
    });
  d.send = async (base, content, locked) => {
    const body = await d.lock(base + 1, content);
    return device.save(d.id, base, body, { key: locked });
  };
  d.open = async () => {
    const got = await device.get(d.id);
    d.itemKey = await keys.openItemKey(d.key, bytes(d.id), bytes(got.key));
    const { content } = await keys.openItem(
      d.key,
      d.itemKey,
      got.version,
      got.body,
    );
    return { ...got, content };
  };
  return d;
}

test("two devices make the same file first: one keeps its key, the other takes that", async () => {
  const w = await site();
  const first = await w.start();
  const mac = writer(first);
  const phone = writer(await w.add(first));
  const own = [];
  for (const d of [mac, phone]) {
    await d.ready();
    const made = await keys.makeItemKey(d.key, bytes(d.id));
    d.itemKey = made.key;
    own.push(hex(made.locked));
  }
  equal(mac.id, phone.id);
  equal((await mac.send(0, { markdown: "Mac" }, own[0]))[0], 200);
  const [status, said] = await phone.send(0, { markdown: "iPhone" }, own[1]);
  equal([status, said.item.key], [409, own[0]]);
  const there = await phone.open();
  equal(there.content.markdown, "Mac");
  const joined = { markdown: "Mac and iPhone" };
  equal((await phone.send(there.version, joined, there.key))[0], 200);
  equal((await mac.open()).content, { id: "chapter", ...joined });
});

test("a device whose answer was lost finds its own send on the server", async () => {
  const w = await site();
  const mac = writer(await w.start());
  await mac.ready();
  const made = await keys.makeItemKey(mac.key, bytes(mac.id));
  mac.itemKey = made.key;
  const locked = hex(made.locked);
  // It never arrived: the same is sent again.
  equal((await mac.send(0, { sends: ["s1"] }, locked))[0], 200);
  // It was taken, and the device doesn't know.
  equal((await mac.send(1, { sends: ["s2", "s1"] }, locked))[0], 200);
  const [status, said] = await mac.send(1, { sends: ["s2", "s1"] }, locked);
  equal([status, said.error, said.item.version], [409, "newer", 2]);
  const { version, content } = await mac.open();
  equal([version, content.sends[0]], [2, "s2"]);
  equal((await mac.send(version, { sends: ["s3"] }, locked))[0], 200);
});

// ---- Around it ----

test("closed: accounts and sync answer 503, and the hourly run leaves everything", async () => {
  const w = await site({ ACCOUNTS_CLOSED: "" });
  const mac = await w.start();
  await w.sql("UPDATE attempt SET made_at = 0");
  w.env.ACCOUNTS_CLOSED = "restoring";
  const closed = [503, "not-available"];
  equal(word(await mac.changes()), closed);
  equal(word(await mac.save(FILE, 0)), closed);
  equal(word(await w.ask("GET", "", null, { token: mac.token })), closed);
  await forgetOver(w.env, w.now);
  equal((await w.rows("attempt")).length, 1);
  delete w.env.ACCOUNTS_CLOSED;
  await forgetOver(w.env, w.now);
  equal((await w.rows("attempt")).length, 0);
});

test("the database and the bucket have to be this site's own", async () => {
  for (const said of [
    null,
    '{"site":"staging","restored":0}',
    '{"site":"live","restored":1}',
    '{"site":"live"}',
    "not JSON",
  ]) {
    const w = await site();
    const mac = await w.start();
    if (said) await w.env.FILES.put("site", said);
    else await w.env.FILES.delete("site");
    equal(word(await mac.changes()), [503, "not-available"], said);
    equal(word(await mac.save(FILE, 0)), [503, "not-available"], said);
    // Once it is put right it is seen at once.
    await w.env.FILES.put("site", '{"site":"live","restored":0}');
    if (!said || !said.startsWith("{")) equal((await mac.changes())[0], 200);
  }
});

test("a device that only syncs stays signed in", async () => {
  const w = await site();
  const mac = await w.start();
  w.now += 100 * DAY;
  equal((await mac.changes())[0], 200);
  w.now += 180 * DAY;
  equal((await mac.changes())[0], 200);
  w.now += 181 * DAY;
  equal(word(await mac.changes()), [401, "signed-out"]);
});

test("the limits on requests are asked by network and by account", async () => {
  const asked = [];
  const limiter = (name) => ({
    limit: async ({ key }) => {
      asked.push([name, key]);
      return { success: true };
    },
  });
  const w = await site({
    SYNC_NETWORK: limiter("network"),
    SYNC_LIMIT: limiter("account"),
    SYNC_LIST: limiter("list"),
  });
  const mac = await w.start();
  await mac.changes();
  await mac.save(FILE, 0);
  equal(asked, [
    ["network", "192.0.2.1"],
    ["list", mac.account],
    ["network", "192.0.2.1"],
    ["account", mac.account],
  ]);
  // Past the limit not even the page is read.
  const { db } = w;
  w.env.SYNC_LIST = { limit: async () => ({ success: false }) };
  w.env.ACCOUNTS = {
    ...db,
    prepare: (sql) => {
      assert.ok(!sql.includes("seq >"));
      return db.prepare(sql);
    },
  };
  equal(word(await mac.changes()), [429, "too-many"]);
});

test("no answer, error or log holds a token or a proof, and the database has only their hashes", async (t) => {
  const logged = [];
  for (const method of ["log", "error", "warn", "info", "debug"])
    t.mock.method(console, method, (...given) => logged.push(given));
  const w = await site();
  const mac = await w.start();
  const said = [
    await mac.save(FILE, 0),
    await mac.save(FILE, 0),
    await mac.changes(),
    await mac.read("/changes?after=x"),
  ];
  const kept = JSON.stringify([said, await w.kept(), await w.rows("session")]);
  for (const secret of [mac.token, mac.headers["Faden-Proof"], "192.0.2.1"])
    assert.ok(!kept.includes(secret));
  assert.ok(!JSON.stringify(said).includes(ADA));
  assert.ok(kept.includes(await sha256(mac.token)));
  w.env.ACCOUNTS = {
    prepare: () => {
      throw new Error(`D1_ERROR near ${mac.token}`);
    },
  };
  equal(await mac.changes(), [503, error("not-available")]);
  equal(logged, []);
});

test("the Worker sends /api/sync there and nothing else", async () => {
  const w = await site();
  const get = async (path) => {
    const response = await worker.fetch(new Request(SITE + path), w.env, {});
    return [response.status, (await response.json()).error];
  };
  equal(await get("/api/sync/changes?after=0"), [400, "bad-request"]);
  equal(await get("/api/sync"), [404, "not-found"]);
  assert.match((await get("/api/syncs"))[1], /^Not available/);
});

test("the deploy binds the bucket only when SYNC_BUCKET is set, and only the site's own", () => {
  const { config } = loadConfig();
  equal(syncBinding(config, "live", {}), false);
  equal(config.r2_buckets, undefined);
  speechBinding(config, "live", { SPEECH_BUCKET: "faden-speech" });
  equal(syncBinding(config, "live", { SYNC_BUCKET: "faden-sync" }), true);
  equal(config.r2_buckets, [
    { binding: "SPEECH", bucket_name: "faden-speech" },
    { binding: "FILES", bucket_name: "faden-sync", jurisdiction: "eu" },
  ]);
  equal(config.env.staging.r2_buckets, undefined);
  for (const SYNC_BUCKET of ["faden-sync", "faden-speech"])
    assert.throws(() => syncBinding(config, "staging", { SYNC_BUCKET }));
  syncBinding(config, "staging", { SYNC_BUCKET: "faden-sync-staging" });
  equal(config.env.staging.r2_buckets.length, 1);
  const workflow = readFileSync(
    new URL("../.github/workflows/deploy-web.yml", import.meta.url),
    "utf8",
  );
  equal(workflow.split("SYNC_BUCKET: ${{ vars.").length, 3);
});

test("the local server runs the same code, also with the largest file", async () => {
  const server = await startServer({ port: 0 });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/sync`;
    const w = await site();
    const mac = await w.start();
    const put = async (length) => {
      const body = some(length);
      const { "Content-Length": _, ...headers } = mac.saveHeaders({
        base: 0,
        body,
      });
      const response = await fetch(`${base}/items/${FILE}`, {
        method: "PUT",
        headers,
        body,
      });
      return [response.status, (await response.json()).error];
    };
    // Nobody is signed in there. That is said only once the file has come.
    equal(await put(10_000_000), [401, "signed-out"]);
    equal((await fetch(`${base}/changes?after=0`)).status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
