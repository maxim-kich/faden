// The writer's name in the account: copied from the waitlist's database, told
// to the account's own devices, and kept there with the sign-in.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { accountTables } from "../server/account.js";
import { openD1 } from "../server/d1.js";
import { ADA, codeIn, MINUTE, site } from "./account-site.js";
import { device } from "./account-app.js";

const EVE = "eve@example.com";
const NAME = { firstName: "Ada", lastName: "Lovelace" };
const folder = new URL("../cloudflare/migrations/", import.meta.url);
const tables = readdirSync(folder)
  .sort()
  .map((name) => readFileSync(new URL(name, folder), "utf8"));
/** The waitlist's database of `name`, with `join` to add an entry. */
function waitlist(name = "live") {
  const db = openD1([...tables, `INSERT INTO site (name) VALUES ('${name}')`]);
  let asked = 0;
  return {
    ...db,
    prepare: (sql) => (asked++, db.prepare(sql)),
    asked: () => asked,
    run: (sql, ...values) =>
      db
        .prepare(sql)
        .bind(...values)
        .run(),
    join(email, { firstName, lastName } = NAME, confirmed = "2027-01-01") {
      return this.run(
        "INSERT INTO waitlist (email, first_name, last_name, added_at, source, confirmed_at) VALUES (?1, ?2, ?3, '2027-01-01', 'web', ?4)",
        ...[email, firstName, lastName, confirmed],
      );
    },
  };
}
const ask = async (w, { token }) => {
  const [status, body] = await w.ask("GET", "", null, { token });
  assert.equal(status, 200);
  return body.name;
};

test("an account has the name of its confirmed entry, and keeps it", async () => {
  const list = waitlist();
  await list.join(ADA);
  const w = site({ WAITLIST: list });
  const mac = await w.join(ADA);
  const eve = await w.join(EVE);
  assert.deepEqual(await ask(w, mac), NAME);
  const [row] = (await w.rows("account")).filter((a) => a.email === ADA);
  assert.deepEqual([row.first_name, row.last_name], ["Ada", "Lovelace"]);
  // The list isn't asked again, and may let go of the entry.
  await list.run("DELETE FROM waitlist");
  const before = list.asked();
  assert.deepEqual(await ask(w, mac), NAME);
  assert.equal(list.asked(), before);
  // Nobody else is told, and no email has it.
  assert.equal(await ask(w, eve), undefined);
  assert.ok(!JSON.stringify(await w.sent()).includes("Lovelace"));
  const { account } = mac;
  await w.ask("POST", "/delete", { account }, { token: mac.token });
  await w.sent();
  assert.ok(!JSON.stringify(await w.rows("account")).includes("Lovelace"));
  assert.ok(!JSON.stringify(w.mails).includes("Lovelace"));
  const [status, left] = await w.ask("GET", "", null, { token: mac.token });
  assert.deepEqual([status, left], [401, { error: "signed-out" }]);
});

test("only a confirmed entry counts, as soon as it is one", async () => {
  const list = waitlist();
  await list.join(ADA, NAME, null);
  const w = site({ WAITLIST: list });
  const mac = await w.join(ADA);
  assert.equal(await ask(w, mac), undefined);
  await list.run("UPDATE waitlist SET confirmed_at = '2027-01-02'");
  assert.deepEqual(await ask(w, mac), NAME);
});

test("no list, another site's, one that can't be asked, or a name it wouldn't take: the account answers without", async () => {
  const other = waitlist("staging");
  const long = waitlist();
  const broken = {
    prepare() {
      throw new Error("D1_ERROR");
    },
  };
  const never = () => new Promise(() => {});
  const silent = { prepare: () => ({ all: never, first: never }) };
  await other.join(ADA);
  await long.join(ADA, { ...NAME, lastName: "x".repeat(101) });
  for (const WAITLIST of [undefined, other, long, broken, silent]) {
    const w = site({ WAITLIST });
    const mac = await w.join(ADA);
    const before = performance.now();
    const [status, body] = await w.ask("GET", "", null, { token: mac.token });
    assert.ok(performance.now() - before < 3000);
    const { account, device } = mac;
    assert.deepEqual([status, body], [200, { account, device, keys: null }]);
    const [row] = await w.rows("account");
    assert.deepEqual([row.first_name, row.last_name], [null, null]);
  }
});

test("before the database has the columns everything else works", async () => {
  const list = waitlist();
  await list.join(ADA);
  const ACCOUNTS = openD1([
    ...accountTables().slice(0, 3),
    "INSERT INTO site (name) VALUES ('live')",
  ]);
  const w = site({ WAITLIST: list, ACCOUNTS });
  const mac = await w.join(ADA);
  assert.equal(await ask(w, mac), undefined);
  await ACCOUNTS.prepare(accountTables()[3].match(/ALTER[^;]+/g)[0]).run();
  await ACCOUNTS.prepare(accountTables()[3].match(/ALTER[^;]+/g)[1]).run();
  assert.deepEqual(await ask(w, mac), NAME);
});

// ---- On the device ----

async function signIn(w, d, email = ADA) {
  await w.invite(email);
  w.now += MINUTE;
  await d.askForCode(email, w.now);
  const code = codeIn((await w.sent()).at(-1).text);
  assert.deepEqual(await d.enterCode(code, w.now), { is: "ok" });
}
const nameOn = async (d) => (await d.whoIsHere()).who.name;

test("each device of the account knows the name, also one that was signed in before", async () => {
  const list = waitlist();
  const w = site({ WAITLIST: list });
  const mac = await device(w);
  const phone = await device(w);
  await signIn(w, mac);
  await signIn(w, phone);
  await mac.checkKeys();
  assert.equal(await nameOn(mac), undefined);
  await list.join(ADA);
  for (const d of [mac, phone]) {
    const { state } = (await d.whoIsHere()).who;
    await d.checkKeys();
    assert.deepEqual(await nameOn(d), NAME);
    // The app doesn't ask again because of it.
    assert.equal((await d.whoIsHere()).who.state, state);
  }

  // A server that doesn't tell it takes nothing away, nor does signing in again.
  await w.db
    .prepare("UPDATE account SET first_name = NULL, last_name = NULL")
    .run();
  await list.run("DELETE FROM waitlist");
  await mac.checkKeys();
  assert.deepEqual(await nameOn(mac), NAME);
  await w.db.prepare("DELETE FROM session").run();
  assert.deepEqual(await mac.checkKeys(), { is: "signed-out" });
  assert.deepEqual(await nameOn(mac), NAME);
  await signIn(w, mac);
  assert.deepEqual(await nameOn(mac), NAME);
  // Another account has its own, or none.
  await w.db.prepare("DELETE FROM session").run();
  await mac.checkKeys();
  await signIn(w, mac, EVE);
  assert.equal(await nameOn(mac), undefined);
});

test("what the server tells is checked: anything else is no name", async () => {
  const w = site();
  const d = await device(w);
  await signIn(w, d);
  for (const name of [
    "Ada",
    null,
    {},
    { ...NAME, lastName: " " },
    { ...NAME, firstName: 5 },
    { ...NAME, firstName: "x".repeat(101) },
  ]) {
    d.net = async (_asked, send) =>
      Response.json({ ...(await (await send()).json()), name });
    assert.equal((await d.checkKeys()).keys, "first");
    assert.equal(await nameOn(d), undefined, JSON.stringify(name));
  }
});
