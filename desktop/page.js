// The page's address. The writing is stored in the browser database, and the
// browser keeps a database for one address only: this one. Never change the
// scheme or the host (nor the app's name, which names its data folder), or the
// app no longer finds the writing. tests/desktop/desktop.spec.ts guards it.
import { protocol } from "electron";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
const SCHEME = "faden";
export const ORIGIN = `${SCHEME}://app`;
// Before the app is ready: a standard, secure scheme has its own storage, like
// an https site.
export function registerPageScheme() {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
  ]);
}
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};
// As the local server sent them to the desktop app before it had this address,
// and the AI service the writer sets up in Settings → AI, asked only when the
// writer starts something (src/platform/ai.ts): OpenRouter or another service
// at the address the writer typed, so any https address, and a server on
// this computer over http. The app itself sends nothing to an address the
// writer didn't type, and follows no redirect (src/core/openAiCompatible.ts).
// 'wasm-unsafe-eval' allows WebAssembly and no other eval, for dictation,
// whose files come from the web app's address (src/platform/speech/files.ts).
const HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: http:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
  "Cache-Control": "no-cache",
};
/** Serves the built app (`dist`) at ORIGIN; any other path is the page. */
export function servePage(dist) {
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== "app" || request.method !== "GET")
      return new Response("Not found", { status: 404 });
    let file;
    try {
      file = path.join(dist, decodeURIComponent(url.pathname));
    } catch {
      return new Response("Not found", { status: 404 });
    }
    const inside = path.relative(dist, file);
    if (inside.startsWith("..") || path.isAbsolute(inside))
      return new Response("Not found", { status: 404 });
    if (!(await stat(file).catch(() => null))?.isFile())
      file = path.join(dist, "index.html");
    return new Response(await readFile(file), {
      headers: {
        ...HEADERS,
        "Content-Type":
          TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
      },
    });
  });
}
