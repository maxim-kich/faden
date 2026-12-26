// Dictation's files: checks them, and puts them where cloudflare/speech.js
// serves them from. They are too large for the repository; speech/README.md
// says what they are and where they come from.
//
//   npm run speech:check                      the folder speech/files/
//   npm run speech:check -- <address>         a site, such as https://writer.fdn.md
//   npm run speech:upload -- <bucket>         checks the folder, then uploads it
//
// What each file must be is in src/platform/speech/manifest.json, which the
// app checks its downloads by too. The upload uses Wrangler's own login, or a
// token that may edit R2: never the deploy's.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FOLDER = path.join(ROOT, "speech/files");

/** What stands beside the engine for its license: the text, and the exact
 *  source with the script that builds it. */
export const BESIDE = [
  {
    name: "LICENSE.txt",
    size: 35149,
    sum: "3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986",
  },
  {
    name: "tinyasr-source.tar.gz",
    size: 373137,
    sum: "7d4f879181b9f5d2b3704f6e227246d997fa1e5c365ef00b8ff81b82f969efff",
  },
];

/** Every file, with its path under speech/files/, /speech/ and the bucket. */
export function speechFiles() {
  const { version, engine, languages } = JSON.parse(
    readFileSync(path.join(ROOT, "src/platform/speech/manifest.json"), "utf8"),
  );
  return [...BESIDE, ...engine, ...languages].map(({ name, size, sum }) => ({
    at: `${version}/${name}`,
    size,
    sum,
  }));
}

/** What is wrong with a file's bytes, or null. */
async function wrong(stream, { size, sum }) {
  const hash = createHash("sha256");
  let length = 0;
  for await (const part of stream) {
    hash.update(part);
    length += part.length;
  }
  if (length !== size) return `${length} bytes, not ${size}`;
  return hash.digest("hex") === sum ? null : "its contents are different";
}

/** Checks each file with `look`, says how it is, and returns how many are
 *  wrong. */
async function check(files, look, log) {
  let failed = 0;
  for (const file of files) {
    const problem = await look(file).catch((error) => error.message);
    if (problem) failed++;
    log(problem ? `FAIL ${file.at} (${problem})` : `ok   ${file.at}`);
  }
  return failed;
}

export const checkFolder = (
  folder = FOLDER,
  { files = speechFiles(), log = console.log } = {},
) =>
  check(
    files,
    (file) => wrong(createReadStream(path.join(folder, file.at)), file),
    log,
  );

export const checkSite = (
  address,
  { files = speechFiles(), log = console.log } = {},
) =>
  check(
    files,
    async (file) => {
      const answer = await fetch(new URL(`/speech/${file.at}`, address));
      if (!answer.ok) return `answers ${answer.status}`;
      // The desktop app's page is on no site.
      if (answer.headers.get("Access-Control-Allow-Origin") !== "*")
        return "the desktop app may not read it";
      return wrong(answer.body, file);
    },
    log,
  );

/** Wrangler's arguments to put one file into the bucket. */
export const putArgs = (bucket, folder, { at }) => [
  "r2",
  "object",
  "put",
  `${bucket}/${at}`,
  "--file",
  path.join(folder, at),
  "--remote",
];

const wrangler = (args) =>
  spawnSync(
    process.execPath,
    [path.join(ROOT, "node_modules/wrangler/bin/wrangler.js"), ...args],
    { cwd: ROOT, stdio: "inherit" },
  ).status;

/** Uploads every file, once all of them are right. */
export async function upload(
  bucket,
  folder = FOLDER,
  { files = speechFiles(), log = console.log, run = wrangler } = {},
) {
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket ?? ""))
    throw new Error("Name the bucket: npm run speech:upload -- <bucket>");
  if (await checkFolder(folder, { files, log }))
    throw new Error("Nothing was uploaded: the files above are wrong.");
  for (const file of files)
    if (run(putArgs(bucket, folder, file)) !== 0)
      throw new Error(`Stopped at ${file.at}. It is safe to run it again.`);
  log(`Uploaded ${files.length} files to ${bucket}.`);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [what, where, ...more] = process.argv.slice(2);
  try {
    if (more.length || !["check", "upload"].includes(what))
      throw new Error("Use npm run speech:check or npm run speech:upload.");
    if (what === "upload") await upload(where);
    else if (await (where ? checkSite(where) : checkFolder()))
      process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
