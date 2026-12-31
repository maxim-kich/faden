// The only code that runs on Cloudflare. Built files are served straight from
// dist/ without it; it answers the rest (see wrangler.jsonc):
// - /api/waitlist takes a writer's name and email for the waitlist, and
//   /api/waitlist/confirm is the page its email links to, and
//   /api/waitlist/status tells the app whether its join was confirmed
//   (cloudflare/waitlist.js).
// - /api/account/* is accounts (cloudflare/account/). The app asks it only
//   where its flag "accounts" is on, and without its database it says that it
//   isn't available.
// - /api/sync/* keeps the locked files of accounts (cloudflare/sync/). Nothing
//   uses it yet, and without its bucket it says the same.
// - The rest of /api/* says that nothing is available here, never with the app.
// - /speech/* is dictation's engine and languages (cloudflare/speech.js).
// - "/" is the app. With html_handling "none" it has no file of its own, so
//   the page at /index.html is served there.
// - Any other address the build has no file for: opening it in the browser
//   shows the app (it has one page), as the Node server and the offline worker
//   do. A missing script or picture gets a plain 404, so an old chunk is never
//   answered with the page and cached as if it were the chunk.
// The page always carries the Cache-Control that public/_headers gives
// /index.html: "no-transform" keeps Cloudflare from adding its own script
// (Web Analytics) to it.
// Once an hour (triggers in wrangler.jsonc) it deletes the waitlist's entries
// left unconfirmed for more than 7 days, sends the emails that wait, and
// deletes what is over of the accounts: old codes, invitations and sign-ins,
// and of their locked files (cloudflare/sync/clean-up.js).
import { account, forgetOver, isAccountPath } from "./account/index.js";
import {
  confirm,
  forgetUnconfirmed,
  sendWaiting,
  status,
  waitlist,
} from "./waitlist.js";
import { speech } from "./speech.js";
import { cleanUp } from "./sync/clean-up.js";
import { isSyncPath, sync } from "./sync/index.js";

const PAGE_CACHE = "no-cache, no-transform";
const plain = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
export default {
  async fetch(request, env, context) {
    const url = new URL(request.url);
    if (url.pathname === "/api/waitlist") return waitlist(request, env);
    if (url.pathname === "/api/waitlist/confirm") return confirm(request, env);
    if (url.pathname === "/api/waitlist/status") return status(request, env);
    if (isAccountPath(url.pathname)) return account(request, env, context);
    if (isSyncPath(url.pathname)) return sync(request, env, context);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/"))
      return Response.json(
        { error: "Not available: this version has no accounts or sync." },
        { status: 404, headers: plain },
      );
    if (url.pathname.startsWith("/speech/")) return speech(request, env);
    const page =
      (request.method === "GET" || request.method === "HEAD") &&
      (url.pathname === "/" ||
        request.headers.get("Sec-Fetch-Mode") === "navigate" ||
        (!request.headers.has("Sec-Fetch-Mode") &&
          (request.headers.get("Accept") || "").includes("text/html")));
    if (page) {
      const file = await env.ASSETS.fetch(
        new Request(new URL("/index.html", url), request),
      );
      const answer = new Response(file.body, file);
      answer.headers.set("Cache-Control", PAGE_CACHE);
      return answer;
    }
    return new Response("Not found", { status: 404, headers: plain });
  },
  async scheduled(_controller, env) {
    // One that fails doesn't keep the other from running.
    const runs = await Promise.allSettled([
      forgetUnconfirmed(env).then(() => sendWaiting(env)),
      forgetOver(env),
    ]);
    // The longest, so after the others.
    runs.push(...(await Promise.allSettled([cleanUp(env)])));
    const failed = runs.find((run) => run.status === "rejected");
    if (failed) throw failed.reason;
  },
};
