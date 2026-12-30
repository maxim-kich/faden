import express from "express";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PAGE_HEADERS, resultPage } from "../cloudflare/confirm-page.js";
import { confirmationEmail } from "../cloudflare/email.js";
import {
  KEEP_UNCONFIRMED,
  KEY_HEADER,
  KEYS_KEPT,
  RESEND_AFTER,
} from "../cloudflare/waitlist.js";

// The starting app serves writing only. It starts no AI process and offers no
// research or model endpoints. Accounts, which the app doesn't use yet, are the
// live site's own code (server/account.js). Its waitlist is a stand-in for the
// live one (cloudflare/worker.js), with the same answers, kept in memory
// until the server stops, so `npm start` and previews can join it. Its
// confirmation email isn't sent: /api/waitlist/outbox shows it, with the
// link to confirm.
const builtApp = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../dist",
);
// Dictation's engine and languages, as cloudflare/ serves them; too large for
// the repository. Without them a language just can't be downloaded.
const speechFiles = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../speech/files",
);
// `dist` lets tests serve a copy of the built app as a "new deploy".
export async function createApp({
  dist = builtApp,
  speech = speechFiles,
} = {}) {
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
  // Entries by email: { sentAt, confirmed }, and links by token: { email,
  // createdAt }; every link sent works for 7 days. Keys by the SHA-256 of
  // the key the app sent with a join: { email }, the newest 5 of each
  // email, for /api/waitlist/status. The email is
  // never sent: it is logged, and /api/waitlist/outbox lists it with its
  // link, so a preview can be clicked through.
  const waitlist = new Map();
  const tokens = new Map();
  const outbox = [];
  const keys = new Map();
  const KEY = /^[A-Za-z0-9_-]{22,128}$/;
  const hashOf = (key) => createHash("sha256").update(key).digest("hex");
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
    if (
      body.key !== undefined &&
      !(typeof body.key === "string" && KEY.test(body.key))
    )
      return res.status(400).json({ error: "That key looks wrong." });
    const now = Date.now();
    const known = waitlist.get(email);
    // As on the live site, each join keeps its key: the newest 5 of an
    // email (a Map keeps the order they were added in).
    if (body.key) {
      keys.delete(hashOf(body.key));
      keys.set(hashOf(body.key), { email });
      const own = [...keys].filter(([, key]) => key.email === email);
      for (const [hash] of own.slice(0, -KEYS_KEPT)) keys.delete(hash);
    }
    if (known?.confirmed) return res.json({ status: "already" });
    if (known && known.sentAt > now - RESEND_AFTER)
      return res.json({ status: "sent-recently" });
    const token = randomBytes(32).toString("hex");
    waitlist.set(email, { sentAt: now, confirmed: false });
    tokens.set(token, { email, createdAt: now });
    const link = `${req.protocol}://${req.headers.host}/api/waitlist/confirm?token=${token}`;
    const mail = { to: email, ...confirmationEmail(link) };
    outbox.unshift(mail);
    console.log(`Waitlist email, not sent: ${link}`);
    res.status(201).json({ status: "added" });
  });
  // Opening the link confirms, as on the live site.
  app.get("/api/waitlist/confirm", (req, res) => {
    const token = req.query.token;
    const link = typeof token === "string" ? tokens.get(token) : undefined;
    const entry =
      link && link.createdAt >= Date.now() - KEEP_UNCONFIRMED
        ? waitlist.get(link.email)
        : undefined;
    const outcome = !entry
      ? "invalid"
      : entry.confirmed
        ? "already"
        : "confirmed";
    if (outcome === "confirmed") entry.confirmed = true;
    res
      .set(PAGE_HEADERS)
      .status(outcome === "invalid" ? 404 : 200)
      .send(resultPage(outcome));
  });
  // Whether the entry the key joined is confirmed, as on the live site.
  app.get("/api/waitlist/status", (req, res) => {
    res.set("Cache-Control", "no-store");
    const key = req.get(KEY_HEADER) ?? "";
    if (!KEY.test(key)) return res.status(400).json({ error: "Send the key." });
    const entry = waitlist.get(keys.get(hashOf(key))?.email);
    if (!entry) return res.status(404).json({ status: "not-found" });
    res.json({ status: entry.confirmed ? "confirmed" : "pending" });
  });
  app.get("/api/waitlist/outbox", (_req, res) => {
    const escape = (value) =>
      value.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    res
      .set(PAGE_HEADERS)
      .send(
        `<!doctype html><meta charset="utf-8"><title>Waitlist emails | Faden preview</title><main style="font:16px/1.5 sans-serif;max-width:40rem;margin:24px auto;padding:0 16px"><h1>Waitlist emails (preview, not sent)</h1>${
          outbox
            .map(
              (mail) =>
                `<section><h2>To ${escape(mail.to)}</h2><p>${escape(mail.subject)}</p><pre style="white-space:pre-wrap">${escape(mail.text)}</pre><p><a href="${escape(mail.text.match(/https?:\S+/)[0])}">Open the link</a></p></section>`,
            )
            .join("") || "<p>None yet.</p>"
        }</main>`,
      );
  });
  // Loaded with the first request: only then is Node's SQLite needed.
  let accounts;
  app.use(
    ["/api/account", "/api/sync"],
    // A little more than the largest locked file: the code itself says what
    // is too large.
    express.raw({ type: () => true, limit: "11mb" }),
    async (req, res) => {
      accounts ??= import("./account.js").then((m) => m.localAccounts());
      return (await accounts)(req, res);
    },
  );
  app.use("/api", (_req, res) =>
    res
      .status(404)
      .json({ error: "This version contains writing tools only." }),
  );
  app.use(
    "/speech",
    express.static(speech, { immutable: true, maxAge: "1y", index: false }),
    (_req, res) => res.status(404).type("text").send("Not found"),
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
