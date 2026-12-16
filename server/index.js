import express from "express";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The starting app serves writing only. It starts no AI process and offers no
// account, research, or model endpoints. Its waitlist is a stand-in for the
// live one (cloudflare/worker.js), with the same answers, kept in memory
// until the server stops, so `npm start` and previews can join it.
const builtApp = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../dist",
);
// `dist` lets tests serve a copy of the built app as a "new deploy".
export async function createApp({ dist = builtApp } = {}) {
  const app = express();
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (!req.path.startsWith("/api/")) return next();
    try {
      const host = new URL(`http://${req.headers.host}`).hostname;
      const allowed = [
        "localhost",
        "127.0.0.1",
        "[::1]",
        ...(process.env.APP_ORIGIN
          ? [new URL(process.env.APP_ORIGIN).hostname]
          : []),
      ];
      if (!allowed.includes(host))
        return res
          .status(403)
          .json({ error: "This server accepts local app requests only." });
      if (
        req.headers["sec-fetch-site"] === "cross-site" ||
        (req.headers.origin &&
          new URL(req.headers.origin).host !== req.headers.host)
      )
        return res
          .status(403)
          .json({ error: "Cross-site requests are not allowed." });
    } catch {
      return res.status(403).json({ error: "Invalid request origin." });
    }
    next();
  });
  app.get("/api/status", (_req, res) => res.json({ mode: "writer" }));
  const waitlist = new Set();
  app.post("/api/waitlist", express.json({ limit: "4kb" }), (req, res) => {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const text = (value) => (typeof value === "string" ? value.trim() : "");
    // The hidden field people leave empty: answered as added, nothing kept.
    if (text(body.website)) return res.status(201).json({ status: "added" });
    const firstName = text(body.firstName);
    const lastName = text(body.lastName);
    const email = text(body.email).toLowerCase();
    const name = (value) => value.length >= 1 && value.length <= 100;
    if (
      !name(firstName) ||
      !name(lastName) ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    )
      return res
        .status(400)
        .json({ error: "A first name, last name and email are needed." });
    if (waitlist.has(email)) return res.json({ status: "already" });
    waitlist.add(email);
    res.status(201).json({ status: "added" });
  });
  app.use("/api", (_req, res) =>
    res
      .status(404)
      .json({ error: "This version contains writing tools only." }),
  );
  // Built files have content hashes in their names and never change. Every
  // other file (the page, sw.js, the manifest, icons) is checked with the
  // server on each load, so a new deploy reaches the service worker at once.
  // The page also says "no-transform", as on Cloudflare (public/_headers).
  const PAGE_CACHE = "no-cache, no-transform";
  app.use(
    express.static(dist, {
      setHeaders(res, file) {
        const name = path.relative(dist, file);
        res.setHeader(
          "Cache-Control",
          name.startsWith("assets" + path.sep)
            ? "public, max-age=31536000, immutable"
            : name === "index.html"
              ? PAGE_CACHE
              : "no-cache",
        );
      },
    }),
  );
  app.get("/{*path}", (_req, res) => {
    res.setHeader("Cache-Control", PAGE_CACHE);
    res.sendFile(path.join(dist, "index.html"));
  });
  app.use((err, _req, res, _next) =>
    res.status(400).json({
      error: err.message || "Request failed.",
    }),
  );
  return app;
}
export async function startServer({
  port = Number(process.env.PORT) || 3001,
  host = process.env.HOST || "127.0.0.1",
  ...options
} = {}) {
  const app = await createApp(options);
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => resolve(server));
    server.on("error", reject);
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const server = await startServer();
  console.log(`Faden: http://127.0.0.1:${server.address().port}`);
}
