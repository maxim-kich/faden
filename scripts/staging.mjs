// The build for staging (wrangler.jsonc's "staging" environment): a copy of
// dist/ in dist-staging/ whose _headers has two more headers in its "/*"
// rule. Every other file is the same, byte for byte, so staging serves the
// very build the live site does. Nothing the app shows changes.
//
// The headers go inside the existing "/*" rule: a second "/*" rule would
// replace the first one (scripts/headers.mjs), and staging would lose the
// Content-Security-Policy and the rest.
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { addToCatchAll } from "./headers.mjs";

/** The headers only staging sends. scripts/verify-deploy.mjs checks them. */
export const STAGING_HEADERS = {
  // Search engines don't index it.
  "X-Robots-Tag": "noindex, nofollow",
  // A person looking at the headers can tell it is staging.
  "X-Faden-Site": "staging",
};

/** Staging's _headers, from the build's. */
export const stagingHeaders = (text) => addToCatchAll(text, STAGING_HEADERS);

const here = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));

/** Writes dist-staging/ from dist/ (or `to` from `from`). */
export function prepareStaging(from = here("dist"), to = here("dist-staging")) {
  // _headers must be there: without it neither site would send its headers.
  const headers = stagingHeaders(readFileSync(`${from}/_headers`, "utf8"));
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  writeFileSync(`${to}/_headers`, headers);
}
