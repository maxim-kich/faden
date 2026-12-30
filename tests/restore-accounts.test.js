// scripts/restore-accounts.mjs: after the database was put back to an older
// state, with the server's own code. The database is really put back here: its
// rows are taken before, and written again after.
import assert from "node:assert/strict";
import test from "node:test";
import { cleanUp } from "../cloudflare/sync/clean-up.js";
import { readArgs, restore } from "../scripts/restore-accounts.mjs";
import { ADA, codeIn, DAY, HOUR, START } from "./account-site.js";
import { id, KEY, site, some } from "./locked-files-site.js";

const equal = assert.deepEqual;
const FILE = id(1);
const STEP = 2 ** 32;
const word = ([status, body]) => [status, body.error];
const TABLES = [
  "pairing",
  "session",
  "attempt",
  "invite",
  "item",
  "old_copy",
  "gone",
  "account",
  "site",
];
const row = async (w, item) =>
  (await w.sql("SELECT * FROM item WHERE id = ?1", item))[0];
const saved = async (w) =>
  Promise.all(TABLES.map(async (table) => [table, await w.rows(table)]));
async function putBack(w, tables) {
  for (const table of TABLES) await w.sql(`DELETE FROM ${table}`);
  for (const [table, rows] of tables.toReversed())
    for (const row of rows) {
      const names = Object.keys(row);
      await w.sql(
        `INSERT INTO ${table} (${names}) VALUES (${names.map((_, n) => `?${n + 1}`)})`,
        ...Object.values(row),
      );
    }
}
/** Runs the script: { said, error }. */
async function run(w, options = {}) {
  const said = [];
  const { delete: gone = [], keep = [], ...more } = options;
  const error = await restore(w.env, {
    answers: { delete: new Set(gone), keep: new Set(keep) },
    isClosed: async () => Boolean(w.env.ACCOUNTS_CLOSED),
    now: () => w.now,
    pause: async (ms) => (w.now += ms),
    say: (text) => said.push(text),
    ...more,
  }).then(
    () => null,
    (error) => error.message,
  );
  return { said: said.join("\n"), error };
}
const everything = async (w) => [await saved(w), [...w.files.entries()]];
async function deleteAccount(w, device) {
  const by = { token: device.token };
  const [, { attempt }] = await w.ask("POST", "/delete-code", {}, by);
  const code = codeIn(w.mails.at(-1).text);
  equal((await w.ask("POST", "/delete", { attempt, code }, by))[0], 204);
  await w.sent();
}
const bucketSite = (w) => JSON.parse(Buffer.from(w.files.get("site").bytes));
const EVE = "eve@example.com";

test("a site put back to yesterday: deleted accounts stay deleted, and devices go on with higher numbers", async () => {
  const w = await site();
  const mac = await w.start();
  const eve = await w.start(EVE);
  await mac.save(FILE, 0, some(2000));
  await eve.save(FILE, 0);
  await w.invite("grace@example.com");
  await w.sql(
    `INSERT INTO pairing (account_id, id, new_device, made_at, message_1)
      VALUES (?1, 'p', 'd', ?2, 'm')`,
    mac.account,
    w.now,
  );
  const yesterday = await saved(w);
  w.now += DAY;
  // Since then: two saves, an account that was deleted, and a new one.
  await mac.save(FILE, 1, some(3000));
  await mac.save(id(2), 0);
  await deleteAccount(w, eve);
  const bob = await w.start("bob@example.com");
  await bob.save(id(7), 0);
  w.env.ACCOUNTS_CLOSED = "1";
  await putBack(w, yesterday);

  // It only looks.
  const before = await everything(w);
  const looked = await run(w);
  equal([looked.error, await everything(w)], [null, before]);
  assert.match(looked.said, /deleted again: 1\n {2}/);
  assert.ok(looked.said.includes(eve.account));
  assert.match(looked.said, new RegExp(`${bob.account}: 1 files`));
  assert.match(looked.said, /taken from the bucket: 2\n/);
  assert.match(looked.said, /no row names: 2/);
  assert.match(looked.said, /isn't in the bucket: 0\n/);
  assert.match(looked.said, /Nothing was changed/);
  for (const secret of [ADA, EVE, mac.token])
    assert.ok(!looked.said.includes(secret));

  const done = await run(w, { yes: true });
  equal(done.error, null);
  // Hours since the beginning of 2026.
  const restored = Math.floor((w.now - Date.UTC(2026, 0, 1)) / HOUR);
  equal(bucketSite(w), { site: "live", restored });
  equal((await w.rows("site"))[0].restored, restored);
  for (const table of ["session", "attempt", "invite", "pairing"])
    equal(await w.rows(table), []);
  equal(
    (await w.rows("account")).map((a) => [a.id, a.rows_until, a.bytes_until]),
    [[mac.account, 0, 0]],
  );
  equal(
    (await w.rows("gone")).map((g) => g.account_id),
    [eve.account],
  );

  delete w.env.ACCOUNTS_CLOSED;
  equal(word(await mac.changes()), [401, "signed-out"]);
  const again = await w.add(mac);
  equal(await again.changes(), [409, { error: "restored", restored }]);
  again.headers["Faden-Restored"] = String(restored);
  // What was saved since is there, from the bucket. The next version is higher.
  equal(
    (await again.changes())[1].changes.map((c) => [c.id, c.version, c.size]),
    [
      [id(2), 1, 100],
      [FILE, 2, 3000],
    ],
  );
  const version = restored * STEP;
  equal(word(await again.save(FILE, 2, some(), { version: 3 })), [
    400,
    "bad-request",
  ]);
  equal((await again.save(FILE, 2, some(), { version }))[0], 200);
  await w.holds();
  // The hourly run takes what is left of Eve, and leaves Bob's files.
  await cleanUp(w.env, w.now);
  const left = [...w.files.keys()];
  assert.ok(!left.some((n) => n.startsWith(`files/${eve.account}`)));
  equal(left.filter((n) => n.startsWith(`files/${bob.account}`)).length, 1);
});

test("what was saved after that time is there again as it was, also if no device has it any more", async () => {
  const w = await site();
  const mac = await w.start();
  const ids = [1, 2, 3, 4, 5].map(id);
  for (const item of ids) await mac.save(item, 0);
  await mac.delete(ids[2], 1);
  await mac.delete(ids[3], 1);
  const then = await saved(w);
  w.now += DAY;
  const key = "cd".repeat(61);
  await mac.save(ids[0], 1, some(2000));
  await mac.save(ids[0], 2, some(4000).fill(3), { key });
  // One was deleted and comes back, one stays deleted, one is deleted since.
  await mac.save(ids[2], 2, some(1500));
  await mac.delete(ids[4], 1);
  const last = await row(w, ids[0]);
  // Left by a save that failed, before the one that was taken; and one that
  // doesn't say what it is.
  const lost = `files/${mac.account}/${ids[0]}/`;
  const customMetadata = { version: "3", key: KEY, restored: "0" };
  const { now } = w;
  w.now -= HOUR;
  await w.env.FILES.put(lost + id(8), "x", { customMetadata });
  await w.env.FILES.put(lost + "f".repeat(32), "x", { customMetadata });
  // An older version comes first in the list.
  await w.env.FILES.put(lost + id(0), "x", {
    customMetadata: { ...customMetadata, version: "2" },
  });
  w.now = now;
  // Two old ones with the same number, and a newer one, are nothing to tell.
  for (const n of [0, 1])
    await w.env.FILES.put(`files/${mac.account}/${ids[2]}/${id(n)}`, "x", {
      customMetadata: { ...customMetadata, version: "2" },
    });
  for (const [n, more] of [
    { version: "x", key: KEY },
    { version: "9", key: "x" },
    { version: "0", key: KEY },
    undefined,
  ].entries())
    await w.env.FILES.put(`files/${mac.account}/${id(70 + n)}/${id(9)}`, "x", {
      customMetadata: more,
    });
  await w.env.FILES.put(`files/${mac.account}/x/${id(9)}`, "x", {
    customMetadata,
  });
  w.env.ACCOUNTS_CLOSED = "1";
  await putBack(w, then);
  const { error, said } = await run(w, { yes: true });
  equal(error, null);
  assert.match(said, /taken from the bucket: 2\n/);
  assert.match(said, /isn't in the bucket: 0\n/);
  assert.match(
    said,
    new RegExp(`same number.*: 1\n  account ${mac.account}, item ${ids[0]}, `),
  );
  await w.holds();
  const states = (await w.rows("item")).map((r) => [r.id, r.version, r.state]);
  equal(states.sort(), [
    [ids[0], 3, "there"],
    [ids[1], 1, "there"],
    [ids[2], 3, "there"],
    [ids[3], 2, "deleted"],
    [ids[4], 1, "there"],
  ]);
  const again = await row(w, ids[0]);
  equal([again.save, again.key, again.size], [last.save, key, 4000]);
  equal(again.changed_at, last.changed_at);
  const back = await row(w, ids[2]);
  equal([back.locked, back.clear_at, back.file], [null, null, null]);
  // It is there however long nobody comes.
  delete w.env.ACCOUNTS_CLOSED;
  for (let day = 0; day < 40; day++) {
    w.now += DAY;
    await cleanUp(w.env, w.now);
  }
  await w.holds();
});

test("a file that was brought back since keeps its versions, for 30 more days", async () => {
  const w = await site();
  const mac = await w.start();
  for (const n of [1, 2, 3]) await mac.save(id(n), 0);
  await mac.delete(FILE, 1, [id(2)]);
  w.now += 29.5 * DAY;
  const then = await saved(w);
  w.now += DAY;
  w.env.ACCOUNTS_CLOSED = "1";
  await putBack(w, then);
  equal((await run(w, { yes: true })).error, null);
  delete w.env.ACCOUNTS_CLOSED;
  const { clear_at } = await row(w, FILE);
  assert.ok(clear_at > w.now + 29 * DAY);
  equal((await row(w, id(3))).clear_at, null);
  w.now += 29 * DAY;
  await cleanUp(w.env, w.now);
  equal((await row(w, id(2))).state, "there");
});

test("more items from the bucket than one transaction takes", async () => {
  const w = await site();
  const mac = await w.start();
  const eve = await w.start(EVE);
  const then = await saved(w);
  for (let n = 1; n <= 1001; n++) await mac.save(id(n), 0, some(29));
  await eve.save(FILE, 0);
  w.env.ACCOUNTS_CLOSED = "1";
  await putBack(w, then);
  equal((await run(w, { yes: true })).error, null);
  equal((await w.rows("item")).length, 1002);
  await w.holds();
});

test("a replaced file stays if nobody knows its account any more", async () => {
  const w = await site();
  const mac = await w.start();
  await mac.save(FILE, 0);
  await mac.save(FILE, 1);
  for (const table of ["session", "account"])
    await w.sql(`DELETE FROM ${table}`);
  w.now += 9 * DAY;
  await cleanUp(w.env, w.now);
  equal([w.files.size, await w.rows("old_copy")], [3, []]);
});

test("it waits longer than an hourly run can last", async () => {
  const w = await site({ ACCOUNTS_CLOSED: "1" });
  let waited;
  await run(w, { yes: true, pause: async (ms) => (waited = ms) });
  assert.ok(waited > 15 * 60_000);
});

test("an account that was used after a failed deletion doesn't look deleted", async () => {
  const w = await site();
  const mac = await w.start();
  const then = await saved(w);
  w.now += 2 * DAY;
  await w.env.FILES.put(
    `deleted/${mac.account}`,
    `{"at":${w.now},"done":false}`,
  );
  const none = await run(w);
  assert.match(none.said, /It has no file in the bucket/);
  w.now += HOUR;
  await mac.save(FILE, 0);
  await putBack(w, then);
  const { said } = await run(w);
  assert.match(said, /begun at 2027-01-06T10:00Z/);
  assert.match(said, /newest file in the bucket came at 2027-01-06T11:00Z/);
});

test("a finished deletion can't be kept", async () => {
  const w = await site();
  const mac = await w.start();
  await mac.save(FILE, 0);
  const then = await saved(w);
  await deleteAccount(w, mac);
  const keep = [mac.account];
  assert.match((await run(w, { keep })).error, /was finished/);
  // The database knows it and the mark doesn't.
  const mark = `deleted/${mac.account}`;
  await w.env.FILES.put(mark, '{"at":1,"done":false}');
  assert.match((await run(w, { keep })).error, /was finished/);
  await putBack(w, then);
  equal((await run(w, { keep })).error, null);
  await w.env.FILES.put(mark, '{"at":1,"done":true}');
  assert.match((await run(w, { keep })).error, /was finished/);
});

test("accounts whose keys came after that time are named", async () => {
  const w = await site();
  const mac = await w.start();
  await mac.save(FILE, 0);
  assert.match((await run(w)).said, /but no keys: 0\n/);
  await w.start(EVE);
  await w.sql("UPDATE account SET key_set = NULL");
  const { said } = await run(w);
  assert.match(said, new RegExp(`but no keys: 1\n  ${mac.account}\n`));
  // Not one that is deleted again.
  await w.env.FILES.put(`deleted/${mac.account}`, '{"at":1,"done":true}');
  assert.match((await run(w)).said, /but no keys: 0\n/);
});

test("a database from before the tables is said in words", async () => {
  const w = await site();
  await w.sql("ALTER TABLE site DROP COLUMN restored");
  assert.match((await run(w)).error, /migrations-accounts\/ that are newer/);
  w.env.ACCOUNTS = {
    prepare: () => {
      throw new Error("no answer");
    },
  };
  equal((await run(w)).error, "no answer");
});

test("nothing is changed while the site is open, or a question is", async () => {
  const w = await site();
  const mac = await w.start();
  await mac.save(FILE, 0);
  const before = async (options, why) => {
    const was = await everything(w);
    const { error, said } = await run(w, { yes: true, ...options });
    assert.match(error, why);
    equal(await everything(w), was);
    return said;
  };
  await before({}, /isn't closed/);
  // Opened again while it waited.
  let asked = 0;
  await before({ isClosed: async () => ++asked === 1 }, /isn't closed/);
  w.env.ACCOUNTS_CLOSED = "1";
  await w.env.FILES.put(
    `deleted/${mac.account}`,
    `{"at":${START},"done":false}`,
  );
  const said = await before({}, /first decide/);
  assert.match(said, /begun at 2027-01-04T10:00Z/);
  assert.match(said, /is there, a device last seen on 2027-01-04/);
  assert.match(said, /newest file in the bucket came at 2027-01-04T10:00Z/);
  await before({ delete: [id(9)] }, /Nothing is to be decided/);
  // Not known before it waited.
  const mark = `deleted/${mac.account}`;
  const begun = w.files.get(mark);
  w.files.delete(mark);
  const pause = async () => w.files.set(mark, begun);
  const { error } = await run(w, { yes: true, pause });
  assert.match(error, /something is open now/);
  equal((await w.rows("session")).length, 1);
  // Database or bucket of another site.
  await w.sql("UPDATE site SET name = 'staging'");
  await before({}, /don't both say/);
  await w.sql("UPDATE site SET name = 'live'");
  await w.env.FILES.put("site", '{"site":"staging","restored":0}');
  await before({}, /don't both say/);
  await w.env.FILES.put("site", '{"site":"live"}');
  await before({}, /no number/);
});

test("a deletion nobody knows the end of is kept or finished, as the operator says", async () => {
  for (const answer of ["keep", "delete"]) {
    const w = await site({ ACCOUNTS_CLOSED: "" });
    const mac = await w.start();
    await mac.save(FILE, 0);
    const mark = `deleted/${mac.account}`;
    await w.env.FILES.put(mark, `{"at":${START},"done":false}`);
    w.env.ACCOUNTS_CLOSED = "1";
    const { error } = await run(w, { yes: true, [answer]: [mac.account] });
    equal(error, null);
    delete w.env.ACCOUNTS_CLOSED;
    if (answer === "keep") {
      equal([w.files.has(mark), (await w.rows("account")).length], [false, 1]);
      continue;
    }
    equal(JSON.parse(Buffer.from(w.files.get(mark).bytes)), {
      at: START,
      done: true,
    });
    equal(await w.rows("account"), []);
    await cleanUp(w.env, w.now);
    equal([...w.files.keys()].sort(), [mark, "site"]);
  }
});

test("files of an account nobody knows go only if the operator says so", async () => {
  const w = await site({ ACCOUNTS_CLOSED: "1" });
  const strange = "f".repeat(32);
  await w.env.FILES.put(`files/${strange}/${FILE}/${id(3)}`, "x");
  equal((await run(w, { yes: true })).error, null);
  equal((await w.rows("gone")).length, 0);
  equal((await run(w, { yes: true, delete: [strange] })).error, null);
  delete w.env.ACCOUNTS_CLOSED;
  await cleanUp(w.env, w.now);
  equal([...w.files.keys()].sort(), [`deleted/${strange}`, "site"]);
});

test("a deletion the database knows of is no question, and its files are nobody's news", async () => {
  const w = await site({ ACCOUNTS_CLOSED: "1" });
  const [known, begun] = ["e".repeat(32), "f".repeat(32)];
  await w.sql("INSERT INTO gone (account_id, at) VALUES (?1, 1)", known);
  for (const account of [known, begun])
    await w.env.FILES.put(`files/${account}/${FILE}/${id(3)}`, "x");
  // Without its mark, and with one that was never finished.
  assert.match((await run(w)).said, /with files: 1\n[^]*decided: 0$/m);
  for (const account of [known, begun])
    await w.env.FILES.put(`deleted/${account}`, '{"at":1,"done":false}');
  const { said } = await run(w);
  assert.match(said, /with files: 0\n/);
  assert.match(said, /decided: 1\n/);
  assert.ok(said.includes(`${begun}: a deletion was begun`));
});

test("the number never goes below the database's own", async () => {
  const w = await site({ ACCOUNTS_CLOSED: "1" });
  await w.sql("UPDATE site SET restored = 1000000");
  equal((await run(w, { yes: true })).error, null);
  equal(bucketSite(w).restored, 1_000_000);
});

test("stopped halfway it is still closed to everybody, and can be run again", async () => {
  const w = await site();
  const mac = await w.start();
  await mac.save(FILE, 0);
  w.env.ACCOUNTS_CLOSED = "1";
  const { put } = w.env.FILES;
  w.env.FILES.put = async () => {
    throw new Error("no answer");
  };
  equal((await run(w, { yes: true })).error, "no answer");
  w.env.FILES.put = put;
  delete w.env.ACCOUNTS_CLOSED;
  const again = await w.add(mac);
  equal(word(await again.changes()), [503, "not-available"]);
  w.env.ACCOUNTS_CLOSED = "1";
  equal((await run(w, { yes: true })).error, null);
  equal((await w.rows("site"))[0].restored, bucketSite(w).restored);
  // Each time the number goes up, also within the same hour.
  const { restored } = bucketSite(w);
  await run(w, { yes: true });
  equal(bucketSite(w).restored, restored + 1);
});

test("a missing file is said, and it is for the operator to open the site", async () => {
  const w = await site();
  const mac = await w.start();
  for (const n of [1, 2]) await mac.save(id(n), 0);
  await w.env.FILES.delete(
    [...w.files.keys()].find((name) => name.includes(id(2))),
  );
  w.env.ACCOUNTS_CLOSED = "1";
  const { said } = await run(w, { yes: true });
  assert.match(said, new RegExp(`item ${id(2)}, version 1`));
  assert.ok(!said.includes(id(1)));
  assert.match(said, /is it all right/);
  assert.doesNotMatch(said, /can be opened/);
});

test("more files and rows than one page", async () => {
  const w = await site();
  const mac = await w.start();
  await mac.save(FILE, 0);
  await w.sql(
    `WITH RECURSIVE n(i) AS (SELECT 100 UNION ALL SELECT i + 1 FROM n WHERE i < 10199)
      INSERT INTO item (account_id, id, version, seq, state, key, save, size, changed_at)
      SELECT ?1, printf('%032x', i), 1, i, 'there', 'k', 's', 1, 0 FROM n`,
    mac.account,
  );
  for (let n = 100; n < 2600; n++)
    await w.env.FILES.put(`files/${mac.account}/${id(n)}/s`, "x");
  const { said } = await run(w);
  const missing = 10_100 - 2500;
  assert.match(said, new RegExp(`isn't in the bucket: ${missing}\n`));
  assert.match(said, /no row names: 0\n/);
});

test("the arguments are a site, its database and ids of accounts", () => {
  const D = "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b";
  const A = "a".repeat(32);
  equal(readArgs(["live", "--database", D, "--keep", A]), {
    site: "live",
    database: D,
    yes: false,
    answers: { delete: new Set(), keep: new Set([A]) },
  });
  for (const args of [
    [],
    ["live"],
    ["elsewhere", "--database", D],
    ["toString", "--database", D],
    ["live", "staging", "--database", D],
    ["live", "--database", "faden-accounts"],
    ["live", "--database", D, "--delete", "ada@example.com"],
    ["live", "--database", D, "--delete", A, "--keep", A],
    ["live", "--database", D, "--force"],
  ])
    assert.throws(() => readArgs(args), /^Error: Use: /);
});
