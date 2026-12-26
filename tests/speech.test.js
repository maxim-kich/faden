// Dictation's engine around the engine itself: the languages kept on this
// device (src/platform/speech/files.ts), against stand-ins for the browser's
// cache, locks and network, and the words told on.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadTs } from "./load-ts.js";

globalThis.window ??= {};
const K = await loadTs("platform/speech/kept.ts");
const { heardAgain, heardWords } = await loadTs("core/heardWords.ts");
const { readEvents } = await loadTs("platform/speech/tinyasr.ts");
const { SPOKEN_LANGUAGES } = await loadTs("core/spokenText.ts");

test("every language that can be chosen has a file, and one only", () => {
  for (const { code } of SPOKEN_LANGUAGES)
    assert.equal(
      K.LANGUAGE_FILES.filter(({ languages }) => languages.includes(code))
        .length,
      1,
      code,
    );
});

// Small files in place of the large ones.
const content = new Map();
for (const file of [...K.ENGINE_FILES, ...K.LANGUAGE_FILES]) {
  const data = Buffer.from(`the file ${file.name}`);
  content.set(file.name, data);
  file.size = data.length;
  file.sum = createHash("sha256").update(data).digest("hex");
}
const fileOf = (code) => K.fileWith(code);

const kept = new Map();
let onPut = () => {};
globalThis.caches = {
  open: async (name) => {
    assert.equal(name, K.SPEECH_CACHE);
    return {
      keys: async () => [...kept.keys()].map((url) => ({ url })),
      match: async (url) => kept.get(url),
      put: async (url, response) => {
        await onPut();
        kept.set(url, response);
      },
      delete: async (url) => kept.delete(url),
    };
  },
};
const locks = new Map();
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    locks: {
      async request(name, { signal }, work) {
        const before = locks.get(name) ?? Promise.resolve();
        const mine = before.then(() => {
          signal?.throwIfAborted();
          return work();
        });
        locks.set(
          name,
          mine.catch(() => {}),
        );
        return mine;
      },
    },
  },
});
const channels = new Set();
globalThis.BroadcastChannel = class {
  constructor() {
    channels.add(this);
  }
  postMessage(data) {
    for (const other of channels)
      if (other !== this) queueMicrotask(() => other.onmessage({ data }));
  }
};

/** What was asked for; `answer(name)` may answer otherwise or later. */
let asked = [];
let answer = async () => undefined;
globalThis.fetch = async (url, { signal }) => {
  const name = url.replace("/speech/1/", "");
  asked.push(name);
  const other = await answer(name);
  signal.throwIfAborted();
  return other ?? new Response(content.get(name));
};
const logged = console.error;

/** Tabs with nothing on this device. */
let copies = 0;
async function tabs(count = 1) {
  kept.clear();
  locks.clear();
  channels.clear();
  asked = [];
  answer = async () => undefined;
  onPut = () => {};
  console.error = () => {};
  const opened = [];
  for (let i = 0; i < count; i++) {
    const tab = await loadTs("platform/speech/files.ts", `tab${copies++}`);
    await tab.followFiles();
    opened.push(tab);
  }
  return opened;
}
test.afterEach(() => (console.error = logged));
const settled = () => new Promise((done) => setTimeout(done, 5));
const engineSize = () => K.ENGINE_FILES.reduce((sum, f) => sum + f.size, 0);

test("a language is downloaded once, with the engine and the languages in its file, and nothing before it is asked for", async () => {
  const [tab] = await tabs();
  assert.deepEqual(tab.languageState("en"), {
    state: "available",
    size: engineSize() + fileOf("en").size,
  });
  assert.deepEqual(asked, []);
  const seen = [];
  tab.subscribeFiles(() => {
    const now = tab.languageState("en");
    if (now.state === "downloading") seen.push(now.progress);
  });
  await tab.downloadLanguage("en");
  assert.deepEqual(asked, [
    ...K.ENGINE_FILES.map(({ name }) => name),
    fileOf("en").name,
  ]);
  assert.deepEqual(
    seen,
    [...seen].sort((a, b) => a - b),
  );
  assert.equal(seen.at(-1), 1);
  // The space it takes here is what is kept, once for all of them.
  const stored = await kept
    .get(K.keyOf(fileOf("en")))
    .clone()
    .arrayBuffer();
  for (const code of fileOf("en").languages)
    assert.deepEqual(
      tab.languageState(code),
      { state: "ready", size: stored.byteLength },
      code,
    );
  // The next one needs its own file only.
  asked = [];
  assert.deepEqual(tab.languageState("de"), {
    state: "available",
    size: fileOf("de").size,
  });
  await tab.downloadLanguage("de");
  assert.deepEqual(asked, [fileOf("de").name]);
});

test("a download that goes wrong says why and can be tried again", async () => {
  const offline = () => {
    throw new TypeError("Failed to fetch");
  };
  const last = fileOf("en").name;
  for (const [why, wrong] of [
    ["network", offline],
    ["unavailable", () => new Response("no", { status: 503 })],
    // Not the whole file, more than it, and another one of its length.
    ["damaged", () => new Response(content.get(last).subarray(1))],
    ["damaged", () => new Response(content.get(last) + "x")],
    ["damaged", () => new Response("x".repeat(content.get(last).length))],
  ]) {
    const [tab] = await tabs();
    answer = async (name) => (name === last ? wrong() : undefined);
    await tab.downloadLanguage("en");
    assert.deepEqual(tab.languageState("en"), {
      state: "failed",
      why,
      size: fileOf("en").size,
    });
    assert.equal(kept.has(K.keyOf(fileOf("en"))), false);
    // What came whole before is kept.
    asked = [];
    answer = async () => undefined;
    await tab.downloadLanguage("en");
    assert.deepEqual(asked, [last]);
    assert.equal(tab.languageState("en").state, "ready");
  }
});

test("no room on the device is said as that", async () => {
  const [tab] = await tabs();
  onPut = () => {
    throw new DOMException("full", "QuotaExceededError");
  };
  await tab.downloadLanguage("en");
  assert.deepEqual(tab.languageState("en"), {
    state: "failed",
    why: "full",
    size: engineSize() + fileOf("en").size,
  });
});

test("a download is stopped, and started again at once", async () => {
  const [tab] = await tabs();
  let go;
  answer = () => new Promise((done) => (go = () => done(undefined)));
  const first = tab.downloadLanguage("en");
  await settled();
  await tab.cancelDownload("en");
  assert.equal(tab.languageState("en").state, "available");
  const second = tab.downloadLanguage("en");
  answer = async () => undefined;
  go();
  await Promise.all([first, second]);
  assert.equal(tab.languageState("en").state, "ready");
});

test("a language is taken off the device, unless another one that is wanted is in its file", async () => {
  const [tab] = await tabs();
  await tab.downloadLanguage("en");
  await tab.removeLanguage("en", ["uk"]);
  assert.equal(tab.languageState("en").state, "ready");
  await tab.removeLanguage("en", ["de"]);
  assert.equal(tab.languageState("uk").state, "available");
  assert.equal(kept.has(K.keyOf(fileOf("en"))), false);
  // Another language would need the engine.
  assert.ok(kept.has(K.keyOf(K.ENGINE_FILES[0])));
});

test("two tabs download a file once, and both know it is there and when it goes", async () => {
  const [one, two] = await tabs(2);
  await Promise.all([one.downloadLanguage("en"), two.downloadLanguage("en")]);
  assert.equal(asked.length, K.ENGINE_FILES.length + 1);
  assert.equal(new Set(asked).size, asked.length);
  await settled();
  assert.equal(two.languageState("en").state, "ready");
  await one.removeLanguage("en", []);
  await settled();
  assert.equal(two.languageState("en").state, "available");
});

test("a language removed in one tab while another downloads it isn't on the device afterwards", async () => {
  const [one, two] = await tabs(2);
  let go;
  const last = fileOf("en").name;
  answer = (name) =>
    name === last
      ? new Promise((done) => (go = () => done(undefined)))
      : undefined;
  const loading = one.downloadLanguage("en");
  while (!go) await settled();
  const removing = two.removeLanguage("en", []);
  await settled();
  go();
  await Promise.all([loading, removing]);
  await settled();
  assert.equal(kept.has(K.keyOf(fileOf("en"))), false);
  assert.equal(one.languageState("en").state, "available");
  assert.equal(two.languageState("en").state, "available");
});

const words = (text) => text.split(" ").map((text) => ({ text }));

test("words that settle aren't told a second time as open ones", () => {
  const partial = (open, tail = "") => ({
    type: "partial",
    open: words(open),
    tail: words(tail),
  });
  const commit = (text) => ({ type: "commit", words: words(text) });
  assert.equal(readEvents([]), null);
  assert.deepEqual(readEvents([partial("It rained", "all")]), {
    settled: "",
    open: "It rained all",
  });
  assert.deepEqual(readEvents([partial("It rained."), commit("It rained.")]), {
    settled: "It rained.",
    open: "",
  });
  assert.deepEqual(readEvents([commit("It rained."), partial("Then...")]), {
    settled: "It rained.",
    open: "Then",
  });
  // A full stop that was only a guess: the sentence goes on.
  assert.equal(
    readEvents([partial("Up to 25.", "years")]).open,
    "Up to 25 years",
  );
  assert.equal(
    readEvents([partial("It rained.", "Then")]).open,
    "It rained. Then",
  );
  // The last words of all.
  assert.deepEqual(readEvents([commit("and then...")], true), {
    settled: "and then",
    open: "",
  });
});

test("words the writer took over are left out when they are heard again", () => {
  const again = (taken, heard) =>
    heardAgain(taken.split(" "), heard.split(" "));
  assert.equal(again("no body", "nobody asked"), 1);
  assert.equal(again("and nobody", "And nobody asked."), 2);
  assert.equal(again("the mourning", "The morning was quiet"), 2);

  const told = [];
  const hearing = heardWords({
    onInterim: (words) => told.push(["…", words]),
    onFinal: (words) => told.push(["=", words]),
  });
  const last = () => told.splice(0);
  hearing.hear("", "the mourning");
  hearing.settle();
  last();
  hearing.hear("", "the morning was");
  assert.deepEqual(last(), [["…", "was"]]);
  // Only the first of them settles, then the rest with new ones.
  hearing.hear("The", "morning was");
  assert.deepEqual(last(), [["…", "was"]]);
  hearing.hear("morning was quiet.", "");
  assert.deepEqual(last(), [
    ["=", "was quiet."],
    ["…", ""],
  ]);
  // Then everything is told again.
  hearing.hear("The morning", "");
  assert.deepEqual(last()[0], ["=", "The morning"]);
});

test("the page may use its own microphone and WebAssembly, and no other eval, on the web and on the desktop", () => {
  const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
  const web = read("../public/_headers");
  for (const text of [web, read("../desktop/page.js")])
    assert.equal(
      text.match(/script-src ([^;"]+)/)[1],
      "'self' 'wasm-unsafe-eval'",
    );
  assert.match(web, /camera=\(\), microphone=\(self\),/);
});
