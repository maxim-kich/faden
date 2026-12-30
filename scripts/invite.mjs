// Makes an invitation to a Faden account, or withdraws one. For whoever runs
// the site; docs/maintainers/accounts.md says how to set it up.
//
//   node scripts/invite.mjs staging name@example.com   makes one and emails it
//   node scripts/invite.mjs staging                    makes one and shows it
//   node scripts/invite.mjs staging --withdraw <id>
//
// The site is staging, live, or a server on this computer, such as
// http://localhost:3001. The operator's key is asked for, or read from a file
// named with --key-file. It is never taken as an argument: other programs can
// see those, and the shell keeps them.
import { readFileSync } from "node:fs";
import readline from "node:readline";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { LOCAL_OPERATOR_KEY } from "../server/account.js";
import { TARGETS } from "./wrangler.mjs";

const USAGE =
  "Use: node scripts/invite.mjs <staging | live | http://localhost:port> [email] [--withdraw id] [--key-file file]";
const WHY = {
  operator: "That isn't this site's operator key.",
  "too-many": "Too many for now. Try again later.",
  "not-sent":
    "The email couldn't be sent, so the invitation was withdrawn. Nothing went out.",
  "not-available": "This site has no accounts set up.",
  "bad-request": "That doesn't look like an email address.",
  "not-found": "There is no such invitation, or it has been used.",
};

function siteOf(name) {
  if (Object.hasOwn(TARGETS, name ?? ""))
    return `https://${TARGETS[name].host}`;
  const url = URL.canParse(name ?? "") ? new URL(name) : null;
  const here = ["localhost", "127.0.0.1", "[::1]"];
  if (url?.protocol === "http:" && here.includes(url.hostname))
    return url.origin;
  throw new Error(USAGE);
}

/** Asks on the terminal, without showing what is typed. */
function askForKey() {
  process.stderr.write("Operator key: ");
  const silent = new Writable({ write: (_text, _coding, next) => next() });
  const lines = readline.createInterface({
    input: process.stdin,
    output: silent,
    terminal: process.stdin.isTTY,
  });
  return new Promise((resolve) => {
    let key = "";
    lines.once("line", (line) => {
      key = line;
      lines.close();
    });
    lines.once("close", () => {
      process.stderr.write("\n");
      resolve(key);
    });
  });
}

export async function run(args, { ask = askForKey, say = console.log } = {}) {
  let given;
  try {
    given = parseArgs({
      args,
      allowPositionals: true,
      options: {
        withdraw: { type: "string" },
        "key-file": { type: "string" },
      },
    });
  } catch {
    throw new Error(USAGE);
  }
  const { withdraw, "key-file": file } = given.values;
  const [name, email, ...more] = given.positionals;
  if (more.length || (withdraw !== undefined && email)) throw new Error(USAGE);
  const site = siteOf(name);
  const key = file
    ? readFileSync(file, "utf8")
    : site.startsWith("http:")
      ? LOCAL_OPERATOR_KEY
      : await ask();
  // Checked here, as a wrong one could make an error that shows it.
  if (!/^[0-9a-f]{64}$/.test(key.trim()))
    throw new Error("The operator key is 64 characters, 0-9 and a-f.");
  const path = withdraw === undefined ? "" : `/${encodeURIComponent(withdraw)}`;
  const response = await fetch(`${site}/api/account/invitations${path}`, {
    method: withdraw === undefined ? "POST" : "DELETE",
    headers: {
      Authorization: `Bearer ${key.trim()}`,
      "Content-Type": "application/json",
    },
    ...(withdraw === undefined && { body: JSON.stringify({ email }) }),
    // A redirect would take the key somewhere else.
    redirect: "error",
  });
  const body =
    response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(WHY[body.error] ?? `It answered ${response.status}.`);
  if (withdraw !== undefined) return say("Withdrawn.");
  if (body.code) say(`Invitation: ${body.code}`);
  else say("Invitation sent.");
  say(`To withdraw it: node scripts/invite.mjs ${name} --withdraw ${body.id}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await run(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
