// What a writer's day asks of the server and writes there, for the numbers in
// docs/maintainers/locked-files.md: two devices with the app's own sync
// (src/platform/sync/driver.ts), against the server's own code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ADA, codeIn } from "./account-site.js";
import { device } from "./account-app.js";
import { site } from "./locked-files-site.js";
import { file } from "./sync-devices.js";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

Object.defineProperty(globalThis.navigator, "locks", {
  configurable: true,
  value: { request: async (_name, _how, run) => run({}) },
});
Object.defineProperty(globalThis.navigator, "storage", {
  configurable: true,
  value: { estimate: async () => ({ quota: 1e12, usage: 0 }) },
});
globalThis.navigator.userAgent ??= "";
globalThis.pages = {};
globalThis.document = new EventTarget();
globalThis.window = new EventTarget();

/** A device with a page of its own: a key on one is none on the other. */
async function signIn(w, name) {
  globalThis.pages[name] = { isSeen: true, window: new EventTarget() };
  const page = `globalThis.pages.${name}`;
  const d = await device(
    w,
    [
      ['document.visibilityState === "visible"', `${page}.isSeen`],
      ["    running = true;", `    running = ${page}.isBusy = true;`],
      [
        "    running = false;\n    if",
        `    running = ${page}.isBusy = false;\n    if`,
      ],
      [
        "for (const name of uses) window.add",
        `for (const name of uses) ${page}.window.add`,
      ],
      [
        "for (const name of uses) window.remove",
        `for (const name of uses) ${page}.window.remove`,
      ],
      [
        'document.addEventListener("vis',
        `${page}.window.addEventListener("vis`,
      ],
    ].map(([from, to]) => ({ path: "platform/sync/driver.ts", from, to })),
  );
  await d.askForCode(ADA, w.now);
  await d.enterCode(codeIn((await w.sent()).at(-1).text), w.now);
  return Object.assign(d, { page: globalThis.pages[name], name });
}

/** Faden is open on `d`, with the timers of both. */
async function open(d, docs, timers) {
  const { w } = d;
  const saved = new Set();
  let ids = 0;
  let batch = null;
  const a = {
    d,
    writing: { version: 1, docs, folders: [], settings: {}, sources: [] },
    doc: () => a.writing.docs.find(({ id }) => id === "a"),
    text: () => a.doc()?.markdown,
    save: () => saved.forEach((tell) => tell()),
    key: () => d.page.window.dispatchEvent(new Event("keydown")),
    see(isSeen) {
      d.page.isSeen = isSeen;
      d.page.window.dispatchEvent(new Event("visibilitychange"));
    },
    write(markdown) {
      const updated = new Date(w.now).toISOString();
      const docs = a.writing.docs.map((doc) =>
        doc.id === "a" ? { ...doc, markdown, updated } : doc,
      );
      a.writing = { ...a.writing, docs };
      a.save();
    },
  };
  const driver = await d.rounds();
  a.stop = driver.keepSending(
    {
      isBehind: async () => false,
      stored: () => a.writing,
      trash: async () => [],
      forgetTrace: async () => {},
      newId: () => `${d.name}-${++ids}`,
      now: () => w.now,
      onSaved: (tell) => (saved.add(tell), () => saved.delete(tell)),
      days: () => 30,
      spare: () => {},
      onRead: () => () => {},
      taking: {
        quiet: async () => true,
        isUnsaved: () => false,
        hasBatch: async (_set, id) => id === batch,
        async write(_before, after, id) {
          a.writing = after;
          batch = id;
          a.save();
          return "stored";
        },
        trash: { keep: async () => [], remove: async () => {} },
        copies: {
          newId: () => "copy",
          keep: async () => {},
          count: async () => {},
          drop: async () => {},
        },
        nameOf: () => ({ name: "" }),
        isKept: () => true,
        blank: () => file("blank", ""),
        version: "1",
      },
    },
    {
      set(run, ms) {
        const timer = { run, at: w.now + ms };
        timers.add(timer);
        return timer;
      },
      clear: (timer) => timers.delete(timer),
    },
  );
  return a;
}

/** Both devices of one writer, with Faden open and the same file on them. */
async function both(markdown) {
  const w = await site();
  await w.invite(ADA);
  const mac = await signIn(w, "mac");
  const made = await mac.newRecoveryKey();
  assert.equal((await made.save()).keys, "ready");
  w.now += 5 * MINUTE;
  const phone = await signIn(w, "phone");
  assert.equal((await phone.openWithRecoveryKey(made.code)).keys, "ready");
  for (const d of [mac, phone]) {
    const { connection: by } = await d.connection();
    await d.openAbout(by.set);
    await d.switchSending(by.set, by.account, true);
    by.end();
  }
  const timers = new Set();
  const settle = async () => {
    for (let quiet = 0; quiet < 12; quiet++) {
      await new Promise(setImmediate);
      if ([mac, phone].some((d) => d.page.isBusy || d.waiting.size)) quiet = 0;
    }
  };
  /** Time passes, with all that is done in it. */
  const pass = async (ms) => {
    const end = w.now + ms;
    for (;;) {
      await settle();
      const next = [...timers].sort((a, b) => a.at - b.at)[0];
      if (!next || next.at > end) break;
      w.now = Math.max(w.now, next.at);
      timers.delete(next);
      next.run();
    }
    w.now = end;
  };
  const one = await open(mac, [file("a", markdown)], timers);
  await pass(0);
  const other = await open(phone, [], timers);
  await pass(MINUTE);
  assert.equal(other.text(), markdown);
  /** What was asked since the last time, and how much of it sent a file. */
  const asked = () => {
    const all = [mac, phone].map((d) => d.asked.splice(0));
    const sent = all.flat().filter((what) => what.startsWith("PUT")).length;
    return { mac: all[0].length, phone: all[1].length, sent };
  };
  asked();
  return { w, mac: one, phone: other, pass, asked };
}

test("a writer's day asks and writes no more than the docs say", async () => {
  const { w, mac, phone, pass, asked } = await both("It was night.");
  // The same day each time.
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const between = (from, to) => from + random() * (to - from);
  /** For how many seconds the writer stops: a word, a thought, or a coffee. */
  const pause = () => {
    const which = random();
    if (which < 0.6) return between(2, 8);
    if (which < 0.87) return between(10, 30);
    if (which < 0.97) return between(30, 90);
    return between(180, 480);
  };
  const end = w.now + 2 * HOUR;
  for (let n = 0; w.now < end;) {
    const writes = -Math.log(1 - random()) * 25;
    for (let at = 0; at < writes; at += 2) {
      mac.key();
      await pass(2 * SECOND);
      mac.write(`It was day ${++n}.`);
    }
    await pass(pause() * SECOND);
  }
  const writing = asked();
  // Then the one is left, and the other stays open. It has the last words soon.
  mac.see(false);
  await pass(11 * SECOND);
  assert.equal(phone.text(), mac.text());
  mac.stop();
  await pass(6 * HOUR);
  phone.stop();
  const after = asked();
  const requests = writing.mac + writing.phone + after.phone + after.mac;
  const sent = writing.sent + after.sent;
  const says = JSON.stringify({ requests, sent, writing, after });
  // 1,050 and 76. Before, with a pause of 3 seconds, 2,611 and 211.
  assert.ok(requests < 1150 && sent < 90, says);
});

test("after something came in it is asked every 30 seconds, and as somebody came every 10 all the same", async () => {
  // The phone was opened a minute ago, and took in what there was.
  const { mac, phone, pass, asked } = await both("It was night.");
  await pass(MINUTE);
  assert.equal(asked().phone, 6);
  await pass(15 * MINUTE);
  asked();
  await pass(5 * MINUTE);
  const before = asked().phone;
  assert.ok(before <= 6, `${before} in five minutes`);
  mac.write("It was day.");
  await pass(70 * SECOND + MINUTE);
  assert.equal(phone.text(), "It was day.");
  asked();
  await pass(5 * MINUTE);
  const after = asked().phone;
  assert.ok(after >= 10 && after <= 12, `${after} in five minutes`);
  mac.stop();
  phone.stop();
});

test("two devices that write at once end with the same text, and no word is lost", async () => {
  for (const isSame of [false, true]) {
    const { mac, phone, pass } = await both("One.\n\nTwo.");
    /** All words that ever stood there. */
    const words = [];
    const on = (a, at, name) => (n) => {
      const word = `${name}${n}`;
      words.push(word);
      const all = a.text().split("\n\n");
      all[at] += ` ${word}`;
      a.key();
      a.write(all.join("\n\n"));
    };
    const here = on(mac, 0, "mac");
    const there = on(phone, isSame ? 0 : 1, "phone");
    for (let n = 0; n < 300; n++) {
      here(n);
      await pass(1000);
      there(n);
      await pass(1000);
    }
    await pass(MINUTE);
    mac.see(false);
    await pass(2 * MINUTE);
    assert.equal(phone.text(), mac.text());
    const { revisions } = phone.doc();
    const all = [phone.text(), ...revisions.map((one) => one.markdown)];
    const has = all.flatMap((text) => text.split(/\s+/));
    const lost = words.filter((word) => !has.includes(word));
    const kept = revisions.filter(({ name }) => name !== undefined).length;
    // In ten minutes. In the same paragraph both are kept each time.
    assert.ok(kept <= (isSame ? 14 : 2), `${kept} versions`);
    assert.deepEqual(lost, []);
    mac.stop();
    phone.stop();
  }
});
