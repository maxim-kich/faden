// Faden's service worker. The build fills in VERSION and FILES (see
// vite-plugin.ts): every file in dist/, including the chunks loaded on demand,
// so after one visit the app opens and works with no network.
//
// Updates never interrupt writing. A new version installs next to the running
// one and waits; the page shows "Update available" and only asks this worker
// to take over when the writer chooses to reload (or once every Faden tab has
// closed). The cache of the version before stays, so a tab still running it
// can load its remaining chunks.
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
const KEEP = 2;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const known = await caches.has(CACHE);
      try {
        const cache = await caches.open(CACHE);
        // Straight from the server, never an older copy from the HTTP cache.
        const fresh = (file) => new Request(file, { cache: "reload" });
        // While a deploy spreads, the server can still answer with another
        // version's page, which needs scripts this version doesn't hold.
        // Only the page built with this worker is kept; otherwise this
        // install fails and the browser tries again at its next check.
        const shell = await fetch(fresh(SHELL));
        if (!shell.ok || !(await shell.clone().text()).includes(STAMP))
          throw new Error("The page is from another version.");
        await cache.addAll(FILES.filter((file) => file !== SHELL).map(fresh));
        await cache.put(SHELL, shell);
      } catch (error) {
        if (!known) await caches.delete(CACHE);
        throw error;
      }
    })(),
  );
  // The first version has no page to wait for. Later ones wait for the writer.
  if (!self.registration.active) self.skipWaiting();
});

self.addEventListener("message", (event) => {
  // Named before the rename to Faden and kept on purpose: open tabs of an
  // older version send it to this worker when the writer chooses to reload.
  // Never rename it; tests/kept-names.test.js pins it.
  if (event.data === "margin:activate") self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Cache names come back oldest first: keep this version and the one
      // before it.
      const ours = (await caches.keys()).filter(
        (name) => name.startsWith(PREFIX) && name !== CACHE,
      );
      const keep = new Set([CACHE, ...ours.slice(1 - KEEP)]);
      for (const name of await caches.keys())
        if (name.startsWith(PREFIX) && !keep.has(name))
          await caches.delete(name);
      // Take over pages opened before the first install, so their chunks
      // loaded later come from the cache too.
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // Remote images and anything else from elsewhere go straight to the network.
  // So does /api, kept for the server.
  if (
    url.origin !== self.location.origin ||
    url.pathname === "/api" ||
    url.pathname.startsWith("/api/")
  )
    return;
  if (request.mode === "navigate") {
    // Every page is the app: serve this version's shell, so the HTML always
    // matches the scripts this worker holds.
    event.respondWith(
      caches
        .open(CACHE)
        .then((cache) => cache.match(SHELL))
        .then((cached) => cached || fetch(request)),
    );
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
