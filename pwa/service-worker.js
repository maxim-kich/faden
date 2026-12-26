// Faden's service worker. The build fills in VERSION and FILES (see
// vite-plugin.ts): every file in dist/, including the chunks loaded on demand,
// so after one visit the app opens and works with no network.
//
// Updates never interrupt writing. A new version installs next to the running
// one and waits; the page shows "Update available" and only asks this worker
// to take over when the writer chooses to reload (or once every Faden tab has
// closed). Other versions' caches stay while a page runs them or a new
// version is on its way (see tidy below).
const VERSION = self.__FADEN_VERSION__;
const FILES = self.__FADEN_FILES__;
const SHELL = "/index.html";
// The build writes this into the page (see vite-plugin.ts).
const STAMP = `name="build" content="${VERSION}"`;
// Named before the rename to Faden and kept on purpose: a new prefix would
// leave the caches of installed copies outside the clean-up below. Never
// rename it; tests/kept-names.test.js pins it.
const PREFIX = "margin-";
const CACHE = PREFIX + VERSION;
// What workers and pages ask each other to learn which version the other
// runs (src/platform/newestUpdate.ts). Pages and workers of different
// versions use it with each other: never rename it.
const WHICH_VERSION = "faden:which-version";
// How long a page has to answer.
const ANSWER_WAIT = 2000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const known = await caches.has(CACHE);
      try {
        // If the server's page is from another version, this install fails
        // and the browser tries again at its next check.
        await fill(await caches.open(CACHE), FILES);
        // A clean-up that started before this install can have removed the
        // cache meanwhile (see tidy): then fail, and install at the next
        // check, rather than wait with nothing to serve.
        if (!(await caches.has(CACHE)))
          throw new Error("The cache was removed during the install.");
      } catch (error) {
        if (!known) await caches.delete(CACHE);
        throw error;
      }
    })(),
  );
  // The first version has no page to wait for. Later ones wait for the writer.
  if (!self.registration.active) self.skipWaiting();
});

/**
 * Fetches `files` of this version into `cache`, straight from the server,
 * never an older copy from the HTTP cache. While a deploy spreads, the server
 * can still answer with another version's page, which needs scripts this
 * version doesn't hold: only the page built with this worker is kept, and
 * otherwise this throws.
 */
async function fill(cache, files) {
  const fresh = (file) => new Request(file, { cache: "reload" });
  const shell = files.includes(SHELL) ? await fetch(fresh(SHELL)) : null;
  if (shell && (!shell.ok || !(await shell.clone().text()).includes(STAMP)))
    throw new Error("The page is from another version.");
  await cache.addAll(files.filter((file) => file !== SHELL).map(fresh));
  if (shell) await cache.put(SHELL, shell);
}

/**
 * Makes sure this version's cache holds its page and every listed file, and
 * fills in what is missing from the network, if it can. A cache can go from
 * under a worker: a clean-up already under way when it installed, or the
 * browser clearing storage. Resolves to whether the cache is whole; without
 * a network it stays as it is, and pages come from the network meanwhile.
 */
async function heal() {
  try {
    const cache = await caches.open(CACHE);
    const missing = [];
    for (const file of FILES)
      if (!(await cache.match(file))) missing.push(file);
    if (missing.length) await fill(cache, missing);
    return true;
  } catch {
    return false;
  }
}

self.addEventListener("message", (event) => {
  // Named before the rename to Faden and kept on purpose: open tabs of an
  // older version send it to this worker when the writer chooses to reload.
  // Never rename it; tests/kept-names.test.js pins it.
  // Kept alive until it has taken effect, so the worker isn't stopped first.
  if (event.data === "margin:activate") event.waitUntil(self.skipWaiting());
  // A page asks which version this worker runs, to know where a reload goes.
  if (event.data === WHICH_VERSION) event.ports[0]?.postMessage(VERSION);
});

self.addEventListener("activate", (event) => {
  // Take over pages opened before the first install, so their chunks loaded
  // later come from the cache too. Old caches are tidied on the next page
  // load, once the page that chose to update has reloaded (see tidy).
  event.waitUntil(self.clients.claim());
  // Not waited for: with a network that hangs, activation would wait, and
  // with it every page load. Each page load checks again (see fetch).
  void heal();
});

// Which caches to keep, run by the active worker on each page load: while a
// worker is installing or waiting, or once another has taken over, none is
// deleted; otherwise a cache is kept
// if it is the active worker's or belongs to a version an open page reports
// running, and every other one is deleted. A page that doesn't answer in
// time (busy, or from a version before the question existed) keeps them
// all, until a later page load.
async function tidy(loading) {
  // Also when another worker has taken over since this one started.
  const active = self.registration.active;
  const busy = () =>
    !!(self.registration.installing || self.registration.waiting) ||
    self.registration.active !== active;
  if (busy()) return;
  const pages = (await self.clients.matchAll({ type: "window" }))
    // The page loading now runs this version.
    .filter((page) => page.id !== loading);
  const versions = await Promise.all(pages.map(askVersion));
  if (versions.some((version) => typeof version !== "string")) return;
  const keep = new Set([CACHE, ...versions.map((version) => PREFIX + version)]);
  for (const name of await caches.keys())
    if (name.startsWith(PREFIX) && !keep.has(name) && !busy())
      await caches.delete(name);
}

function askVersion(page) {
  return new Promise((done) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => done(null), ANSWER_WAIT);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      done(event.data);
    };
    page.postMessage(WHICH_VERSION, [channel.port2]);
  });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // Remote images and anything else from elsewhere go straight to the network.
  // So does /api, kept for the server, and /speech, dictation's files, which
  // the page keeps in a cache of its own (src/platform/speech/files.ts).
  if (
    url.origin !== self.location.origin ||
    url.pathname === "/api" ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/speech/")
  )
    return;
  if (request.mode === "navigate") {
    // Every page is the app: serve this version's shell, so the HTML always
    // matches the scripts this worker holds.
    const healing = heal();
    event.respondWith(
      (async () => {
        const page = () => caches.open(CACHE).then((c) => c.match(SHELL));
        // Only waits for the cache to be filled again if the page is missing.
        let cached = await page();
        if (!cached && (await healing)) cached = await page();
        return cached || fetch(request);
      })(),
    );
    event.waitUntil(healing);
    event.waitUntil(tidy(event.resultingClientId).catch(() => {}));
    return;
  }
  event.respondWith(
    caches
      .open(CACHE)
      .then((cache) => cache.match(url.pathname))
      // A tab still on the version before finds its chunks in that cache.
      .then((cached) => cached || caches.match(url.pathname))
      .then((cached) => cached || fetch(request)),
  );
});
