// The offline worker's caches: which versions' caches it keeps, whatever
// order they were made in, and that it never removes one while another
// version installs or waits. Runs pwa/service-worker.js itself against
// stand-ins for the browser.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(
  new URL("../pwa/service-worker.js", import.meta.url),
  "utf8",
);
const later = (ms = 1) => new Promise((done) => setTimeout(done, ms));

/** Answers on the other port, a moment later. */
class Channel {
  constructor() {
    this.port1 = { onmessage: null };
    this.port2 = {
      postMessage: (data) =>
        void later().then(() => this.port1.onmessage?.({ data })),
    };
  }
}

/**
 * The worker for build `version`, with the caches named in `caches` (in the
 * order they were made), open pages running `pages` (a version, or null for
 * one that doesn't answer), and `installing` / `waiting` set as given.
 */
function start({
  version,
  caches = [],
  pages = [],
  installing,
  waiting,
  stored = new Map(caches.map((name) => [name, new Map()])),
}) {
  const handlers = {};
  const self = {
    __FADEN_VERSION__: version,
    __FADEN_FILES__: ["/index.html", "/assets/app.js"],
    location: { origin: "https://writer.example" },
    addEventListener: (type, run) => (handlers[type] = run),
    skipWaiting: () => Promise.resolve(),
    registration: { installing: installing ?? null, waiting: waiting ?? null },
    clients: {
      claim: async () => {},
      matchAll: async () =>
        pages.map((running, i) => ({
          id: `page-${i}`,
          postMessage: (message, [port]) => {
            if (message === "faden:which-version" && running !== null)
              port.postMessage(running);
          },
        })),
    },
  };
  const active = { name: "active" };
  self.registration.active = active;
  const cacheStorage = {
    keys: async () => [...stored.keys()],
    has: async (name) => stored.has(name),
    // A deletion can be held, to finish later, as browsers allow.
    delete: async (name) => {
      await world.deletions;
      return stored.delete(name);
    },
    open: async (name) => {
      if (!stored.has(name)) stored.set(name, new Map());
      const entries = stored.get(name);
      return {
        match: async (key) => entries.get(key),
        put: async (key, value) => void entries.set(key, value),
        addAll: async (requests) => {
          for (const request of requests)
            entries.set(request.url, await world.fetch(request));
        },
      };
    },
    match: async () => undefined,
  };
  const world = {
    stored,
    self,
    deletions: undefined,
    fetch: async () => ({ ok: true }),
  };
  const context = vm.createContext({
    self,
    caches: cacheStorage,
    fetch: (request) => world.fetch(request),
    Request: class {
      constructor(url) {
        this.url = url;
      }
    },
    URL,
    MessageChannel: Channel,
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(source, context);
  /** A page load; resolves once the worker's clean-up is done. */
  world.load = async () => (await world.navigate()).waited;
  /** A page load: what the worker answers, and when its work is done. */
  world.navigate = async () => {
    const waits = [];
    let response;
    handlers.fetch({
      request: {
        method: "GET",
        mode: "navigate",
        url: "https://writer.example/",
      },
      resultingClientId: "loading",
      respondWith: (promise) => (response = promise),
      waitUntil: (promise) => waits.push(promise),
    });
    return { response, waited: Promise.all(waits) };
  };
  /** Whether it answers a page's request for this address. */
  world.answers = (url) => {
    let answered = false;
    handlers.fetch({
      request: { method: "GET", mode: "cors", url },
      respondWith: () => (answered = true),
      waitUntil: () => {},
    });
    return answered;
  };
  world.activate = async () => {
    const waits = [];
    handlers.activate({ waitUntil: (promise) => waits.push(promise) });
    await Promise.all(waits);
  };
  world.install = async () => {
    const waits = [];
    handlers.install({ waitUntil: (promise) => waits.push(promise) });
    await Promise.all(waits);
  };
  world.message = (data, ports = []) => {
    const waits = [];
    handlers.message({ data, ports, waitUntil: (p) => waits.push(p) });
    return waits;
  };
  world.names = () => [...stored.keys()].sort();
  /** A server that answers with this version's files, or no network. */
  world.network = (up) =>
    (world.fetch = async (request) => {
      if (!up) throw new TypeError("Failed to fetch");
      return {
        ok: true,
        url: request.url,
        clone: () => ({
          text: async () => `<meta name="build" content="${version}" />`,
        }),
      };
    });
  return world;
}

test("keeps the active version's cache and those of versions open pages run, and deletes the rest", async () => {
  const w = start({
    version: "c",
    caches: ["margin-a", "margin-b", "margin-c", "other-cache"],
    pages: ["a"],
  });
  await w.load();
  assert.deepEqual(w.names(), ["margin-a", "margin-c", "other-cache"]);
});

test("a version reused after newer ones (a rollback) clears the caches made after its own", async () => {
  // a's cache was made first; b and c came later and nobody runs them.
  const w = start({
    version: "a",
    caches: ["margin-a", "margin-b", "margin-c"],
  });
  await w.load();
  assert.deepEqual(w.names(), ["margin-a"]);
});

test("while a reused version installs into its old cache, nothing is deleted", async () => {
  // b is active; a is deployed again and installs into margin-a, which was
  // made before margin-b, and no page runs a.
  const w = start({
    version: "b",
    caches: ["margin-a", "margin-b"],
    installing: { name: "a" },
  });
  await w.load();
  assert.deepEqual(w.names(), ["margin-a", "margin-b"]);
});

test("while a version waits, nothing is deleted", async () => {
  const w = start({
    version: "b",
    caches: ["margin-a", "margin-b"],
    waiting: { name: "a" },
  });
  await w.load();
  assert.deepEqual(w.names(), ["margin-a", "margin-b"]);
});

test("a page that doesn't say which version it runs keeps every cache", async () => {
  const w = start({
    version: "c",
    caches: ["margin-a", "margin-b", "margin-c"],
    pages: ["c", null],
  });
  await w.load();
  assert.deepEqual(w.names(), ["margin-a", "margin-b", "margin-c"]);
});

test("a version that starts installing during the clean-up stops it", async () => {
  const w = start({
    version: "c",
    caches: ["margin-a", "margin-b", "margin-c"],
    pages: ["c"],
  });
  const loading = w.load();
  w.self.registration.installing = { name: "d" };
  await loading;
  assert.deepEqual(w.names(), ["margin-a", "margin-b", "margin-c"]);
});

test("another worker taking over during the clean-up stops it", async () => {
  const w = start({
    version: "b",
    caches: ["margin-a", "margin-b", "margin-c"],
    pages: ["b"],
  });
  const loading = w.load();
  w.self.registration.active = { name: "c" };
  await loading;
  assert.deepEqual(w.names(), ["margin-a", "margin-b", "margin-c"]);
});

test("an install whose cache was removed meanwhile fails, to install again later", async () => {
  const w = start({ version: "d", caches: ["margin-c"] });
  w.self.registration.active = { name: "c" };
  w.fetch = async (request) => {
    if (request.url === "/assets/app.js") w.stored.delete("margin-d");
    return {
      ok: true,
      clone: () => ({ text: async () => '<meta name="build" content="d" />' }),
    };
  };
  await assert.rejects(w.install(), /removed during the install/);
  assert.deepEqual(w.names(), ["margin-c"]);
});

test("an install that keeps its cache succeeds", async () => {
  const w = start({ version: "d", caches: ["margin-c"] });
  w.self.registration.active = { name: "c" };
  w.fetch = async () => ({
    ok: true,
    clone: () => ({ text: async () => '<meta name="build" content="d" />' }),
  });
  await w.install();
  assert.deepEqual(w.names(), ["margin-c", "margin-d"]);
});

test("says which version it runs, and is kept alive until it takes over when asked", async () => {
  const w = start({ version: "c" });
  const answers = [];
  w.message("faden:which-version", [{ postMessage: (v) => answers.push(v) }]);
  assert.deepEqual(answers, ["c"]);
  assert.equal(w.message("margin:activate").length, 1);
});

for (const network of [true, false])
  test(`a cache removed by a clean-up already under way when the same version installed again: activated ${network ? "with a network, it fills it again and serves its page" : "with no network, it fails plainly and serves from the network when it can"}`, async () => {
    // b is active and tidies, nobody runs a: the deletion of margin-a starts,
    // and is held.
    const stored = new Map([
      ["margin-a", new Map([["/index.html", "a page"]])],
      ["margin-b", new Map()],
    ]);
    const b = start({ version: "b", stored });
    let finish;
    b.deletions = new Promise((done) => (finish = done));
    const tidying = b.load();
    await later(5);
    // a, byte for byte the same as before, installs into margin-a, which
    // is still there, and passes its own check.
    const a = start({ version: "a", stored });
    a.self.registration.active = { name: "b" };
    a.network(true);
    await a.install();
    assert.ok(stored.get("margin-a").has("/index.html"));
    // Then the deletion finishes: a's cache is gone.
    finish();
    await tidying;
    assert.equal(stored.has("margin-a"), false);

    // a takes over.
    a.network(network);
    await a.activate();
    const { response, waited } = await a.navigate();
    if (network) {
      const page = await response;
      assert.equal(page.url, "/index.html");
      await waited;
      assert.deepEqual([...stored.get("margin-a").keys()].sort(), [
        "/assets/app.js",
        "/index.html",
      ]);
    } else {
      await assert.rejects(response, /Failed to fetch/);
      await waited;
      assert.equal(stored.get("margin-a")?.size ?? 0, 0);
    }
  });

test("a whole cache is left as it is, with no request to the server", async () => {
  const stored = new Map([
    [
      "margin-a",
      new Map([
        ["/index.html", "a page"],
        ["/assets/app.js", "a script"],
      ]),
    ],
  ]);
  const a = start({ version: "a", stored });
  let requests = 0;
  a.fetch = async () => {
    requests++;
    throw new TypeError("Failed to fetch");
  };
  await a.activate();
  const { response, waited } = await a.navigate();
  assert.equal(await response, "a page");
  await waited;
  assert.equal(requests, 0);
});

test("dictation's files go past the worker: neither answered nor kept by it", () => {
  const w = start({ version: "a" });
  assert.equal(w.answers("https://writer.example/speech/1/a.gz"), false);
  assert.equal(w.answers("https://writer.example/assets/app.js"), true);
});
