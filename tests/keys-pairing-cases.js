// Adding a device (src/keys/inner/pairing.ts and cpace.ts): both devices agree,
// and a server that cheats has one guess at the digits in each run, and nothing
// else. Run by the same two runners as keys-cases.js.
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

const NAME = "iPhone, Safari";

/** Both devices, just after the writer pressed the button on each. */
async function devices(k, more = {}) {
  const chance = { random: k.browserRandom, pair: k.browserPair };
  const key = more.key ?? (await k.makeAccountKey());
  const recovery = await recoveryOf(k, key, more.recovery ?? 1);
  const account = more.account ?? ACCOUNT;
  const fresh = await k.NewDevice.start(
    { account, name: NAME, now: T },
    chance,
  );
  const given = { account: ACCOUNT, key, recovery, now: T };
  const old = await k.OldDevice.start(given, chance);
  return { key, fresh, old, digits: fresh.digits };
}
/** As far as `until` messages were taken, with an honest server. */
async function after(k, until, more) {
  const d = await devices(k, more);
  const messages = [d.fresh.send];
  if (until >= 1) d.ready = await d.old.receive(messages[0], T);
  if (until >= 2) {
    messages.push((await d.old.type(d.digits, T)).send);
    messages.push((await d.fresh.receive(messages[1], T)).send);
  }
  if (until >= 3) {
    d.handed = await d.old.receive(messages[2], T);
    messages.push(d.handed.send);
  }
  if (until >= 4) d.added = await d.fresh.receive(messages[3], T);
  return { ...d, messages };
}
/** Digits that aren't these. */
const other = (digits, by = 1) =>
  String((Number(digits) + by) % 1e6).padStart(6, "0");

/** A server that plays a device: it has digits of its own choice, and the
 *  numbers of a run as that device would. */
async function play(k, digits, session) {
  const { privateKey } = await k.browserPair();
  const about = k.fields("faden/pair/2", ACCOUNT);
  const secret = k.utf8(digits);
  const share = await k.share(privateKey, { secret, about, session });
  return { privateKey, share };
}
/** It plays the old device to the new one, with these digits and an account
 *  key of its own. */
async function asOld(k, fresh, begin, digits) {
  const own = await k.makeAccountKey();
  const session = begin.slice(2, 18);
  const first = { share: begin.slice(18, 83), also: begin.slice(83) };
  const mine = await play(k, digits, session);
  const second = { share: mine.share, also: own.set };
  const answer = k.join(Uint8Array.of(2, 2), own.set, mine.share);
  const key = await k.sessionKey(
    mine.privateKey,
    first,
    session,
    first,
    second,
  );
  const said = await fresh.receive(answer, T);
  // What the server gets to know: whether its digits were right.
  const right = await k.isProven(key, session, first, said.send.slice(2));
  const lock = await k.aesKey(
    await k.hkdf(key, k.utf8("faden/pair-key/2"), 32),
  );
  const box = await k.lockBox(
    lock,
    k.fields("faden/pair-key/2", session),
    k.join(own.bytesToKeep(), k.u32(1)),
    k.browserRandom,
  );
  return { own, right, handover: k.join(Uint8Array.of(2, 4), box) };
}
/** It plays the new device to the old one. `typed` is what the writer reads
 *  from the real one. Gives what the old device says to it. */
async function asNew(k, old, digits, typed) {
  const session = k.browserRandom(16);
  const mine = await play(k, digits, session);
  const first = { share: mine.share, also: k.utf8(NAME) };
  const begin = k.join(Uint8Array.of(2, 1), session, mine.share, first.also);
  equal(await old.receive(begin, T), { is: "ready", name: NAME });
  const { send } = await old.type(typed, T);
  const second = { share: send.slice(18), also: send.slice(2, 18) };
  const key = await k.sessionKey(
    mine.privateKey,
    second,
    session,
    first,
    second,
  );
  const proof = await k.prove(key, session, first);
  return old.receive(k.join(Uint8Array.of(2, 3), proof), T);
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
    name: "published examples: CPace on P-256 (draft-irtf-cfrg-cpace-21)",
    async run(k, { cpace: x }) {
      const [secret, about, session] = [x.secret, x.about, x.session].map(
        bytes,
      );
      const from = { secret, about, session };
      equal(await k.generator(from), bytes(x.generator));
      const shares = x.shares.map(bytes);
      const pairs = await Promise.all(x.pairs.map(pairOf));
      for (const i of [0, 1]) {
        const mine = pairs[i].privateKey;
        // Of the two points with this x, ours is the one whose y is even.
        const share = await k.share(mine, from);
        equal(share.slice(0, 33), shares[i].slice(0, 33));
        equal(share[64] % 2, 0);
        for (const theirs of [
          shares[1 - i],
          await k.share(pairs[1 - i].privateKey, from),
        ])
          equal(await k.sharedSecret(mine, theirs), bytes(x.shared));
        const said = shares.map((share, at) => ({
          share,
          also: bytes(x.also[at]),
        }));
        const key = await k.sessionKey(mine, said[1 - i], session, ...said);
        equal(key, bytes(x.key));
      }
      const { privateKey } = await pairOf(x.times.pair);
      const times = (point) => k.sharedSecret(privateKey, bytes(point));
      equal(await times(x.times.point), bytes(x.times.x));
      for (const point of Object.values({ ...x.refused, ...x.refusedHere }))
        await refused("damaged", () => times(point));
    },
  },
  {
    name: "a pairing has the messages of the examples",
    async run(k, x) {
      for (const [name, e] of Object.entries(x.pairings)) {
        const key = await k.accountKeyFrom(bytes(x.account.key));
        const [newPair, oldPair] = [
          await pairOf(e.newPair),
          await pairOf(e.oldPair),
        ];
        const account = bytes(e.accountId);
        const number = k.join(k.u32(0), k.u32(Number(e.digits)));
        const fresh = await k.NewDevice.start(
          { account, name: e.name, now: T },
          {
            pair: async () => newPair,
            random: giving(number, bytes(e.session)),
          },
        );
        const recovery = await recoveryOf(k, key, e.recovery);
        const old = await k.OldDevice.start(
          { account, key, recovery, now: T },
          { pair: async () => oldPair, random: giving(bytes(e.nonce)) },
        );
        const [one, two, three, four] = e.messages.map(bytes);
        equal(
          await k.sharedSecret(newPair.privateKey, two.slice(18)),
          bytes(e.secret),
          name,
        );
        equal([fresh.digits, hex(fresh.send)], [e.digits, hex(one)], name);
        equal(await old.receive(one, T), { is: "ready", name: e.name });
        equal((await old.type(e.digits, T)).send, two, name);
        equal((await fresh.receive(two, T)).send, three, name);
        equal((await old.receive(three, T)).send, four, name);
        const added = await fresh.receive(four, T);
        equal(added.is, "added", name);
        equal(added.account.bytesToKeep(), key.bytesToKeep(), name);
        equal(added.recovery, e.recovery, name);
      }
    },
  },
  {
    name: "two honest devices always agree, and neither key nor digits are in a message",
    async run(k) {
      const seen = new Set();
      for (let i = 0; i < 20; i++) {
        const d = await after(k, 4, { recovery: i + 1 });
        equal(d.ready, { is: "ready", name: NAME });
        equal(d.added.is, "added");
        equal(d.added.account.bytesToKeep(), d.key.bytesToKeep());
        equal(d.added.recovery, i + 1);
        // Only once.
        ended(await d.fresh.receive(d.messages[3], T), "done");
        seen.add(d.digits);
        equal(/^\d{6}$/.test(d.digits), true);
        const secrets = [d.key.bytesToKeep(), k.utf8(d.digits)].map(hex);
        for (const m of d.messages.map(hex))
          if (secrets.some((secret) => m.includes(secret)))
            throw new Error("a secret is in a message");
      }
      if (seen.size < 19) throw new Error("the digits repeat");
    },
  },
  {
    name: "wrong digits: the same ones once more in a run of its own, and three end it on both",
    async run(k) {
      const d = await devices(k);
      const first = d.fresh.send;
      // Before there is a run to type them for.
      equal(await d.old.type(d.digits, T), { is: "not-yet" });
      await d.old.receive(first, T);
      for (const no of ["", "12345", "1234567", "12345a", "١٢٣٤٥٦"])
        equal(await d.old.type(no, T), { is: "not-six" }, no);
      let begin = first;
      const sent = new Set([hex(begin)]);
      for (const left of [2, 1]) {
        const { send } = await d.old.type(other(d.digits), T);
        // One try for each run.
        equal(await d.old.type(d.digits, T), { is: "not-yet" });
        const proof = await d.fresh.receive(send, T);
        equal(await d.old.receive(proof.send, T), { is: "wrong", left });
        equal(await d.old.type(d.digits, T), { is: "not-yet" });
        begin = (await d.fresh.again(T)).send;
        equal((await d.old.receive(begin, T)).is, "ready");
        sent.add(hex(begin));
      }
      equal(sent.size, 3);
      const spaced = ` ${d.digits.slice(0, 3)} \u2013\u00a0${d.digits.slice(3)}\n`;
      const { send } = await d.old.type(spaced, T);
      const proof = await d.fresh.receive(send, T);
      const handed = await d.old.receive(proof.send, T);
      equal((await d.fresh.receive(handed.send, T)).is, "added");

      const e = await devices(k);
      begin = e.fresh.send;
      for (let i = 0; i < 3; i++) {
        await e.old.receive(begin, T);
        const typed = await e.old.type(other(e.digits), T);
        const proof = await e.fresh.receive(typed.send, T);
        const said = await e.old.receive(proof.send, T);
        if (i === 2) ended(said, "wrong-digits");
        const next = await e.fresh.again(T);
        if (i === 2) ended(next, "wrong-digits");
        begin = next.send;
      }
      ended(await e.old.type(e.digits, T), "wrong-digits");
      ended(await e.old.receive(e.fresh.send, T), "wrong-digits");
      ended(await e.fresh.again(T), "wrong-digits");
    },
  },
  {
    name: "each run has a key pair of its own on both sides, and no private key can be read",
    async run(k) {
      const made = { fresh: [], old: [] };
      const chance = (side) => ({
        random: k.browserRandom,
        async pair() {
          const pair = await k.browserPair();
          equal(pair.privateKey.extractable, false);
          made[side].push(pair);
          return pair;
        },
      });
      const key = await k.makeAccountKey();
      const recovery = await recoveryOf(k, key, 1);
      const given = { account: ACCOUNT, now: T };
      const fresh = await k.NewDevice.start(
        { ...given, name: NAME },
        chance("fresh"),
      );
      const old = await k.OldDevice.start(
        { ...given, key, recovery },
        chance("old"),
      );
      let begin = fresh.send;
      for (let run = 1; run <= 3; run++) {
        await old.receive(begin, T);
        const { send } = await old.type(other(fresh.digits), T);
        equal([made.fresh.length, made.old.length], [run, run]);
        const proof = await fresh.receive(send, T);
        await old.receive(proof.send, T);
        begin = (await fresh.again(T)).send;
      }
    },
  },
  {
    name: "the same message again gets the same reply",
    async run(k) {
      const d = await after(k, 3);
      const [one, two, three, four] = d.messages;
      equal(await d.old.receive(one, T), d.ready);
      equal((await d.old.receive(three, T)).send, four);
      equal(await d.old.type(d.digits, T), { is: "not-yet" });
      equal((await d.fresh.receive(two, T)).send, three);
      equal((await d.fresh.receive(four, T)).is, "added");
      // Two at the same moment make one answer, not two.
      const e = await after(k, 2);
      const [a, b] = await Promise.all([
        e.old.receive(e.messages[2], T),
        e.old.receive(e.messages[2], T),
      ]);
      equal(a.is, "handed-over");
      equal(a.send, b.send);
      // And of two different ones, the second ends it.
      const f = await devices(k);
      const g = await after(k, 2, { key: f.key });
      const results = await Promise.all([
        f.fresh.receive(g.messages[1], T),
        f.fresh.receive(e.messages[1], T),
      ]);
      equal(results[0].is, "proof");
      ended(results[1], "changed");
      // Typed twice at the same moment it is one try.
      const h = await after(k, 1);
      const typed = await Promise.all([
        h.old.type(h.digits, T),
        h.old.type(other(h.digits), T),
      ]);
      equal([typed[0].is, typed[1].is], ["answer", "not-yet"]);
    },
  },
  {
    name: "until the digits are typed, the new device may begin again",
    async run(k) {
      const d = await devices(k);
      const stranger = await devices(k);
      await d.old.receive(stranger.fresh.send, T);
      equal((await d.old.receive(d.fresh.send, T)).is, "ready");
      const { send } = await d.old.type(d.digits, T);
      const proof = await d.fresh.receive(send, T);
      // And not after that.
      const e = await after(k, 1);
      await e.old.type(e.digits, T);
      ended(await e.old.receive(stranger.fresh.send, T), "changed");
      const handed = await d.old.receive(proof.send, T);
      ended(await d.old.receive(stranger.fresh.send, T), "changed");
      equal((await d.fresh.receive(handed.send, T)).is, "added");
    },
  },
  {
    name: "every message in every state: the next one, or the end",
    async run(k) {
      const others = (await after(k, 4)).messages;
      // Side, messages taken before, and what each type then does.
      const late = "out-of-order";
      for (const [side, until, expected] of [
        ["old", 0, ["ready", late, late, late]],
        ["old", 1, ["ready", late, late, late]],
        ["old", 2, ["changed", late, "wrong", late]],
        ["old", 3, ["changed", late, "changed", late]],
        ["fresh", 0, [late, "proof", late, late]],
        ["fresh", 2, [late, "changed", late, "changed"]],
        ["fresh", 4, ["done", "done", "done", "done"]],
      ])
        for (const type of [1, 2, 3, 4]) {
          const d = await after(k, until);
          const what = `${side} after ${until}, message ${type}`;
          const result = await d[side].receive(others[type - 1], T);
          const want = expected[type - 1];
          if (["ready", "proof", "wrong"].includes(want))
            equal(result.is, want, what);
          else {
            ended(result, want, what);
            // And it stays ended, whatever comes.
            ended(await d[side].receive(d.messages[0], T), want, what);
            if (side === "fresh") ended(await d.fresh.again(T), want, what);
            else ended(await d.old.type(d.digits, T), want, what);
          }
        }
      for (const [first, why] of [
        [[], "changed"],
        [[0, 1], "changed"],
        [[1, 1], "changed"],
        [[2], "changed"],
        [[2, 9], "out-of-order"],
        [[3, 1], "newer-format"],
      ])
        for (const side of ["old", "fresh"]) {
          const d = await devices(k);
          ended(await d[side].receive(Uint8Array.from(first), T), why);
        }
    },
  },
  {
    name: "every single changed byte of a message: nobody is added",
    async run(k) {
      const key = await k.makeAccountKey();
      // Once it is typed, a beginning that was changed is as wrong digits. A
      // share is refused if it isn't on the curve any more.
      const length = (await devices(k, { key })).fresh.send.length;
      for (let i = 2; i < length; i += i > 20 && i < 80 ? 20 : 3) {
        const d = await devices(k, { key });
        const taken = await d.old.receive(changed(d.fresh.send, i), T);
        if (taken.is === "ended") {
          // A name that isn't text any more.
          ended(taken, "changed");
          continue;
        }
        const typed = await d.old.type(d.digits, T);
        if (i >= 18 && i < 83) {
          ended(typed, "changed", `byte ${i}`);
          continue;
        }
        const proof = await d.fresh.receive(typed.send, T);
        equal(await d.old.receive(proof.send, T), { is: "wrong", left: 2 });
      }
      for (const i of [2, 9, 17, 18, 19, 50, 51, 82]) {
        const d = await after(k, 1, { key });
        const { send } = await d.old.type(d.digits, T);
        const proof = await d.fresh.receive(changed(send, i), T);
        if (i >= 18) ended(proof, "changed", `byte ${i}`);
        else
          equal(await d.old.receive(proof.send, T), { is: "wrong", left: 2 });
      }
      for (let i = 2; i < 34; i += 5) {
        const d = await after(k, 2, { key });
        const said = await d.old.receive(changed(d.messages[2], i), T);
        equal(said, { is: "wrong", left: 2 });
      }
      for (let i = 2; i < 66; i += 7) {
        const d = await after(k, 3, { key });
        ended(await d.fresh.receive(changed(d.messages[3], i), T), "changed");
      }
      // Too short and too long.
      for (const [side, until, at] of [
        ["fresh", 2, 1],
        ["old", 2, 2],
        ["fresh", 3, 3],
      ])
        for (const cut of [(m) => m.slice(0, -1), (m) => k.join(m, m)]) {
          const d = await after(k, until, { key });
          if (at === 1) await d.fresh.again(T);
          ended(await d[side].receive(cut(d.messages[at]), T), "changed");
        }
      for (const begin of [
        (m) => m.slice(0, 83),
        (m) => k.join(m, new Uint8Array(200)),
      ]) {
        const d = await devices(k, { key });
        ended(await d.old.receive(begin(d.fresh.send), T), "changed");
      }
    },
  },
  {
    name: "a server that plays the old device: one guess a run, and no key of its own without the digits",
    async run(k) {
      const { fresh, digits } = await devices(k);
      let begin = fresh.send;
      for (const by of [1, 2]) {
        const { right } = await asOld(k, fresh, begin, other(digits, by));
        equal(right, false);
        // It gets another try only with another run.
        begin = (await fresh.again(T)).send;
      }
      const last = await asOld(k, fresh, begin, other(digits, 3));
      equal(last.right, false);
      ended(await fresh.receive(last.handover, T), "changed");
      ended(await fresh.again(T), "changed");

      const three = await devices(k);
      begin = three.fresh.send;
      for (let i = 0; i < 3; i++) {
        await asOld(k, three.fresh, begin, other(three.digits));
        const next = await three.fresh.again(T);
        if (i === 2) ended(next, "wrong-digits");
        else begin = next.send;
      }
      // That these would be the keys, if the guess were right: so what keeps
      // the server out is only that it doesn't know the digits.
      const known = await devices(k);
      const { send } = known.fresh;
      const won = await asOld(k, known.fresh, send, known.digits);
      equal(won.right, true);
      const added = await known.fresh.receive(won.handover, T);
      equal(added.account.set, won.own.set);
    },
  },
  {
    name: "a server or a stranger that plays the new device: three guesses, and no key",
    async run(k) {
      const typed = "271828";
      const { old } = await devices(k);
      for (const left of [2, 1]) {
        const said = await asNew(k, old, other(typed, left), typed);
        equal(said, { is: "wrong", left });
      }
      ended(await asNew(k, old, other(typed, 3), typed), "wrong-digits");
      const known = await devices(k);
      equal((await asNew(k, known.old, typed, typed)).is, "handed-over");
    },
  },
  {
    name: "a server in the middle with both at once gets nowhere",
    async run(k) {
      const d = await devices(k);
      const guess = other(d.digits);
      const said = await asNew(k, d.old, guess, d.digits);
      equal(said, { is: "wrong", left: 2 });
      const { right, handover } = await asOld(k, d.fresh, d.fresh.send, guess);
      equal(right, false);
      ended(await d.fresh.receive(handover, T), "changed");
      // What the new device says, sent back to it.
      const e = await devices(k);
      const mirrored = k.join(
        Uint8Array.of(2, 2),
        new Uint8Array(16),
        e.fresh.send.slice(18, 83),
      );
      const { send } = await e.fresh.receive(mirrored, T);
      ended(await e.fresh.receive(send, T), "out-of-order");
    },
  },
  {
    name: "a message of an earlier run counts for nothing in the next",
    async run(k) {
      const d = await after(k, 1);
      const wrong = await d.old.type(other(d.digits), T);
      const proof = await d.fresh.receive(wrong.send, T);
      await d.old.receive(proof.send, T);
      const { send } = await d.fresh.again(T);
      await d.old.receive(send, T);
      const right = await d.old.type(d.digits, T);
      // The answer from before, and then the proof from before.
      const e = await d.fresh.receive(wrong.send, T);
      equal(await d.old.receive(proof.send, T), { is: "wrong", left: 1 });
      if (hex(e.send) === hex(proof.send)) throw new Error("the same proof");
      ended(await d.fresh.receive(right.send, T), "changed");
    },
  },
  {
    name: "a handover from another pairing, or a wrong one, ends it",
    async run(k, x) {
      const d = await after(k, 2);
      const more = await after(k, 3, { key: d.key });
      ended(await d.fresh.receive(more.messages[3], T), "changed");
      const e = x.pairings.ordinary;
      for (const [name, wrong] of Object.entries(x.wrongHandovers)) {
        const pair = await pairOf(e.newPair);
        const number = k.join(k.u32(0), k.u32(Number(e.digits)));
        const fresh = await k.NewDevice.start(
          { account: bytes(e.accountId), name: e.name, now: T },
          { pair: async () => pair, random: giving(number, bytes(e.session)) },
        );
        equal((await fresh.receive(bytes(e.messages[1]), T)).is, "proof");
        ended(await fresh.receive(bytes(wrong), T), "changed", name);
      }
    },
  },
  {
    name: "two accounts never agree, and the account can't be changed afterwards",
    async run(k) {
      const d = await after(k, 2, { account: Uint8Array.of(1, 2, 4) });
      const said = await d.old.receive(d.messages[2], T);
      equal(said, { is: "wrong", left: 2 });
      const account = ACCOUNT.slice();
      const e = await devices(k, { account });
      account.fill(9);
      for (let i = 0, begin = e.fresh.send; i < 2; i++) {
        await e.old.receive(begin, T);
        const typed = await e.old.type(i ? e.digits : other(e.digits), T);
        const proof = await e.fresh.receive(typed.send, T);
        const said = await e.old.receive(proof.send, T);
        equal(said.is, i ? "handed-over" : "wrong");
        if (!i) begin = (await e.fresh.again(T)).send;
      }
    },
  },
  {
    name: "ten minutes, or a clock set back, end each step",
    async run(k) {
      const late = T + 10 * MINUTES;
      for (const [side, until, event] of [
        ["old", 0, (d, now) => d.old.receive(d.messages[0], now)],
        ["old", 1, (d, now) => d.old.type(d.digits, now)],
        ["old", 2, (d, now) => d.old.receive(d.messages[2], now)],
        ["old", 3, (d, now) => d.old.receive(d.messages[2], now)],
        ["fresh", 2, (d, now) => d.fresh.receive(d.messages[1], now)],
        ["fresh", 2, (d, now) => d.fresh.again(now)],
        ["fresh", 3, (d, now) => d.fresh.receive(d.messages[3], now)],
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
      const d = await after(k, 1);
      await d.old.type("", T + 5 * MINUTES);
      ended(await d.old.type(d.digits, T + 4 * MINUTES), "late");
    },
  },
  {
    name: "stopping counts at once, also for what waits its turn",
    async run(k) {
      const d = await after(k, 2);
      const handing = d.old.receive(d.messages[2], T);
      ended(d.old.stop(), "stopped");
      ended(await handing, "stopped");
      ended(await d.old.type(d.digits, T), "stopped");
      ended(d.old.stop(), "stopped");
      const e = await after(k, 3);
      const adding = e.fresh.receive(e.messages[3], T);
      ended(e.fresh.stop(), "stopped");
      ended(await adding, "stopped");
      const f = await after(k, 2);
      const next = f.fresh.again(T);
      f.fresh.stop();
      ended(await next, "stopped");
    },
  },
  {
    name: "stopping in the middle of the work, and work that fails, end it",
    async run(k) {
      for (const [side, until, method, failed, event] of [
        ["old", 1, "deriveBits", "failed", (d) => d.old.type(d.digits, T)],
        ["old", 2, "verify", "failed", (d) => d.old.receive(d.messages[2], T)],
        ["old", 2, "encrypt", "failed", (d) => d.old.receive(d.messages[2], T)],
        ["fresh", 1, "sign", "failed", (d) => d.fresh.receive(d.answer, T)],
        ["fresh", 2, "digest", "failed", (d) => d.fresh.again(T)],
        // A box that doesn't open is a wrong box.
        [
          "fresh",
          3,
          "decrypt",
          "changed",
          (d) => d.fresh.receive(d.messages[3], T),
        ],
      ])
        for (const [stop, end, why] of [
          [true, "finish", "stopped"],
          [true, "fail", "stopped"],
          [false, "fail", failed],
        ]) {
          const what = `${method}: ${stop ? "stop, " : ""}${end}`;
          const d = await after(k, until);
          if (method === "sign")
            d.answer = (await d.old.type(d.digits, T)).send;
          const held = holdNext(method);
          const working = event(d);
          await held.started;
          if (stop) ended(d[side].stop(), "stopped", what);
          held[end]();
          ended(await working, why, what);
          ended(await event(d), why, what);
        }
    },
  },
  {
    name: "what is given out or taken in can be changed without harm",
    async run(k) {
      const d = await after(k, 3);
      const [one, two, three, four] = d.messages.map((m) => m.slice());
      const spoil = (given) => {
        given.fill(255);
        // Handing it to a worker empties it.
        structuredClone(given.buffer, { transfer: [given.buffer] });
      };
      for (let i = 0; i < 3; i++)
        for (const [given, expected] of [
          [(await d.fresh.receive(two, T)).send, three],
          [(await d.old.receive(three, T)).send, four],
        ]) {
          equal(given, expected, `round ${i}`);
          spoil(given);
        }
      const ready = await d.old.receive(one, T);
      ready.name = "another";
      equal((await d.old.receive(one, T)).name, NAME);
      // A message is taken as it is at the call.
      const e = await devices(k);
      const begun = e.old.receive(e.fresh.send, T);
      spoil(e.fresh.send);
      await begun;
      const typed = await e.old.type(e.digits, T);
      const proving = e.fresh.receive(typed.send, T);
      spoil(typed.send);
      const proof = await proving;
      equal((await e.old.receive(proof.send, T)).is, "handed-over");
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
      const ready = await old.receive(fresh.send, T);
      equal(ready.name, "é".repeat(100));
      const typed = await old.type(fresh.digits, T);
      const proof = await fresh.receive(typed.send, T);
      const handed = await old.receive(proof.send, T);
      const added = await fresh.receive(handed.send, T);
      equal(added.account.set, key.set);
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
