// The web app's version and its tag, in throwaway git repositories made
// here. Nothing reaches the project's own repository or any other remote.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildInfo,
  checkBuild,
  headCommit,
  hideCredentials,
  pageInfo,
  parseBase,
  releaseCheck,
  tagLive,
  tagRelease,
  webVersion,
} from "../scripts/web-version.mjs";

// No settings, hooks or signing from this machine; a made-up author.
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_TERMINAL_PROMPT: "0",
});

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A folder removed after the test. */
function folder(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "faden-version-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
/** A repository on main with `count` commits before web-version.txt. */
function repo(t, count = 3) {
  const dir = folder(t);
  git(dir, "init", "-q", "-b", "main");
  for (let i = 0; i < count; i++) commit(dir, `note-${i}.md`, `${i}`);
  return dir;
}
function commit(dir, file, text) {
  writeFileSync(path.join(dir, file), text);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", `Change ${file}`);
  return git(dir, "rev-parse", "HEAD");
}
const setBase = (dir, text) => commit(dir, "web-version.txt", text);

test("the version counts commits on main, the same for the same commit", (t) => {
  const dir = repo(t, 3);
  setBase(dir, "0.1\n");
  assert.equal(webVersion(dir), "0.1.4");
  assert.equal(webVersion(dir), "0.1.4");
  commit(dir, "a.md", "a");
  commit(dir, "b.md", "b");
  assert.equal(webVersion(dir), "0.1.6");
  git(dir, "checkout", "-q", "HEAD~1");
  assert.equal(webVersion(dir), "0.1.5");
});

test("raising major.minor starts the count again at .0", (t) => {
  const dir = repo(t, 3);
  setBase(dir, "0.1\n");
  commit(dir, "a.md", "a");
  setBase(dir, "0.2\n");
  assert.equal(webVersion(dir), "0.2.0");
  commit(dir, "b.md", "b");
  assert.equal(webVersion(dir), "0.2.1");
  // The same number written differently doesn't start again.
  setBase(dir, "0.2");
  assert.equal(webVersion(dir), "0.2.2");
  setBase(dir, "1.0\n");
  assert.equal(webVersion(dir), "1.0.0");
});

test("a lower or broken number, or no file, stops with a reason", (t) => {
  const dir = repo(t, 1);
  assert.throws(() => webVersion(dir), /web-version.txt is not committed/);
  assert.equal(buildInfo(dir).version, "dev");
  setBase(dir, "0.2\n");
  setBase(dir, "0.1\n");
  assert.throws(() => webVersion(dir), /lower than the 0.2/);
  setBase(dir, "two\n");
  assert.throws(() => webVersion(dir), /must hold major.minor/);
  assert.equal(buildInfo(dir).version, "dev");
  assert.deepEqual(parseBase(" 3.14\n"), [3, 14]);
});

test("a shallow copy or a folder without git has no version", (t) => {
  const dir = repo(t, 3);
  setBase(dir, "0.1\n");
  const shallow = path.join(folder(t), "copy");
  git(dir, "clone", "-q", "--depth", "1", `file://${dir}`, shallow);
  assert.throws(() => webVersion(shallow), /shallow copy/);
  assert.equal(buildInfo(shallow).version, "dev");
  const plain = folder(t);
  assert.throws(() => webVersion(plain), /not a git checkout/);
});

/** A built page's head, as vite.config.ts writes it. */
const page = (version, commit) =>
  `<head><meta name="version" content="${version}">\n<meta name="commit" content="${commit}"><title>`;

test("the page's version and commit are read from its meta tags", () => {
  assert.deepEqual(pageInfo(page("0.1.42", "abc")), {
    version: "0.1.42",
    commit: "abc",
  });
  assert.deepEqual(pageInfo("<head><title>"), {
    version: null,
    commit: null,
  });
});

test("only the starting 0.1 counts from the start; a new file's other number starts at .0", (t) => {
  const dir = repo(t, 1);
  setBase(dir, "0.2\n");
  assert.equal(webVersion(dir), "0.2.0");
  commit(dir, "a.md", "a");
  assert.equal(webVersion(dir), "0.2.1");
});

test("numbers too large to count with are refused", (t) => {
  assert.throws(() => parseBase("0.99999999999999999999"), /too large/);
  assert.throws(() => parseBase(`1${"0".repeat(400)}.1`), /too large/);
  const dir = repo(t, 1);
  setBase(dir, "0.99999999999999999999\n");
  assert.throws(() => webVersion(dir), /too large/);
});

test("a deploy needs a build of this very commit, not only its version", (t) => {
  const dir = repo(t, 2);
  setBase(dir, "0.1\n");
  const head = headCommit(dir);
  assert.equal(checkBuild(page("0.1.3", head), dir), "0.1.3");
  assert.equal(buildInfo(dir).commit, head);
  const other = git(dir, "rev-parse", "HEAD~1");
  assert.throws(
    () => checkBuild(page("0.1.3", other), dir),
    /Run npm run deploy again/,
  );
  assert.throws(
    () => checkBuild(page("0.1.2", head), dir),
    /Run npm run deploy again/,
  );
  assert.throws(() => checkBuild("<head>", dir), /version none of commit none/);
});

/** A remote with main, and a clone of it, as a deploy checkout. */
function checkout(t) {
  const origin = path.join(folder(t), "origin.git");
  git(folder(t), "init", "-q", "--bare", "-b", "main", origin);
  const dir = repo(t, 2);
  setBase(dir, "0.1\n");
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "origin", "main");
  return { dir, origin };
}

test("a deploy needs a clean checkout of a commit on origin/main", (t) => {
  const { dir } = checkout(t);
  releaseCheck(dir);
  writeFileSync(path.join(dir, "note-0.md"), "changed");
  assert.throws(() => releaseCheck(dir), /changes or untracked files/);
  git(dir, "checkout", "-q", "--", "note-0.md");
  commit(dir, "local.md", "not pushed");
  assert.throws(() => releaseCheck(dir), /not on origin\/main/);
  git(dir, "checkout", "-q", "main");
  git(dir, "reset", "-q", "--hard", "origin/main");
  // An untracked file counts, even when git is set to hide them.
  writeFileSync(path.join(dir, "stray.md"), "new");
  git(dir, "config", "status.showUntrackedFiles", "no");
  assert.throws(() => releaseCheck(dir), /untracked files/);
  rmSync(path.join(dir, "stray.md"));
  // An older commit of main is fine.
  git(dir, "checkout", "-q", "HEAD~1");
  releaseCheck(dir);
  const lost = folder(t);
  git(dir, "remote", "set-url", "origin", path.join(lost, "none.git"));
  assert.throws(() => releaseCheck(dir), /Could not fetch main/);
});

test("the tag is made once, plain, on this commit, and pushed", (t) => {
  const { dir, origin } = checkout(t);
  const head = git(dir, "rev-parse", "HEAD");
  const version = webVersion(dir);
  assert.equal(version, "0.1.3");
  assert.equal(tagRelease(version, dir), "tagged");
  assert.equal(git(origin, "rev-parse", "refs/tags/web-0.1.3"), head);
  // A plain tag: it records no name.
  assert.equal(git(origin, "cat-file", "-t", "web-0.1.3"), "commit");
  // Again, as after a repeated deploy: nothing new.
  assert.equal(tagRelease(version, dir), "already");
  // A tag left here by a push that failed is pushed the next time.
  commit(dir, "c.md", "c");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "tag", "web-0.1.4");
  assert.equal(tagRelease("0.1.4", dir), "tagged");
  assert.equal(
    git(origin, "rev-parse", "refs/tags/web-0.1.4"),
    git(dir, "rev-parse", "HEAD"),
  );
  // The same name on another commit is refused, here or on the remote.
  assert.throws(() => tagRelease("0.1.3", dir), /already on another commit/);
  git(dir, "tag", "web-0.1.9", "HEAD~1");
  assert.throws(() => tagRelease("0.1.9", dir), /here is on another commit/);
});

test("a commit merged into main from a side branch is not deployed", (t) => {
  const { dir } = checkout(t);
  git(dir, "checkout", "-q", "-b", "side");
  const side = commit(dir, "side.md", "side");
  git(dir, "checkout", "-q", "main");
  commit(dir, "main.md", "main");
  git(dir, "merge", "-q", "--no-ff", "-m", "Merge side", "side");
  git(dir, "push", "-q", "origin", "main");
  releaseCheck(dir);
  git(dir, "checkout", "-q", side);
  assert.throws(() => releaseCheck(dir), /own line of commits/);
});

test("main is fetched by name, even when the remote's fetch settings leave it out", (t) => {
  const { dir, origin } = checkout(t);
  commit(dir, "a.md", "a");
  git(dir, "push", "-q", "origin", "main");
  releaseCheck(dir);
  // Someone else takes that commit off main; this checkout fetches nothing
  // of main by its settings, so its origin/main still has it.
  const other = path.join(folder(t), "other");
  git(folder(t), "clone", "-q", origin, other);
  git(other, "push", "-q", "--force", "origin", "HEAD~1:main");
  git(
    dir,
    "config",
    "remote.origin.fetch",
    "+refs/heads/none:refs/remotes/origin/none",
  );
  assert.throws(() => releaseCheck(dir), /own line of commits/);
});

test("the site is tagged only when it runs this very commit, on main", (t) => {
  const { dir, origin } = checkout(t);
  commit(dir, "a.md", "a");
  git(dir, "push", "-q", "origin", "main");
  const head = headCommit(dir);
  const version = webVersion(dir);
  // A side commit with the same version as the live one is not tagged.
  git(dir, "checkout", "-q", "-b", "side", "HEAD~1");
  commit(dir, "side.md", "side");
  assert.equal(webVersion(dir), version);
  assert.match(tagLive(page(version, head), dir), /^Not tagged: .* of commit /);
  git(dir, "checkout", "-q", "main");
  assert.match(
    tagLive(page(version, "0".repeat(40)), dir),
    /^Not tagged: the site doesn't run this checkout's version/,
  );
  // Reviewer's case: what the server named is never echoed.
  const said = tagLive(page("9.9.9-private", "server-private"), dir);
  assert.match(said, /^Not tagged: the site doesn't run/);
  assert.ok(!said.includes("private"), said);
  assert.equal(
    tagLive(page(version, head), dir),
    `Tagged web-${version} and pushed it.`,
  );
  assert.equal(git(origin, "rev-parse", `refs/tags/web-${version}`), head);
  assert.equal(
    tagLive(page(version, head), dir),
    `web-${version} was already tagged.`,
  );
});

test("a remote that pushes elsewhere than it fetches gets no tag", (t) => {
  const { dir, origin } = checkout(t);
  const fork = path.join(folder(t), "fork.git");
  git(folder(t), "clone", "-q", "--bare", origin, fork);
  git(dir, "remote", "set-url", "--push", "origin", fork);
  assert.throws(() => tagRelease(webVersion(dir), dir), /pushes to another/);
  assert.equal(git(origin, "tag", "--list"), "");
  assert.equal(git(fork, "tag", "--list"), "");
});

test("an annotated tag already on this commit counts as tagged", (t) => {
  const { dir, origin } = checkout(t);
  const version = webVersion(dir);
  git(dir, "tag", "-a", "-m", "Release", `web-${version}`);
  git(dir, "push", "-q", "origin", `refs/tags/web-${version}`);
  assert.equal(tagRelease(version, dir), "already");
  assert.equal(git(origin, "cat-file", "-t", `web-${version}`), "tag");
});

test("the first run: the old site names nothing, then the first tag is made", (t) => {
  const { dir, origin } = checkout(t);
  assert.equal(git(origin, "tag", "--list"), "");
  // Before the first deploy with a version, the site's page names none.
  const old = '<head><meta name="build" content="0123456789abcdef" /><title>';
  assert.match(
    tagLive(old, dir),
    /^Not tagged: the site doesn't run this checkout's version/,
  );
  assert.equal(git(origin, "tag", "--list"), "");
  assert.equal(git(dir, "tag", "--list"), "");
  // After it, the first web- tag ever.
  const version = webVersion(dir);
  assert.equal(
    tagLive(page(version, headCommit(dir)), dir),
    `Tagged web-${version} and pushed it.`,
  );
  assert.equal(git(origin, "tag", "--list"), `web-${version}`);
});

test("a number set, taken back and set again doesn't start at .0 again", (t) => {
  const dir = repo(t, 1);
  setBase(dir, "0.1\n");
  setBase(dir, "0.2\n");
  assert.equal(webVersion(dir), "0.2.0");
  commit(dir, "a.md", "a");
  setBase(dir, "0.1\n");
  assert.throws(() => webVersion(dir), /lower than the 0.2/);
  setBase(dir, "0.2\n");
  assert.equal(webVersion(dir), "0.2.3");
});

test("files git is told to skip block a deploy", (t) => {
  const { dir } = checkout(t);
  git(dir, "update-index", "--assume-unchanged", "note-0.md");
  writeFileSync(path.join(dir, "note-0.md"), "edited");
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.throws(() => releaseCheck(dir), /skip changes to some files/);
  git(dir, "update-index", "--no-assume-unchanged", "note-0.md");
  git(dir, "checkout", "-q", "--", "note-0.md");
  git(dir, "update-index", "--skip-worktree", "note-1.md");
  assert.throws(() => releaseCheck(dir), /skip changes to some files/);
  git(dir, "update-index", "--no-skip-worktree", "note-1.md");
  releaseCheck(dir);
});

test("the site isn't tagged when its page matches but the checkout may not be deployed", (t) => {
  const { dir, origin } = checkout(t);
  const version = webVersion(dir);
  const live = page(version, headCommit(dir));
  writeFileSync(path.join(dir, "stray.md"), "new");
  assert.match(tagLive(live, dir), /^Not tagged: .*untracked files/);
  rmSync(path.join(dir, "stray.md"));
  // A side commit merged into main, checked out on its own.
  git(dir, "checkout", "-q", "-b", "side");
  const side = commit(dir, "side.md", "side");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--no-ff", "-m", "Merge side", "side");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "checkout", "-q", side);
  assert.match(
    tagLive(page(webVersion(dir), side), dir),
    /^Not tagged: .*own line of commits/,
  );
  assert.equal(git(origin, "tag", "--list"), "");
});

test("the tag goes on the commit that was checked, or nowhere", (t) => {
  const { dir, origin } = checkout(t);
  const checked = headCommit(dir);
  const version = webVersion(dir, checked);
  // The checkout moves on after the checks.
  commit(dir, "later.md", "later");
  git(dir, "push", "-q", "origin", "main");
  assert.throws(
    () => tagRelease(version, dir, { commit: checked }),
    /no longer at commit/,
  );
  assert.throws(
    () => releaseCheck(dir, { commit: checked }),
    /no longer at commit/,
  );
  assert.equal(git(origin, "tag", "--list"), "");
  assert.equal(git(dir, "tag", "--list"), "");
  // The version of a named commit is its own, not the checkout's.
  assert.equal(webVersion(dir, checked), "0.1.3");
  assert.equal(webVersion(dir), "0.1.4");
});

test("only the web- tag is pushed, even when git pushes tags along", (t) => {
  const { dir, origin } = checkout(t);
  git(dir, "config", "push.followTags", "true");
  git(dir, "tag", "-a", "-m", "Not this one", "unrelated");
  const version = webVersion(dir);
  assert.equal(tagRelease(version, dir), "tagged");
  assert.equal(git(origin, "tag", "--list"), `web-${version}`);
});

test("a failure never prints the password in a remote's address", (t) => {
  assert.equal(
    hideCredentials("fatal: https://someone:secret@example.invalid/x.git"),
    "fatal: https://example.invalid/x.git",
  );
  const { dir } = checkout(t);
  git(
    dir,
    "remote",
    "set-url",
    "origin",
    "http://someone:secret@127.0.0.1:9/x.git",
  );
  assert.throws(
    () => tagRelease(webVersion(dir), dir),
    (e) => !e.message.includes("secret") && !e.message.includes("someone"),
  );
});
