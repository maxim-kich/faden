// The account server for the browser tests: the server's own code
// (cloudflare/account/) on SQLite, asked by a page as if it were there.
import { account as handle } from "../../cloudflare/account/index.js";
import { isSyncPath, sync } from "../../cloudflare/sync/index.js";
import { codeIn, site } from "../account-site.js";
import type { Page } from "./test";

export type Site = ReturnType<typeof site>;
/** The page's requests go to `w`. Gives their headers. */
export async function reach(page: Page, w: Site) {
  const sent: Record<string, string>[] = [];
  await page.route(/\/api\/(account|sync)/, async (route) => {
    const request = route.request();
    const headers = await request.allHeaders();
    sent.push(headers);
    for (const name of Object.keys(headers))
      if (name.startsWith(":")) delete headers[name];
    const body = request.postDataBuffer();
    // Not every browser tells this one here; each sends it.
    if (body) headers["content-length"] = String(body.length);
    const isSync = isSyncPath(new URL(request.url()).pathname);
    const answer = await (isSync ? sync : handle)(
      new Request(request.url(), {
        method: request.method(),
        headers,
        body: body ? new Uint8Array(body) : undefined,
      }),
      w.env,
      { waitUntil: (job: Promise<unknown>) => w.jobs.push(job) },
    );
    await route.fulfill({
      status: answer.status,
      headers: Object.fromEntries(answer.headers),
      body: Buffer.from(await answer.arrayBuffer()),
    });
  });
  return sent;
}
/** The code in the last email. */
export const lastCode = async (w: Site) =>
  codeIn((await w.sent()).at(-1)?.text);
