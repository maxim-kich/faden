// What a device keeps of an account, and what may change in it.
// tests/browser/account-store.spec.ts has the database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { loadChanged, loadTs } from "./load-ts.js";

const K = await loadTs("core/account/kept.ts");

const hex = (byte, bytes) => byte.repeat(bytes);
const ACCOUNT = hex("a1", 16);
const OTHER = hex("a2", 16);
const SET = hex("51", 16);
const SET_2 = hex("52", 16);
const TOKEN = hex("71", 32);
const TOKEN_2 = hex("72", 32);
const KEY = new Uint8Array(32).fill(7);
/** A locked account key with this number; `byte` stands for the rest. */
const locked = (number, byte = 0) => {
  const bytes = new Uint8Array(97).fill(byte);
  bytes[0] = 1;
  new DataView(bytes.buffer).setUint32(1, number);
  return bytes;
};
const nothing = { session: null, keys: new Map(), asked: null };
const device = (token = TOKEN, account = ACCOUNT) => ({
  account,
  device: hex("d1", 16),
  token,
  email: "writer@example.org",
});
const run = (kept, ...rules) =>
  rules.reduce((now, rule) => {
    const next = rule(now);
    assert.equal(typeof next, "object", `refused: ${next}`);
    return next;
  }, kept);
const signedIn = run(nothing, K.signedIn(null, device()));
const ready = run(
  signedIn,
  K.firstKeys(TOKEN, SET, KEY, locked(1)),
  K.serverNamed(TOKEN, SET),
  K.serverHas(TOKEN, SET, locked(1)),
);
/** As it comes back from the database. */
const again = (kept) =>
  K.readKept(
    new Map(
      [...K.recordsOf(kept)].map(([name, r]) => [
        name,
        structuredClone(K.stored(r)),
      ]),
    ),
  );

test("what is kept comes back as it was", () => {
  const asked = {
    attempt: hex("e1", 32),
    email: "writer@example.org",
    at: 5,
  };
  const all = run(ready, K.asking(asked), K.signedOut(TOKEN));
  assert.deepEqual(again(all), all);
  assert.deepEqual(again(nothing), nothing);
});

test("the writer's name is kept with the sign-in, which is as good without one or with a damaged one", () => {
  const name = { firstName: "Ada", lastName: "Lovelace" };
  const named = run(ready, K.nameCame(TOKEN, name));
  assert.deepEqual(again(named), named);
  assert.deepEqual(run(named, K.nameCame(TOKEN, undefined)), named);
  assert.equal(K.nameCame(TOKEN_2, name)(named), "changed");
  for (const bad of [5, null, { firstName: "Ada" }, { ...name, lastName: "" }])
    assert.deepEqual(
      again({ ...ready, session: { ...ready.session, name: bad } }),
      ready,
    );
});

test("a newer Faden's records and damaged ones are told apart", () => {
  const good = new Map(
    [...K.recordsOf(ready)].map(([name, r]) => [name, K.stored(r)]),
  );
  const name = `key.${SET}`;
  const damaged = {
    "a short key": [name, { ...good.get(name), key: new Uint8Array(31) }],
    "a key as text": [name, { ...good.get(name), key: "7".repeat(32) }],
    "a set that isn't one": ["key.x", good.get(name)],
    "no token": ["session", { ...good.get("session"), token: undefined }],
    "no format": ["session", K.recordsOf(ready).get("session")],
    nothing: ["session", null],
    "an unknown name": ["other", { format: 1 }],
  };
  for (const [what, entry] of Object.entries(damaged))
    assert.equal(K.readKept(new Map([...good, entry])), "damaged", what);
  const newer = new Map([...good, ["other", { format: 2 }], ["session", null]]);
  assert.equal(K.readKept(newer), "newer");
});

test("a code request that can't be read counts as none, and hides nothing else", () => {
  const withKeys = run(signedIn, K.firstKeys(TOKEN, SET, KEY, locked(1)));
  const stored = new Map(
    [...K.recordsOf(withKeys)].map(([name, one]) => [name, K.stored(one)]),
  );
  const good = K.readKept(stored);
  assert.equal(good.keys.size, 1);
  stored.set("asked", { format: 1, attempt: "zz" });
  assert.deepEqual(K.readKept(stored), good);
  stored.set("asked", { format: 2 });
  assert.equal(K.readKept(stored), "newer");
  stored.set("asked", { format: 1, attempt: "zz" });
  stored.set("other", { format: 1 });
  assert.equal(K.readKept(stored), "damaged");
});

test("a code is awaited for ten minutes, whatever the clock does", () => {
  const at = 1_000_000_000;
  const kept = run(nothing, K.asking({ email: "w@example.org", at }));
  assert.equal(K.awaited(kept, at), kept.asked);
  assert.equal(K.awaited(kept, at + K.CODE_LASTS - 1), kept.asked);
  assert.equal(K.awaited(kept, at + K.CODE_LASTS), null);
  assert.equal(K.awaited(kept, at - 1), null, "the clock was set back");
  assert.equal(K.awaited(nothing, at), null);
});

test("only the code that is still awaited signs in", () => {
  const asked = { attempt: hex("e1", 32), email: "w@example.org", at: 5 };
  const kept = run(nothing, K.asking(asked));
  const enter = K.signedIn(asked.attempt, device());
  assert.equal(run(kept, enter).asked, null);
  assert.equal(enter(nothing), "changed", "gone back, or signed out");
  const next = K.asking({ ...asked, attempt: hex("e2", 32) });
  assert.equal(enter(run(kept, next)), "changed", "asked again");
});

test("of two tabs signing in, the second is refused", () => {
  assert.equal(K.signedIn(null, device(TOKEN_2))(signedIn), "changed");
});

test("signed out by the server: only its own token goes, and no key", () => {
  assert.equal(K.signedOut(TOKEN_2)(ready), ready, "a late answer");
  const out = run(ready, K.signedOut(TOKEN));
  assert.equal(out.session.token, null);
  assert.equal(out.session.email, "writer@example.org");
  assert.equal(out.keys, ready.keys);
  const back = run(out, K.signedIn(null, device(TOKEN_2)));
  assert.equal(back.session.set, null, "asked again");
  assert.equal(back.keys, ready.keys);
});

test("another account leaves the keys of the first", () => {
  const kept = run(
    ready,
    K.signedOut(TOKEN),
    K.signedIn(null, device(TOKEN_2, OTHER)),
    K.firstKeys(TOKEN_2, SET_2, KEY, locked(1)),
  );
  assert.deepEqual([...kept.keys.keys()], [SET, SET_2]);
  assert.equal(kept.keys.get(SET), ready.keys.get(SET));
  assert.equal(kept.keys.get(SET_2).account, OTHER);
});

test("first keys: only one, and never beside others", () => {
  const first = run(signedIn, K.firstKeys(TOKEN, SET, KEY, locked(1)));
  const { taken, recovery } = first.keys.get(SET);
  assert.deepEqual([taken, recovery], [false, null]);
  const second = K.firstKeys(TOKEN, SET_2, KEY, locked(1, 2));
  assert.equal(second(first), "there", "another tab");
  const named = run(signedIn, K.serverNamed(TOKEN, SET));
  assert.equal(second(named), "there", "the server has some");
  assert.equal(second(nothing), "changed");
});

test("keys the server never took go once it has others", () => {
  const first = run(signedIn, K.firstKeys(TOKEN, SET, KEY, locked(1)));
  assert.equal(run(first, K.serverNamed(TOKEN, SET_2)).keys.size, 0);
  assert.equal(run(first, K.serverNamed(TOKEN, null)).keys.size, 1);
  // Those it took stay, whatever it says now.
  for (const set of [SET_2, null]) {
    const kept = run(ready, K.serverNamed(TOKEN, set));
    assert.equal(kept.session.set, set ?? SET, "the name of those to put back");
    assert.deepEqual(kept.keys, ready.keys);
  }
  assert.equal(K.serverNamed(TOKEN_2, SET_2)(ready), "changed");
});

test("nothing that ends after a sign-out brings a key back", () => {
  const late = [
    K.keysCame(TOKEN, SET, KEY, locked(1)),
    K.firstKeys(TOKEN, SET, KEY, locked(1)),
    K.newRecovery(TOKEN, SET, locked(2)),
    K.serverHas(TOKEN, SET, locked(1)),
    K.serverNamed(TOKEN, SET),
  ];
  const other = run(nothing, K.signedIn(null, device(TOKEN_2, OTHER)));
  for (const rule of late)
    for (const kept of [nothing, other]) assert.equal(rule(kept), "changed");
});

test("a late word on a recovery key counts for nothing once signed out", () => {
  const out = run(
    signedIn,
    K.firstKeys(TOKEN, SET, KEY, locked(1)),
    K.signedOut(TOKEN),
  );
  assert.equal(K.serverHas(TOKEN, SET, locked(1))(out), "changed");
  // It waits, and is sent again after the next sign-in.
  const { taken, toSend } = out.keys.get(SET);
  assert.deepEqual([taken, toSend], [false, locked(1)]);
});

test("one account's sign-in never changes another's keys", () => {
  const other = run(
    ready,
    K.signedOut(TOKEN),
    K.signedIn(null, device(TOKEN_2, OTHER)),
  );
  for (const rule of [K.newRecovery, K.serverHas])
    assert.equal(rule(TOKEN_2, SET, locked(2))(other), "changed");
});

test("keys from another device", () => {
  const kept = run(signedIn, K.keysCame(TOKEN, SET, KEY, locked(3)));
  assert.equal(kept.session.set, SET);
  assert.deepEqual(kept.keys.get(SET), {
    account: ACCOUNT,
    key: KEY,
    recovery: locked(3),
    toSend: null,
    taken: true,
  });
  // Added once more: what waits to be sent stays.
  const waiting = run(
    kept,
    K.newRecovery(TOKEN, SET, locked(4)),
    K.keysCame(TOKEN, SET, KEY, locked(3)),
  );
  assert.deepEqual(waiting.keys.get(SET).toSend, locked(4));
});

test("a new recovery key: one at a time, until the server has it", () => {
  const mine = locked(2, 1);
  const waiting = run(ready, K.newRecovery(TOKEN, SET, mine));
  const of = (kept) => kept.keys.get(SET);
  assert.deepEqual(of(waiting).recovery, locked(1), "the old one counts");
  assert.equal(K.toServer(of(waiting)), mine);
  assert.equal(K.newRecovery(TOKEN, SET, locked(2, 9))(waiting), "waiting");
  run(waiting, K.newRecovery(TOKEN, SET, locked(2, 1)));

  const after = (number, byte) => {
    const { recovery, toSend } = of(
      run(waiting, K.serverHas(TOKEN, SET, locked(number, byte))),
    );
    return { recovery, toSend };
  };
  // Taken; another device's with the same number, or a higher one.
  for (const [number, byte] of [
    [2, 1],
    [2, 9],
    [3, 9],
  ])
    assert.deepEqual(after(number, byte), {
      recovery: locked(number, byte),
      toSend: null,
    });
  // Not there yet.
  assert.deepEqual(after(1, 0), { recovery: locked(1), toSend: mine });
});

test("a new recovery key isn't stored if one as new is known by now", () => {
  const kept = run(ready, K.serverHas(TOKEN, SET, locked(2, 9)));
  for (const number of [1, 2])
    assert.equal(K.newRecovery(TOKEN, SET, locked(number))(kept), "older");
  run(kept, K.newRecovery(TOKEN, SET, locked(3)));
});

test("what the writer has to be told: that their own code isn't valid first", () => {
  const notice = (kept) => kept.session.notice;
  const other = (number) => K.serverHas(TOKEN, SET, locked(number, 9));
  assert.equal(notice(ready), null);
  assert.equal(notice(run(ready, other(2))), "replaced");
  assert.equal(notice(run(ready, other(2), other(2))), "replaced");
  assert.equal(notice(run(ready, other(2), K.told("replaced"))), null);
  // It would be read as said of the one made after it.
  const after = K.newRecovery(TOKEN, SET, locked(3));
  assert.equal(notice(run(ready, other(2), after)), null);
  const mine = K.newRecovery(TOKEN, SET, locked(2));
  const beaten = run(ready, mine, other(2));
  assert.equal(notice(beaten), "refused");
  assert.equal(notice(run(beaten, other(3))), "refused");
  assert.equal(
    notice(run(ready, mine, K.serverHas(TOKEN, SET, locked(2)))),
    null,
  );
});

test("an older one on the server, as after a restore, replaces nothing", () => {
  const kept = run(
    ready,
    K.serverHas(TOKEN, SET, locked(5)),
    K.serverHas(TOKEN, SET, locked(4)),
  );
  assert.deepEqual(K.toServer(kept.keys.get(SET)), locked(5));
});

test("the writing and what is kept of an account don't know each other", () => {
  const src = new URL("../src/", import.meta.url);
  const allowed =
    /^(\.\/\w+|\.\.\/(ownDatabase|waitlistForm)|\.\.\/\.\.\/(core\/account\/\w+|keys\/index|flags|desktop))$/;
  // Sync stands between the two: it uses the account, and nothing that keeps
  // the writing. Nothing else uses sync yet.
  const ofSync =
    /^(\.\/\w+|\.\.\/(account\/\w+|ownDatabase)|\.\.\/\.\.\/(core\/((account|sync)\/\w+|pause)|keys\/index|sync\/\w+|types))$/;
  // The account's screens, what the start loads of them, and the one place
  // where sync is given what it reads of the writing. And what only looks for
  // sync's database, by its name. `syncNews` takes only types of it.
  const ofScreens =
    /^(ui[/\\]account[/\\]\w+|flagged|sync(Writing|News)|platform[/\\]syncHere)\.tsx?$/;
  for (const file of readdirSync(src, { recursive: true })) {
    if (!/\.tsx?$/.test(file) || ofScreens.test(file)) continue;
    const [, part] =
      /^(?:core|platform)[/\\](account|sync)[/\\]/.exec(file) ?? [];
    const code = readFileSync(new URL(file.replaceAll("\\", "/"), src), "utf8");
    for (const [, name] of code.matchAll(/(?:from|import\() ?"([^"]+)"/g)) {
      const says = `${file} imports ${name}`;
      if (part) assert.match(name, part === "sync" ? ofSync : allowed, says);
      else assert.doesNotMatch(name, /\/(account|sync)\//, says);
      // What both use reaches nothing else, so not the writing either.
      if (/ownDatabase\.ts$/.test(file)) assert.equal(name, "idb-keyval", says);
    }
  }
});

test("the start loads accounts only where they are on, and then not their keys", () => {
  const read = (file) =>
    readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  const flagged = read("flagged.ts");
  assert.deepEqual(
    [...flagged.matchAll(/^(?:import|\}) .*"(.*account.*)";$/gm)].map(
      (m) => m[1],
    ),
    ["./platform/account/on", "./platform/account/start"],
  );
  assert.match(
    flagged,
    /const loadAccounts = \(\) =>\s+\(loadingAccounts \?\?= loadWithStyles\(\s*\(\) => import\("\.\/ui\/account\/accounts"\)/,
  );
  // What loads with it, as far as it reaches.
  const seen = new Set();
  const follow = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = read(file);
    for (const [, name] of code.matchAll(
      /^(?:import|export|\}) (?!type ).*?from "(\.[^"]+)";$/gm,
    )) {
      const at = path.posix.join(path.posix.dirname(file), name);
      if (!/^(core|platform|ui|keys)\/(account\/)?/.test(at)) continue;
      const found = [".ts", ".tsx"].find((end) =>
        existsSync(new URL(`../src/${at}${end}`, import.meta.url)),
      );
      if (found) follow(at + found);
    }
  };
  follow("ui/account/accounts.tsx");
  assert.ok(seen.has("platform/account/who.ts"));
  assert.deepEqual(
    [...seen].filter((file) =>
      /^keys\/|account\/(account|keys|adding|connection|SignIn|AccountMenu)\./.test(
        file,
      ),
    ),
    [],
  );
});

test("accounts are on by their flag, an invitation's link or a sign-in, and never in the desktop app", async (t) => {
  globalThis.window ??= {};
  window.addEventListener ??= () => {};
  const before = ["location", "history", "localStorage"].map((name) => [
    name,
    Object.getOwnPropertyDescriptor(globalThis, name),
  ]);
  t.after(() => {
    for (const [name, was] of before)
      if (was) Object.defineProperty(globalThis, name, was);
      else delete globalThis[name];
  });
  let turn = 0;
  const offered = (flags, desktop) =>
    flags === "invited" && desktop === "undefined";
  const on = async (flags, desktop, { hash = "", mark = null } = {}) => {
    const set = (name, value) =>
      Object.defineProperty(globalThis, name, { value, configurable: true });
    set("location", { hash, href: hash, search: "" });
    set("history", { state: null, replaceState: () => {} });
    set("localStorage", {
      getItem: (key) => (key === "faden.account" ? mark : null),
    });
    const { accountsOn, signInOffered } = await loadChanged(
      "platform/account/on.ts",
      [
        {
          path: "flags.ts",
          from: 'typeof __FADEN_FLAGS__ === "string" ? __FADEN_FLAGS__ : ""',
          to: JSON.stringify(flags),
        },
        { path: "desktop.ts", from: "window.fadenDesktop", to: desktop },
        // Each start reads the mark anew.
        {
          path: "platform/account/start.ts",
          from: "let here: boolean | undefined;",
          to: `let here: boolean | undefined; export const start = ${turn++};`,
        },
      ],
    );
    // Whoever has them can also sign in.
    assert.equal(signInOffered, accountsOn || offered(flags, desktop));
    return accountsOn;
  };
  assert.equal(await on("accounts", "undefined"), true);
  assert.equal(await on("accounts", "{}"), false);
  assert.equal(await on("", "undefined"), false);
  assert.equal(await on("invited", "undefined"), false);
  assert.equal(await on("invited", "{}"), false);
  const link = { hash: "#sign-in=ada%40example.org" };
  assert.equal(await on("invited", "undefined", link), true);
  const signedIn = { mark: "1" };
  assert.equal(await on("invited", "undefined", signedIn), true);
  for (const used of [link, signedIn]) {
    assert.equal(await on("invited", "{}", used), false);
    assert.equal(await on("", "undefined", used), false);
    assert.equal(await on("accounts", "undefined", used), true);
  }
});

test("of a damaged sign-in: what it still says, and whether every key is whole", () => {
  const stored = (kept) =>
    new Map([...K.recordsOf(kept)].map(([name, r]) => [name, K.stored(r)]));
  const whole = stored(ready);
  assert.equal(K.damagedSignIn(whole), null, "nothing is damaged");
  const session = { ...whole.get("session"), device: 3 };
  const damaged = new Map([...whole, ["session", session]]);
  assert.equal(K.readKept(damaged), "damaged");
  assert.equal(K.damagedSignIn(damaged), "session");
  assert.deepEqual(K.leftOf(damaged), {
    token: TOKEN,
    email: "writer@example.org",
  });
  for (const nothing of [null, 3, { token: "zz", email: 4 }])
    assert.deepEqual(K.leftOf(new Map([["session", nothing]])), {
      token: null,
      email: "",
    });
  damaged.set(`key.${SET}`, { format: 1 });
  assert.equal(K.damagedSignIn(damaged), null, "a key is damaged too");
  assert.equal(
    K.damagedSignIn(new Map([...whole, ["session", { format: 2 }]])),
    null,
    "a newer Faden's",
  );
});
