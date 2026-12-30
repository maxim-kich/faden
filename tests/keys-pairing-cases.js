// Adding a device (src/keys/pairing.ts): both devices agree, and a server that
// cheats never gets the key. Run by the same two runners as keys-cases.js.
import { bytes, changed, equal, giving, hex, refused } from "./keys-cases.js";

const CURVE = { name: "ECDH", namedCurve: "P-256" };
const ACCOUNT = Uint8Array.of(1, 2, 3);
const T = 1_800_000_000_000;
const MINUTES = 60_000;

const pairOf = async (jwk) => {
  const { d, ...open } = jwk;
  const load = (key, uses) =>
    crypto.subtle.importKey("jwk", key, CURVE, true, uses);
  return {
    privateKey: await load({ ...open, d }, ["deriveBits"]),
    publicKey: await load(open, []),
  };
};
const ended = (result, why, what = why) =>
  equal(result, { is: "ended", why }, what);

/** The account key locked with a recovery key of this number. */
const recoveryOf = async (k, key, number) =>
  (await k.makeNumbered(key, number, k.browserRandom)).locked;

/** Both devices, just after the writer pressed the button on each. */
async function devices(k, more = {}) {
  const chance = { random: k.browserRandom, pair: k.browserPair };
  const key = more.key ?? (await k.makeAccountKey());
  const account = more.account ?? ACCOUNT;
  const recovery = await recoveryOf(k, key, more.recovery ?? 1);
  return {
    key,
    fresh: await k.NewDevice.start(
      { account, name: "iPhone, Safari", now: T },
      more.chance ?? chance,
    ),
    old: await k.OldDevice.start(
      { account: ACCOUNT, key, recovery, now: T },
      more.chance ?? chance,
    ),
  };
}
/** As far as `until` messages went, with an honest server. */
async function after(k, until, more) {
  const d = await devices(k, more);
  const messages = [d.fresh.send];
  if (until >= 1) messages.push((await d.old.receive(messages[0], T)).send);
  if (until >= 2) {
    const reply = await d.fresh.receive(messages[1], T);
    messages.push(reply.send);
    d.digits = reply.digits;
  }
  if (until >= 3) d.ready = await d.old.receive(messages[2], T);
  if (until >= 4) {
    d.typed = await d.old.type(d.digits, T);
    messages.push(d.typed.send);
    d.question = await d.fresh.receive(messages[3], T);
  }
  return { ...d, messages };
}

/** Holds the browser's next call of `method` until it is let go on, or made
 *  to fail. */
function holdNext(method) {
  const { subtle } = crypto;
  const held = {};
  held.started = new Promise((started) => {
    Object.defineProperty(subtle, method, {
      configurable: true,
      value: (...given) => {
        delete subtle[method];
        return new Promise((resolve, reject) => {
          held.finish = () => resolve(subtle[method](...given));
          held.fail = () =>
            reject(new DOMException("It rained.", "OperationError"));
          started();
        });
      },
    });
  });
  return held;
}

export const pairingCases = [
  {
    name: "published example: ECDH on P-256 (RFC 5903)",
    async run(k) {
      const url = (h) =>
        btoa(String.fromCharCode(...bytes(h)))
          .replaceAll("+", "-")
          .replaceAll("/", "_")
          .replaceAll("=", "");
      const x =
        "dad0b65394221cf9b051e1feca5787d098dfe637fc90b9ef945d0c3772581180";
      const y =
        "5271a0461cdb8252d61f1c456fa3e59ab1f45b33accf5f58389e0577b8990bb3";
      const { privateKey } = await pairOf({
        kty: "EC",
        crv: "P-256",
        d: url(
          "c88f01f510d9ac3f70a292daa2316de544e9aab8afe84049c62a9c57862d1433",
        ),
        x: url(x),
        y: url(y),
      });
      const theirs = bytes(
        "04d12dfb5289c8d4f81208b70270398c342296970a0bccb74c736fc7554494bf6356fbf3ca366cc23e8157854c13c58d6aac23f046ada30f8353e74f33039872ab",
      );
      equal(
        await k.sharedSecret(privateKey, theirs),
        bytes(
          "d6840f6b42f6edafd13116e0e12565202fef8e9ece7dce03812464d04b9442de",
        ),
      );
      let off;
      await k.sharedSecret(privateKey, changed(theirs, 64)).catch((e) => {
        off = e;
      });
      if (!off) throw new Error("a point that isn't on the curve was taken");
    },
  },
  {
    name: "a pairing has the messages and digits of the examples",
    async run(k, x) {
      for (const [name, e] of Object.entries(x.pairings)) {
        const key = await k.accountKeyFrom(bytes(x.account.key));
        const [newPair, oldPair] = [
          await pairOf(e.newPair),
          await pairOf(e.oldPair),
        ];
        const account = bytes(e.accountId);
        const fresh = await k.NewDevice.start(
          { account, name: e.name, now: T },
          { pair: async () => newPair, random: giving(bytes(e.newNumber)) },
        );
        const recovery = await recoveryOf(k, key, e.recovery);
        const old = await k.OldDevice.start(
          { account, key, recovery, now: T },
          {
            pair: async () => oldPair,
            random: giving(bytes(e.oldNumber), bytes(e.nonce)),
          },
        );
        const [one, two, three, four] = e.messages.map(bytes);
        equal(
          await k.sharedSecret(newPair.privateKey, two.slice(18, 83)),
          bytes(e.secret),
          name,
        );
        equal(fresh.send, one, name);
        equal((await old.receive(one, T)).send, two, name);
        const shown = await fresh.receive(two, T);
        equal([shown.digits, hex(shown.send)], [e.digits, hex(three)], name);
        equal(await old.receive(three, T), { is: "ready", name: e.name });
        equal((await old.type(e.digits, T)).send, four, name);
        equal(await fresh.receive(four, T), { is: "question" });
        const added = await fresh.yes(T);
        equal(added.account.bytesToKeep(), key.bytesToKeep(), name);
        equal(added.recovery, e.recovery, name);
      }
    },
  },
  {
    name: "two honest devices always agree, and the key comes only after Yes",
    async run(k) {
      const seen = new Set();
      for (let i = 0; i < 20; i++) {
        const d = await after(k, 3, { recovery: i + 1 });
        equal(d.ready, { is: "ready", name: "iPhone, Safari" });
        equal(await d.fresh.yes(T), { is: "not-yet" });
        const typed = await d.old.type(d.digits, T);
        const question = await d.fresh.receive(typed.send, T);
        equal(question, { is: "question" });
        const added = await d.fresh.yes(T);
        equal(added.account.bytesToKeep(), d.key.bytesToKeep());
        equal(added.recovery, i + 1);
        // Only once.
        ended(await d.fresh.yes(T), "done");
        ended(await d.fresh.receive(typed.send, T), "done");
        seen.add(d.digits);
        for (const m of [...d.messages, typed.send])
          if (hex(m).includes(hex(d.key.bytesToKeep())))
            throw new Error("the key is in a message");
      }
      if (seen.size < 19) throw new Error("the digits repeat");
    },
  },
  {
    name: "the digits can be typed with spaces, and three wrong ones end it",
    async run(k) {
      const d = await after(k, 2);
      // On a slow line the writer is faster than the message.
      equal(await d.old.type(d.digits, T), { is: "not-yet" });
      await d.old.receive(d.messages[2], T);
      for (const no of ["", "12345", "1234567", "12345a", "١٢٣٤٥٦"])
        equal(await d.old.type(no, T), { is: "not-six" }, no);
      const wrong = d.digits.replace(/.$/, (c) => (Number(c) + 1) % 10);
      equal(await d.old.type(wrong, T), { is: "wrong", left: 2 });
      equal(await d.old.type(wrong, T), { is: "wrong", left: 1 });
      const spaced = ` ${d.digits.slice(0, 3)} \u2013\u00a0${d.digits.slice(3)}\n`;
      equal((await d.old.type(spaced, T)).is, "handed-over");

      const e = await after(k, 3);
      const no = e.digits.replace(/^./, (c) => (Number(c) + 1) % 10);
      await e.old.type(no, T);
      await e.old.type(no, T);
      ended(await e.old.type(no, T), "wrong-digits");
      ended(await e.old.type(e.digits, T), "wrong-digits");
      ended(await e.old.receive(e.messages[2], T), "wrong-digits");
    },
  },
  {
    name: "the same message again gets the same reply",
    async run(k) {
      const d = await after(k, 4);
      const [one, two, three, four] = d.messages;
      equal((await d.old.receive(one, T)).send, two);
      equal(await d.old.receive(three, T), d.ready);
      // Digits after "Added" may be a second new device's: nothing is said
      // that could pass for "Added" once more.
      const second = await after(k, 2);
      for (const typed of [d.digits, second.digits, ""])
        equal(await d.old.type(typed, T), { is: "done" });
      equal((await d.fresh.receive(two, T)).send, three);
      equal(await d.fresh.receive(four, T), { is: "question" });
      equal((await d.fresh.yes(T)).is, "added");
      // Two at the same moment make one answer, not two.
      const e = await devices(k);
      const [a, b] = await Promise.all([
        e.old.receive(e.fresh.send, T),
        e.old.receive(e.fresh.send, T),
      ]);
      equal(a.send, b.send);
      // And of two different ones, the second ends it.
      const f = await devices(k);
      const results = await Promise.all([
        f.old.receive(f.fresh.send, T),
        f.old.receive(e.fresh.send, T),
      ]);
      equal(results[0].is, "answer");
      ended(results[1], "changed");
    },
  },
  {
    name: "every message in every state: the next one, or the end",
    async run(k) {
      const other = await after(k, 4);
      const message = (type) => other.messages[type - 1];
      // Side, messages passed on before, and what each type then does.
      for (const [side, until, expected] of [
        ["old", 0, ["answer", "out-of-order", "out-of-order", "out-of-order"]],
        ["old", 1, ["changed", "out-of-order", "changed", "out-of-order"]],
        ["old", 3, ["changed", "out-of-order", "changed", "out-of-order"]],
        [
          "fresh",
          0,
          ["out-of-order", "digits", "out-of-order", "out-of-order"],
        ],
        ["fresh", 2, ["out-of-order", "changed", "out-of-order", "changed"]],
        ["fresh", 4, ["out-of-order", "changed", "out-of-order", "changed"]],
      ])
        for (const type of [1, 2, 3, 4]) {
          const d = await after(k, until);
          const what = `${side} after ${until}, message ${type}`;
          const result = await d[side].receive(message(type), T);
          const want = expected[type - 1];
          if (want === "answer" || want === "digits")
            equal(result.is, want, what);
          else {
            ended(result, want, what);
            // And it stays ended, whatever comes.
            ended(await d[side].receive(d.messages[0], T), want, what);
          }
        }
      const handed = await after(k, 4);
      ended(await handed.old.receive(message(3), T), "changed");
      for (const [first, why] of [
        [[], "changed"],
        [[0, 1], "changed"],
        [[1], "changed"],
        [[1, 9], "out-of-order"],
        [[2, 1], "newer-format"],
      ])
        for (const side of ["old", "fresh"]) {
          const d = await devices(k);
          ended(await d[side].receive(Uint8Array.from(first), T), why);
        }
    },
  },
  {
    name: "every single changed byte of a message ends it or changes the digits",
    async run(k) {
      const honest = await after(k, 4);
      // A changed commitment shows once the new device reveals.
      for (const i of [2, 17, 33]) {
        const d = await devices(k);
        const { send } = await d.old.receive(changed(d.fresh.send, i), T);
        const { send: reveal } = await d.fresh.receive(send, T);
        ended(await d.old.receive(reveal, T), "changed");
      }
      // A changed answer: the key set, the key or the number.
      for (const i of [2, 17, 18, 19, 60, 82, 83, 114]) {
        const d = await after(k, 1);
        const shown = await d.fresh.receive(changed(d.messages[1], i), T);
        if (i >= 18 && i < 83) {
          ended(shown, "changed", `byte ${i}`);
          continue;
        }
        await d.old.receive(shown.send, T);
        const typed = await d.old.type(shown.digits, T);
        equal(typed, { is: "wrong", left: 2 }, `byte ${i}`);
      }
      // A changed reveal: the key, the number or the name.
      for (let i = 2; i < honest.messages[2].length; i += 7) {
        const d = await after(k, 2);
        ended(await d.old.receive(changed(d.messages[2], i), T), "changed");
      }
      for (let i = 2; i < honest.messages[3].length; i += 7) {
        const d = await after(k, 3);
        const { send } = await d.old.type(d.digits, T);
        ended(await d.fresh.receive(changed(send, i), T), "changed");
        ended(await d.fresh.yes(T), "changed");
      }
      // Too short and too long.
      for (const [side, until, at] of [
        ["old", 0, 0],
        ["fresh", 1, 1],
      ])
        for (const cut of [(m) => m.slice(0, -1), (m) => k.join(m, m)]) {
          const d = await after(k, until);
          ended(await d[side].receive(cut(d.messages[at]), T), "changed");
        }
    },
  },
  {
    name: "a server that chooses the name afterwards doesn't get past the commitment",
    async run(k) {
      const d = await after(k, 2);
      const named = k.join(
        d.messages[2].slice(0, 99),
        new TextEncoder().encode("iPhone, Safari\u200b"),
      );
      ended(await d.old.receive(named, T), "changed");
    },
  },
  {
    name: "a server in the middle gets the key only if all six digits happen to match",
    async run(k, x) {
      // The server plays an old device to the new one and a new device to the
      // old one, and has its own digits fixed before it
      // learns the other side's number. Key pairs and
      // numbers are fixed, so that every run counts the same.
      const pairs = [];
      for (const { newPair, oldPair } of Object.values(x.pairings))
        pairs.push(await pairOf(newPair), await pairOf(oldPair));
      const digest = await crypto.subtle.importKey(
        "raw",
        new Uint8Array(32),
        { name: "AES-CTR" },
        false,
        ["encrypt"],
      );
      const RUNS = 1000;
      const stream = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-CTR", counter: new Uint8Array(16), length: 64 },
          digest,
          new Uint8Array(RUNS * 4 * 44),
        ),
      );
      let at = 0;
      let turn = 0;
      const chance = {
        pair: async () => pairs[turn++ % pairs.length],
        random: (length) => stream.slice(at, (at += length)),
      };
      const key = await k.accountKeyFrom(bytes(x.account.key));
      const own = await k.accountKeyFrom(bytes(x.otherAccount));
      let last = 0;
      let lastTwo = 0;
      for (let i = 0; i < RUNS; i++) {
        const writer = await devices(k, {
          key,
          chance,
        });
        const server = await devices(k, {
          key: own,
          chance,
        });
        const answer = await server.old.receive(writer.fresh.send, T);
        const shown = await writer.fresh.receive(answer.send, T);
        const real = await writer.old.receive(server.fresh.send, T);
        const wanted = await server.fresh.receive(real.send, T);
        await writer.old.receive(wanted.send, T);
        const typed = await writer.old.type(shown.digits, T);
        equal(typed, { is: "wrong", left: 2 }, `run ${i}`);
        if (shown.digits.slice(-1) === wanted.digits.slice(-1)) last++;
        if (shown.digits.slice(-2) === wanted.digits.slice(-2)) lastTwo++;
      }
      // With one digit it would win about every tenth time, with two about
      // every hundredth: so with six, once in a million.
      if (last < 70 || last > 130 || lastTwo < 3 || lastTwo > 20)
        throw new Error(`${last} and ${lastTwo} of ${RUNS} matched`);
    },
  },
  {
    name: "a server that hands over a key of its own gets nowhere without Yes",
    async run(k) {
      const writer = await devices(k);
      const server = await devices(k);
      const answer = await server.old.receive(writer.fresh.send, T);
      const shown = await writer.fresh.receive(answer.send, T);
      await server.old.receive(shown.send, T);
      const typed = await server.old.type(shown.digits, T);
      // The new device can't tell, so it says nothing of a key.
      equal(await writer.fresh.receive(typed.send, T), { is: "question" });
      ended(writer.fresh.stop(), "stopped");
      ended(await writer.fresh.yes(T), "stopped");
    },
  },
  {
    name: "a handover from another pairing, or a wrong one, ends it",
    async run(k, x) {
      const d = await after(k, 2);
      const other = await after(k, 4, { key: d.key });
      ended(await d.fresh.receive(other.messages[3], T), "changed");
      const e = x.pairings.ordinary;
      for (const [name, wrong] of Object.entries(x.wrongHandovers)) {
        const pair = await pairOf(e.newPair);
        const fresh = await k.NewDevice.start(
          {
            account: bytes(e.accountId),
            name: e.name,
            now: T,
          },
          { pair: async () => pair, random: giving(bytes(e.newNumber)) },
        );
        equal((await fresh.receive(bytes(e.messages[1]), T)).digits, e.digits);
        ended(await fresh.receive(bytes(wrong), T), "changed", name);
        ended(await fresh.yes(T), "changed", name);
      }
    },
  },
  {
    name: "two accounts never agree, and the account can't be changed afterwards",
    async run(k) {
      const d = await after(k, 3, { account: Uint8Array.of(1, 2, 4) });
      equal(await d.old.type(d.digits, T), { is: "wrong", left: 2 });
      const account = ACCOUNT.slice();
      const e = await after(k, 0, { account });
      account.fill(9);
      const { send } = await e.old.receive(e.fresh.send, T);
      const shown = await e.fresh.receive(send, T);
      await e.old.receive(shown.send, T);
      equal((await e.old.type(shown.digits, T)).is, "handed-over");
    },
  },
  {
    name: "ten minutes, or a clock set back, end each step",
    async run(k) {
      const late = T + 10 * MINUTES;
      for (const [side, until, event] of [
        ["old", 0, (d, now) => d.old.receive(d.messages[0], now)],
        ["old", 2, (d, now) => d.old.receive(d.messages[2], now)],
        ["old", 3, (d, now) => d.old.type(d.digits, now)],
        ["old", 4, (d, now) => d.old.type(d.digits, now)],
        ["fresh", 1, (d, now) => d.fresh.receive(d.messages[1], now)],
        ["fresh", 4, (d, now) => d.fresh.receive(d.messages[3], now)],
        ["fresh", 4, (d, now) => d.fresh.yes(now)],
      ]) {
        const what = `${side} after ${until}`;
        const inTime = await event(await after(k, until), late - 1);
        if (inTime.is === "ended") throw new Error(`${what}: too early`);
        for (const now of [late, late + 1, T - 1, NaN]) {
          const d = await after(k, until);
          ended(await event(d, now), "late", what);
          // A clock that is right again doesn't bring it back.
          ended(await event(d, T), "late", what);
        }
      }
      // Set back, but still after the start.
      const d = await after(k, 3);
      await d.old.type("", T + 5 * MINUTES);
      ended(await d.old.type(d.digits, T + 4 * MINUTES), "late");
    },
  },
  {
    name: "stopping counts at once, also for what waits its turn",
    async run(k) {
      const d = await after(k, 3);
      const typing = d.old.type(d.digits, T);
      ended(d.old.stop(), "stopped");
      ended(await typing, "stopped");
      ended(await d.old.type(d.digits, T), "stopped");
      ended(d.old.stop(), "stopped");
      const e = await after(k, 4);
      const yes = e.fresh.yes(T);
      ended(e.fresh.stop(), "stopped");
      ended(await yes, "stopped");
    },
  },
  {
    name: "stopping in the middle of the work, and work that fails, end it",
    async run(k) {
      for (const [side, until, method, failed, event] of [
        ["old", 0, "exportKey", "failed", (d) => d.messages[0]],
        ["old", 2, "digest", "failed", (d) => d.messages[2]],
        ["old", 3, "encrypt", "failed", null],
        ["fresh", 1, "digest", "failed", (d) => d.messages[1]],
        // A box that doesn't open is a wrong box.
        ["fresh", 3, "decrypt", "changed", (d) => d.handover],
      ])
        for (const [stop, end, why] of [
          [true, "finish", "stopped"],
          [true, "fail", "stopped"],
          [false, "fail", failed],
        ]) {
          const what = `${side} after ${until}, ${stop ? "stop, " : ""}${end}`;
          const d = await after(k, until);
          if (side === "fresh" && until === 3)
            d.handover = (await d.old.type(d.digits, T)).send;
          const held = holdNext(method);
          const run = () =>
            event ? d[side].receive(event(d), T) : d.old.type(d.digits, T);
          const working = run();
          await held.started;
          if (stop) ended(d[side].stop(), "stopped", what);
          held[end]();
          ended(await working, why, what);
          ended(await run(), why, what);
        }
    },
  },
  {
    name: "what is given out or taken in can be changed without harm",
    async run(k) {
      const d = await after(k, 4);
      const [one, two, three] = d.messages.map((m) => m.slice());
      const spoil = (given) => {
        given.fill(255);
        // Handing it to a worker empties it.
        structuredClone(given.buffer, { transfer: [given.buffer] });
      };
      for (let i = 0; i < 3; i++) {
        const answers = [
          [d.fresh.send, one],
          [(await d.old.receive(one, T)).send, two],
          [(await d.fresh.receive(two, T)).send, three],
        ];
        for (const [given, expected] of answers) {
          equal(given, expected, `round ${i}`);
          spoil(given);
        }
      }
      const ready = await d.old.receive(three, T);
      ready.name = "another";
      equal((await d.old.receive(three, T)).name, "iPhone, Safari");
      // A message is taken as it is at the call.
      const e = await devices(k);
      const given = e.fresh.send;
      const answer = e.old.receive(given, T);
      spoil(given);
      const shown = await e.fresh.receive((await answer).send, T);
      await e.old.receive(shown.send, T);
      equal((await e.old.type(shown.digits, T)).is, "handed-over");
    },
  },
  {
    name: "the app's own two starts work together, and refuse what is wrong",
    async run(k) {
      const key = await k.makeAccountKey();
      const { locked: recovery } = await k.makeRecovery(key, null);
      const given = { account: ACCOUNT, key, recovery, now: T };
      const start = (name, account = ACCOUNT) =>
        k.startNewDevice({ account, name, now: T });
      const old = await k.startOldDevice(given);
      const fresh = await start("é".repeat(100));
      const { send } = await old.receive(fresh.send, T);
      const shown = await fresh.receive(send, T);
      equal((await old.receive(shown.send, T)).name, "é".repeat(100));
      const typed = await old.type(shown.digits, T);
      await fresh.receive(typed.send, T);
      equal((await fresh.yes(T)).account.set, key.set);
      const no = (run) => refused("bad-input", run);
      for (const name of ["", "é".repeat(101), "a\ud83d"])
        await no(() => start(name));
      for (const account of [new Uint8Array(), new Uint8Array(201)]) {
        await no(() => start("iPhone", account));
        await no(() => k.startOldDevice({ ...given, account }));
      }
      // Not a recovery key of this account.
      const other = await k.makeAccountKey();
      await refused("damaged", () =>
        k.startOldDevice({ ...given, key: other }),
      );
    },
  },
];
