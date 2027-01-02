// Adding a device, both sides: the app's code against the server's. The
// messages themselves are tested in tests/keys-pairing-cases.js.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { ADA, codeIn, MINUTE, site } from "./account-site.js";
import { device, lost, once, unanswered } from "./account-app.js";

const ready = { is: "ok", keys: "ready", notice: null };
const send = (_asked, go) => go();

async function signIn(w, d, email = ADA) {
  await w.invite(email);
  await d.askForCode(email, w.now);
  const code = codeIn((await w.sent()).at(-1).text);
  assert.deepEqual(await d.enterCode(code, w.now), { is: "ok" });
}
/** With `again`, the same two devices with nothing stored, at a new site:
 *  sooner than others. */
async function start(again) {
  const w = site();
  const { old, fresh } = again ?? {
    old: await device(w),
    fresh: await device(w),
  };
  for (const d of [old, fresh]) {
    Object.assign(d, { w, net: send });
    if (again) d.db().stored = new Map();
  }
  await signIn(w, old);
  const { save } = await old.newRecoveryKey();
  assert.deepEqual(await save(), ready);
  await signIn(w, fresh);
  return { w, old, fresh };
}
/** Sides still open would ask on and on after a test that failed. */
const open = [];
afterEach(() => open.splice(0).forEach((s) => s.stop()));
/** One side as a screen has it: what was shown, and `until` something is. */
function screen(d, press) {
  const s = { shown: [], hidden: false, leave: null, left: 0 };
  Object.assign(
    s,
    d[press]((view) => s.shown.push(view), {
      now: () => d.w.now,
      hidden: () => s.hidden,
      async wait() {
        await new Promise((resolve) => setImmediate(resolve));
        s.waited?.();
      },
      onLeave(stop) {
        s.leave = stop;
        return () => s.left++;
      },
    }),
  );
  open.push(s);
  s.until = async (is) => {
    // By the clock and not by turns: a busy machine is slow with the keys.
    for (const end = performance.now() + WAIT; performance.now() < end;) {
      const view = s.shown.find((v) => v.is === is);
      if (view) return view;
      if (s.shown.at(-1)?.is === "ended") break;
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.fail(`${press}: no ${is} in ${JSON.stringify(s.shown)}`);
  };
  s.kinds = () => s.shown.map((v) => v.is);
  return s;
}
const both = ({ old, fresh }) => [
  screen(old, "addAnotherDevice"),
  screen(fresh, "addThisDevice"),
];
/** The writer does all of it. */
async function add(all) {
  const [a, b] = both(all);
  const { digits } = await b.until("digits");
  await a.until("ready");
  assert.equal(a.type(digits), true);
  await a.until("added");
  await b.until("added");
  return [a, b];
}
/** Other digits than these. */
const other = (digits) => String((Number(digits) + 1) % 1e6).padStart(6, "0");
const keys = async (d) => [...(await d.readStore()).keys.values()];
/** The longest anything here is waited for. */
const WAIT = 10_000;
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
/** Waits until something is so. */
async function met(is) {
  for (const end = performance.now() + WAIT; performance.now() < end;) {
    if (await is()) return;
    await settled();
  }
  assert.fail(`never: ${is}`);
}
/** What a side ended with, once it has. */
async function ending(s) {
  for (const end = performance.now() + WAIT; performance.now() < end;) {
    if (s.shown.at(-1)?.is === "ended") return s.shown.at(-1).why;
    await settled();
  }
  assert.fail(`not over: ${JSON.stringify(s.shown)}`);
}
/** `d` asks nothing any more, once what was under way is over. */
async function quiet(d) {
  for (let i = 0; i < 50; i++) {
    const before = d.asked.length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (d.asked.length === before) return;
  }
  assert.fail("it asks on");
}
/** Once nothing of it is on the server any more. */
async function cleared(w) {
  for (const end = performance.now() + WAIT; performance.now() < end;) {
    if (!(await w.rows("pairing")).length) return;
    await settled();
  }
  assert.fail("a pairing is left");
}

test("a device is added, and can add another", async () => {
  const all = await start();
  const { w, old, fresh } = all;
  const [a, b] = await add(all);
  assert.deepEqual(a.kinds(), ["ready", "checking", "finishing", "added"]);
  assert.deepEqual(b.kinds(), ["digits", "finishing", "added"]);
  assert.equal(a.shown[0].name, "Device, browser");
  assert.deepEqual(await keys(fresh), await keys(old));
  assert.deepEqual(await fresh.checkKeys(), ready);
  await cleared(w);
  assert.deepEqual([a.left, b.left], [1, 1]);
  const third = await device(w);
  await signIn(w, third);
  await add({ old: fresh, fresh: third });
  assert.deepEqual(await keys(third), await keys(old));
});

test("the digits show before the other device is there, and can be typed there before it knows of this one", async () => {
  const all = await start();
  const b = screen(all.fresh, "addThisDevice");
  const { digits } = await b.until("digits");
  assert.match(digits, /^\d{6}$/);
  const a = screen(all.old, "addAnotherDevice");
  assert.equal(a.type("12345"), false);
  assert.equal(a.type(`${digits.slice(0, 3)} ${digits.slice(3)}`), true);
  // Once is enough.
  assert.equal(a.type(other(digits)), true);
  await b.until("added");
  await a.until("added");
  assert.deepEqual(a.kinds(), ["checking", "finishing", "added"]);
});

test("without the digits typed on the other device nothing comes", async () => {
  const all = await start();
  const [a, b] = both(all);
  await b.until("digits");
  await a.until("ready");
  await settled();
  const [{ message_2: answer }] = await all.w.rows("pairing");
  assert.equal(answer, null);
  b.stop();
  assert.deepEqual(b.shown.at(-1), { is: "ended", why: "stopped" });
  assert.equal(await ending(a), "gone");
  assert.deepEqual(await keys(all.fresh), []);
});

test("neither the digits nor the key are in a request, a log or an error", async (t) => {
  const all = await start();
  const sent = [];
  for (const d of [all.old, all.fresh])
    d.net = (asked, go, init) => {
      sent.push(asked, JSON.stringify(init));
      return go();
    };
  const said = ["log", "info", "warn", "error", "debug"].map((name) =>
    t.mock.method(console, name, () => {}),
  );
  const [a, b] = both(all);
  const { digits } = await b.until("digits");
  await a.until("ready");
  a.type(other(digits));
  await met(() => a.shown.at(-1).left === 2);
  a.type(digits);
  await b.until("added");
  const [{ key }] = await keys(all.old);
  const hex = (bytes) => Buffer.from(bytes).toString("hex");
  const secrets = [digits, other(digits)].flatMap((d) => [
    `"${d}"`,
    hex(Buffer.from(d)),
    Buffer.from(d).toString("base64"),
  ]);
  for (const secret of [...secrets, hex(key)])
    assert.ok(!sent.join("\n").includes(secret));
  assert.ok(sent.length > 10);
  assert.deepEqual(
    said.flatMap(({ mock }) => mock.calls),
    [],
  );
});

test("each request lost, unanswered, twice or refused for now: it goes on", async () => {
  const page = (status, body) => async () => new Response(body, { status });
  const nets = {
    lost,
    unanswered,
    twice: async (_asked, go) => (await go(), go()),
    wait: page(429, '{"error":"too-many"}'),
    closed: page(503, '{"error":"not-available"}'),
    "a web page": page(200, "<h1>Welcome</h1>"),
  };
  let all;
  for (const which of ["old", "fresh"])
    for (const [name, net] of Object.entries(nets)) {
      all = await start(all);
      // Every other request of this device, whatever it is.
      const seen = {};
      all[which].net = (asked, go) => {
        const kind = asked.replace(/[0-9a-f]{32}/, "id");
        seen[kind] = (seen[kind] ?? 0) + 1;
        return seen[kind] % 2 ? net(asked, go) : go();
      };
      await add(all);
      assert.deepEqual(await keys(all.fresh), await keys(all.old), name);
    }
});

test("the old device reads by id only once the server knows it", async () => {
  const all = await start();
  let known = false;
  let left = 3;
  all.old.net = async (asked, go) => {
    if (/^PUT .*\/2$/.test(asked)) {
      if (left-- > 0) return lost();
      known = true;
    } else if (/^GET \/pairing\/./.test(asked)) assert.ok(known);
    return go();
  };
  await add(all);
});

test("the answer to the key is missing and the pairing goes: it doesn't say added", async () => {
  const page = (status, body) => async () => new Response(body, { status });
  const nets = {
    lost,
    wait: page(429, '{"error":"too-many"}'),
    closed: page(503, '{"error":"not-available"}'),
    "a web page": page(200, "<h1>Welcome</h1>"),
  };
  let all;
  for (const [name, net] of Object.entries(nets)) {
    all = await start(all);
    const [a, b] = both(all);
    const { digits } = await b.until("digits");
    await a.until("ready");
    all.old.net = async (asked, go) => {
      if (!asked.endsWith("/4")) return go();
      all.old.net = send;
      const answer = await net(asked, go).catch(() => null);
      b.stop();
      await cleared(all.w);
      return answer ?? lost();
    };
    a.type(digits);
    assert.equal(await ending(a), "gone", name);
    assert.deepEqual(a.kinds(), ["ready", "checking", "finishing", "ended"]);
    assert.deepEqual(await keys(all.fresh), [], name);
  }
});

test("the new device has the key and is done before the other knows that it was sent: that one doesn't say added", async () => {
  const all = await start();
  const [a, b] = both(all);
  const { digits } = await b.until("digits");
  await a.until("ready");
  all.old.net = async (asked, go) => {
    if (!asked.endsWith("/4")) return go();
    all.old.net = send;
    await go();
    await b.until("added");
    await cleared(all.w);
    return lost();
  };
  a.type(digits);
  // The screen then says to go by what the new device says.
  assert.equal(await ending(a), "gone");
  assert.deepEqual(await keys(all.fresh), await keys(all.old));
});

test("the server's ten minutes are over before the key gets there: not added", async () => {
  const all = await start();
  const b = screen(all.fresh, "addThisDevice");
  await met(async () => (await all.w.rows("pairing")).length);
  all.w.now += 2 * MINUTE;
  const a = screen(all.old, "addAnotherDevice");
  const { digits } = await b.until("digits");
  await a.until("ready");
  all.old.net = async (asked, go) => {
    if (!asked.endsWith("/4")) return go();
    all.old.net = send;
    all.w.now += 8 * MINUTE;
    return lost();
  };
  a.type(digits);
  assert.equal(await ending(a), "gone");
  assert.ok(!a.kinds().includes("added"));
});

test("what was typed shows at once, also while a request is under way", async () => {
  const all = await start();
  const [a, b] = both(all);
  const { digits } = await b.until("digits");
  await a.until("ready");
  let go;
  const held = new Promise((resolve) => (go = resolve));
  const under = new Promise((resolve) => {
    all.old.net = once("GET ", async (_asked, send) => {
      resolve();
      await held;
      return send();
    });
  });
  await under;
  a.type(digits);
  assert.deepEqual(a.kinds(), ["ready", "checking"]);
  go();
  await a.until("added");
});

test("leaving the page: the server is told at once, and the next press works", async () => {
  const all = await start();
  const [a, b] = both(all);
  await b.until("digits");
  await a.until("ready");
  const { old } = all;
  let kept = false;
  old.net = (asked, go, init) => {
    if (asked.startsWith("DELETE")) kept = init.keepalive;
    return go();
  };
  a.leave();
  assert.match(old.asked.at(-1), /^DELETE /, "before the page is gone");
  assert.ok(kept);
  assert.equal(await ending(b), "gone");
  old.net = send;
  await add(all);
});

test("gone before the key was sent: not added", async () => {
  const all = await start();
  const [a, b] = both(all);
  const { digits } = await b.until("digits");
  await a.until("ready");
  all.old.net = async (asked, go) => {
    if (asked.endsWith("/4"))
      await all.w.db.prepare("DELETE FROM pairing").run();
    return go();
  };
  a.type(digits);
  assert.equal(await ending(a), "gone");
  assert.ok(!a.kinds().includes("added"));
  assert.deepEqual(await keys(all.fresh), []);
});

test("a server that changes a message gets nowhere", async () => {
  for (const number of [1, 2, 3, 4])
    // In the middle, and the last byte.
    for (const at of [20, -1]) {
      const all = await start();
      const change = async (_asked, go) => {
        const answer = await go();
        const body = await answer
          .clone()
          .json()
          .catch(() => ({}));
        const other = (hex) => {
          const list = [...hex];
          const i = at < 0 ? list.length + at : at;
          list[i] = list[i] === "0" ? "1" : "0";
          return list.join("");
        };
        if (body.message && number === 1) body.message = other(body.message);
        if (body.messages?.[number - 1])
          body.messages[number - 1] = other(body.messages[number - 1]);
        return new Response(
          answer.status === 204 ? null : JSON.stringify(body),
          { status: answer.status },
        );
      };
      all.old.net = all.fresh.net = change;
      const [a, b] = both(all);
      const last = (s) => s.shown.at(-1);
      const { digits } = await b.until("digits");
      // The right ones, as often as they may be typed.
      const end = performance.now() + WAIT;
      while (performance.now() < end && last(b).is !== "ended") {
        if (last(a)?.is === "ready") a.type(digits);
        if (last(a)?.is === "ended") b.stop();
        await new Promise((resolve) => setImmediate(resolve));
      }
      assert.equal(last(b).is, "ended", `${number}`);
      if (number !== 4) assert.ok(!a.kinds().includes("finishing"));
      assert.deepEqual(await keys(all.fresh), [], `${number}`);
    }
});

test("wrong digits: told, and the new device goes on with the same ones", async () => {
  const all = await start();
  const [a, b] = both(all);
  const { digits } = await b.until("digits");
  await a.until("ready");
  assert.equal(a.type("12"), false);
  const wrong = async (left) => {
    a.type(other(digits));
    while (a.shown.at(-1).left !== left) {
      assert.notEqual(a.shown.at(-1).is, "ended");
      await settled();
    }
    assert.equal(a.shown.at(-1).name, "Device, browser");
  };
  const ids = new Set();
  const note = async () => {
    for (const end = performance.now() + WAIT; performance.now() < end;) {
      const [row] = await all.w.rows("pairing");
      if (row && !ids.has(row.id)) return ids.add(row.id);
      await settled();
    }
    assert.fail("no other run");
  };
  await note();
  await wrong(2);
  await note();
  await wrong(1);
  await note();
  a.type(digits);
  await b.until("added");
  await a.until("added");
  assert.deepEqual(b.kinds(), ["digits", "finishing", "added"]);
  assert.deepEqual(await keys(all.fresh), await keys(all.old));
});

test("wrong digits for the third time: it is over on both", async () => {
  const all = await start();
  const [a, b] = both(all);
  const { digits } = await b.until("digits");
  await a.until("ready");
  for (const left of [2, 1]) {
    a.type(other(digits));
    await met(() => a.shown.at(-1).left === left);
  }
  a.type(other(digits));
  assert.equal(await ending(a), "wrong-digits");
  assert.equal(await ending(b), "wrong-digits");
  await cleared(all.w);
  assert.deepEqual(await keys(all.fresh), []);
});

test("a server that plays either device has three tries, whatever it says of them", async () => {
  // To the new one: any answer, and then the pairing is gone, again and again.
  const all = await start();
  const { fresh } = all;
  const b = screen(fresh, "addThisDevice");
  await b.until("digits");
  const answer = (proof) => `0202${"ab".repeat(16)}${proof.slice(36, 166)}`;
  let begun = 0;
  let proofs = 0;
  let first;
  fresh.net = async (asked, _go, init) => {
    const said = (status, body) =>
      new Response(body && JSON.stringify(body), { status });
    if (asked.startsWith("POST")) {
      begun++;
      first = JSON.parse(init.body).message;
      return said(201, { pairing: "cd".repeat(16) });
    }
    if (asked.startsWith("PUT")) proofs++;
    if (asked.startsWith("GET /pairing/") && first) {
      // Its own share, as one that is on the curve.
      const messages = [first, answer(first)];
      return said(200, { messages });
    }
    return said(404, { error: "not-found" });
  };
  // The one from before is gone: it begins anew only if it has given a proof.
  assert.equal(await ending(b), "gone");
  const c = screen(fresh, "addThisDevice");
  assert.equal(await ending(c), "wrong-digits");
  assert.deepEqual([begun, proofs], [3, 3]);
  assert.deepEqual(await keys(fresh), []);
});

test("a stranger signed in to the account who begins as well gets no more than a try", async () => {
  const all = await start();
  const { w, old, fresh } = all;
  const stranger = await device(w);
  await signIn(w, stranger);
  const [a, b] = both(all);
  const { digits } = await b.until("digits");
  await a.until("ready");
  // It takes the place of the new device, just before the digits are typed.
  const c = screen(stranger, "addThisDevice");
  await c.until("digits");
  const from = old.asked.length;
  await met(() => old.asked.length >= from + 3);
  a.type(digits);
  while (a.shown.at(-1).left !== 2) {
    assert.notEqual(a.shown.at(-1).is, "ended");
    await settled();
  }
  assert.equal(await ending(b), "gone");
  c.stop();
  a.stop();
  assert.deepEqual(await keys(stranger), []);
  assert.deepEqual(await keys(fresh), []);
  // And it can't answer one, without the keys.
  const no = screen(stranger, "addAnotherDevice");
  assert.equal(await ending(no), "not-ready");
  await cleared(w);
  await add({ old, fresh });
});

test(
  "stopped at any request, on either side: nothing is kept or left",
  { timeout: 60_000 },
  async () => {
    const id = "GET /pairing/";
    let all;
    for (const [which, asks, times] of [
      ["old", "GET ", 1],
      ["old", "GET /pairing", 1],
      ["old", "/2", 1],
      ["old", id, 1],
      ["old", "/4", 1],
      ["fresh", "", 0],
      ["fresh", "POST /pairing", 1],
      ["fresh", id, 1],
      ["fresh", "/3", 1],
      ["fresh", id, 2],
      ["fresh", "GET ", 1],
    ])
      for (const [how, late] of [
        ["stop", false],
        ["leave", true],
      ]) {
        all = await start(all);
        const at = `${which} ${asks} ${times} ${how}`;
        let sides = null;
        let left = times;
        const stop = () => sides[which === "old" ? 0 : 1][how]();
        all[which].net = async (asked, go) => {
          const it =
            asks === id ? asked.startsWith(id) : asked.endsWith(asks || "?");
          if (!it || --left) return go();
          if (!late) stop();
          const answer = await go();
          if (late) stop();
          return answer;
        };
        sides = both(all);
        if (!times) stop();
        const [a, b] = sides;
        const mine = which === "old" ? a : b;
        const last = (s) => s.shown.at(-1)?.is;
        while (last(mine) !== "ended") {
          assert.notEqual(last(b), "added", at);
          const shown = b.shown.find((v) => v.is === "digits");
          if (shown && last(a) === "ready") a.type(shown.digits);
          await new Promise((resolve) => setImmediate(resolve));
        }
        assert.equal(await ending(mine), "stopped", at);
        sides.forEach((s) => s.stop());
        await cleared(all.w);
        assert.deepEqual(await keys(all.fresh), [], at);
      }
  },
);

test("stopped with the right digits typed, just before the key is stored: it isn't", async () => {
  const all = await start();
  const [a, b] = both(all);
  const { digits } = await b.until("digits");
  await a.until("ready");
  all.fresh.net = async (asked, go) => {
    const answer = await go();
    // After the look that follows the answer: two transactions each.
    if (asked === "GET ") all.fresh.db().before.push(null, null, b.stop);
    return answer;
  };
  a.type(digits);
  assert.equal(await ending(b), "stopped");
  await cleared(all.w);
  assert.deepEqual(await keys(all.fresh), []);
});

test("the new device gives up while the other waits for its digits", async () => {
  const all = await start();
  const [a, b] = both(all);
  let there = false;
  all.fresh.net = async (asked, go) => {
    const answer = await go();
    await settled();
    if (asked === "POST /pairing") there = true;
    else if (!there) assert.deepEqual(b.shown, []);
    return answer;
  };
  await b.until("digits");
  await a.until("ready");
  assert.ok(there, "not shown before the server has it");
  b.stop();
  assert.equal(await ending(a), "gone");
});

test("another account signed in here gets none of it", async () => {
  const all = await start();
  const { w, fresh } = all;
  const third = await device(w);
  await signIn(w, third, "b@example.com");
  const { session } = await third.readStore();
  const [, b] = both(all);
  await b.until("digits");
  // Between two requests.
  b.waited = () => {
    b.waited = null;
    fresh.db().stored = new Map([["session", { format: 1, ...session }]]);
    fresh.asked.length = 0;
  };
  let by;
  fresh.net = (_asked, go, init) => {
    by = init.headers.Authorization;
    return go();
  };
  assert.equal(await ending(b), "changed");
  // Only its own pairing goes, with the sign-in it began with.
  await cleared(w);
  assert.deepEqual(
    fresh.asked.map((asked) => asked.split(" ")[0]),
    ["DELETE"],
  );
  assert.notEqual(by, `Bearer ${session.token}`);
});

test("ten minutes end it on both, also while nobody looks", async () => {
  const all = await start();
  const [a, b] = both(all);
  await b.until("digits");
  await a.until("ready");
  a.hidden = b.hidden = true;
  await Promise.all([quiet(all.old), quiet(all.fresh)]);
  all.w.now += 10 * MINUTE;
  for (const s of [a, b]) assert.equal(await ending(s), "late");
});

test("hidden before it is ready: the server isn't asked until it is seen again", async () => {
  const all = await start();
  all.old.net = lost;
  const a = screen(all.old, "addAnotherDevice");
  await met(() => all.old.asked.includes("GET "));
  a.hidden = true;
  await quiet(all.old);
  all.old.net = send;
  a.hidden = false;
  const b = screen(all.fresh, "addThisDevice");
  await b.until("digits");
  await a.until("ready");
});

test("the server has the key in time, and says so too late: over on both", async () => {
  const all = await start();
  const [a, b] = both(all);
  const { digits } = await b.until("digits");
  await a.until("ready");
  all.old.net = async (asked, go) => {
    const answer = await go();
    if (asked.endsWith("/4")) all.w.now += 10 * MINUTE;
    return answer;
  };
  a.type(digits);
  assert.equal(await ending(a), "late");
  assert.ok(!a.kinds().includes("added"));
  await ending(b);
  await cleared(all.w);
  assert.deepEqual(await keys(all.fresh), []);
});

test("signed out or in as another meanwhile: no key is kept", async () => {
  for (const next of [null, "b@example.com"]) {
    const all = await start();
    const { w, fresh } = all;
    const [a, b] = both(all);
    const { digits } = await b.until("digits");
    await a.until("ready");
    fresh.net = async (asked, go) => {
      if (asked !== "GET ") return go();
      fresh.net = send;
      const answer = await go();
      await fresh.signOut();
      if (next) await signIn(w, fresh, next);
      return answer;
    };
    a.type(digits);
    assert.equal(await ending(b), "changed");
    assert.deepEqual(await keys(fresh), []);
  }
});

test("a locked key older than the old device's, or another's: nothing is kept", async () => {
  const all = await start();
  const { w, old } = all;
  const [first] = await w.rows("account");
  await (await old.newRecoveryKey()).save();
  for (const [set, why] of [
    [{}, "changed"],
    [{ key_set: "ab".repeat(16) }, "overtaken"],
  ]) {
    const [now] = await w.rows("account");
    const [a, b] = both(all);
    const { digits } = await b.until("digits");
    await a.until("ready");
    const put = (row) =>
      w.db
        .prepare(
          "UPDATE account SET key_set = ?1, recovery = ?2, recovery_number = ?3",
        )
        .bind(row.key_set, row.recovery, row.recovery_number)
        .run();
    all.fresh.net = async (asked, go) => {
      if (asked === "GET ") await put({ ...first, ...set });
      return go();
    };
    a.type(digits);
    assert.equal(await ending(b), why);
    all.fresh.net = send;
    assert.deepEqual(await keys(all.fresh), []);
    await put(now);
  }
});

test("a device without the keys can't add one, and only one can answer", async () => {
  const all = await start();
  const { w, fresh } = all;
  const none = screen(fresh, "addAnotherDevice");
  await met(() => none.shown.length);
  assert.deepEqual(none.shown, [{ is: "ended", why: "not-ready" }]);
  assert.deepEqual(await w.rows("pairing"), []);
  // Nor while its recovery key waits to be sent.
  const { code, save } = await all.old.newRecoveryKey();
  all.old.net = (asked, go) => (asked.startsWith("PUT") ? lost() : go());
  await save();
  assert.equal(await ending(screen(all.old, "addAnotherDevice")), "not-ready");
  all.old.net = send;
  assert.deepEqual(await all.old.checkKeys(), ready);
  const second = await device(w);
  await signIn(w, second);
  assert.equal((await second.openWithRecoveryKey(code)).keys, "ready");
  const answers = [all.old, second].map((d) => screen(d, "addAnotherDevice"));
  const b = screen(fresh, "addThisDevice");
  await b.until("digits");
  await met(() => answers.some((s) => s.kinds().includes("ready")));
  // Both show what waits there. The one whose answer comes first is taken.
  const { digits } = b.shown[0];
  for (const s of answers) await s.until("ready");
  const answered = async () => (await w.rows("pairing"))[0]?.message_2;
  // That answer stays there: what the new device says to it is lost.
  fresh.net = (asked, go) => (asked.endsWith("/3") ? lost() : go());
  let isSent = false;
  second.net = async (asked, go) => {
    if (asked.endsWith("/2")) {
      isSent = true;
      await met(answered);
    }
    return go();
  };
  answers[1].type(digits);
  await met(() => isSent);
  answers[0].type(digits);
  assert.equal(await ending(answers[1]), "taken");
  assert.equal(answers[0].shown.at(-1).is, "checking");
  [...answers, b].forEach((s) => s.stop());
});
