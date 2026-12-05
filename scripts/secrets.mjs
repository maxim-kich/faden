// Keeps the Cloudflare tokens, the account ID and the GitHub token out of
// anything a deploy prints: its own lines, Wrangler's output, the checks'
// lines and every error, in the terminal and in the run summary.
import { hideCredentials } from "./web-version.mjs";

const NAMES = [
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_SETUP_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "GITHUB_TOKEN",
];

/** The secret values set in `env`. */
export const secretValues = (env = process.env) =>
  NAMES.map((name) => env[name]?.trim()).filter(
    (value) => typeof value === "string" && value.length >= 4,
  );

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// What may come between two characters of a secret when it is printed split:
// white space and line breaks, written out or escaped as in a JSON string
// (\n, \r, \t, \u000a and so on), and terminal colour codes.
const GAP = String.raw`(?:\s|\\[nrt]|\\u00(?:0[9abcd]|20)|\x1b\[[0-9;]*m)*`;

/**
 * `value` (text, or an error with its message and stack) with every secret
 * taken out, however it is split across lines; and any 32-character
 * hexadecimal ID (Cloudflare's account and zone IDs look like that) and any
 * user:password@ in an address. Commit SHAs (40 characters) and Worker
 * version IDs (with dashes) stay readable.
 */
export function redact(value, secrets = secretValues()) {
  let out = hideCredentials(
    value instanceof Error
      ? (value.stack ?? `${value.name}: ${value.message}`)
      : String(value),
  );
  for (const secret of secrets)
    out = out.replace(
      new RegExp([...secret].map(escape).join(GAP), "gi"),
      "[hidden]",
    );
  return out.replace(/(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/gi, "[hidden]");
}
