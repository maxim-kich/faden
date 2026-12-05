// The web app's version, read from git: <major>.<minor>.<patch>.
//
// major.minor is in web-version.txt, and is raised by hand in a pull request.
// patch counts the commits on main since the commit that set major.minor
// (that commit is .0); for the starting 0.1 only, it counts every commit
// since the start. So the same commit always has the same version, on any
// machine, and a deploy needs no commit of its own.
//
// Two commits off main can still share a version, so a build also names its
// commit, and the deploy and its tag go by the commit.
//
// The desktop app keeps its own version, in package.json.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const BASE_FILE = "web-version.txt";
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Text with any user:password@ taken out of the addresses in it. */
export const hideCredentials = (text) =>
  String(text).replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/gi, "$1");

/** Runs git; a failure says only what git said, without credentials. */
function git(cwd, ...args) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (e) {
    const said = String(e.stderr ?? "").trim() || `git ${args[0]} failed`;
    throw new Error(hideCredentials(said));
  }
}

/** [major, minor] from the file's text. */
export function parseBase(text) {
  const match = /^\s*(\d+)\.(\d+)\s*$/.exec(text);
  if (!match)
    throw new Error(
      `${BASE_FILE} must hold major.minor, such as 0.2, and nothing else.`,
    );
  const base = [Number(match[1]), Number(match[2])];
  if (!base.every(Number.isSafeInteger))
    throw new Error(`${BASE_FILE} holds a number too large to count with.`);
  return base;
}
const compare = (a, b) => a[0] - b[0] || a[1] - b[1];

/**
 * The version of `commit` (the one checked out in `cwd`, unless named).
 * Throws, saying why, when git can't tell: no git, a shallow copy, or no
 * committed web-version.txt.
 */
export function webVersion(cwd = ROOT, commit = "HEAD") {
  let shallow;
  try {
    shallow = git(cwd, "rev-parse", "--is-shallow-repository");
  } catch {
    throw new Error(
      "The web app's version comes from git, and this folder is not a git checkout.",
    );
  }
  if (shallow === "true")
    throw new Error(
      "The web app's version counts commits, and this is a shallow copy. Run git fetch --unshallow first.",
    );
  // The commits on main that changed the file, newest first.
  const changes = git(
    cwd,
    "log",
    "--first-parent",
    "--format=%H",
    commit,
    "--",
    BASE_FILE,
  )
    .split("\n")
    .filter(Boolean);
  if (!changes.length) throw new Error(`${BASE_FILE} is not committed.`);
  const at = (commit) => {
    try {
      return git(cwd, "show", `${commit}:${BASE_FILE}`);
    } catch {
      return null; // That commit removed it.
    }
  };
  const current = at(changes[0]);
  if (current === null) throw new Error(`${BASE_FILE} has been removed.`);
  const base = parseBase(current);
  // Where the current major.minor was first set: the oldest commit on main's
  // own line where the file held it, so a number set, taken back and set
  // again doesn't start at .0 a second time. Nothing before may be higher,
  // or versions would repeat. A commit that removed the file, or held no
  // valid number, doesn't count.
  let since = changes[0];
  let lower = false;
  for (const change of changes.slice(1)) {
    let value;
    try {
      value = parseBase(at(change) ?? "");
    } catch {
      continue;
    }
    const order = compare(value, base);
    if (order > 0)
      throw new Error(
        `${BASE_FILE} says ${base.join(".")}, lower than the ${value.join(".")} it said before. Versions only go up.`,
      );
    if (order === 0) {
      since = change;
      lower = false;
    } else lower = true;
  }
  // Only the starting 0.1 counts from the start; any other number counts
  // from the commit that set it, even when the file is new there.
  const fromStart = !lower && base[0] === 0 && base[1] === 1;
  const patch = !fromStart
    ? Number(
        git(
          cwd,
          "rev-list",
          "--count",
          "--first-parent",
          `${since}..${commit}`,
        ),
      )
    : Number(git(cwd, "rev-list", "--count", "--first-parent", commit));
  return `${base.join(".")}.${patch}`;
}

/** The checked-out commit's full SHA. */
export const headCommit = (cwd = ROOT) => git(cwd, "rev-parse", "HEAD");

/**
 * What a build names: its version and commit. Version "dev" and commit
 * "none" when git can't tell; a deploy refuses those.
 */
export function buildInfo(cwd = ROOT) {
  try {
    return { version: webVersion(cwd), commit: headCommit(cwd) };
  } catch {
    return { version: "dev", commit: "none" };
  }
}

/** What a built page names, from its meta tags: { version, commit }. */
export function pageInfo(html) {
  const meta = (name) =>
    new RegExp(`<meta name="${name}" content="([^"]+)"`).exec(html)?.[1] ??
    null;
  return { version: meta("version"), commit: meta("commit") };
}

/** Throws unless the page was built from `commit`, this checkout's. */
export function checkBuild(html, cwd = ROOT, commit = headCommit(cwd)) {
  const version = webVersion(cwd, commit);
  const built = pageInfo(html);
  if (built.version !== version || built.commit !== commit)
    throw new Error(
      `The build is version ${built.version ?? "none"} of commit ${built.commit ?? "none"}, and this checkout is ${version} of ${commit}. Run npm run deploy again.`,
    );
  return version;
}

/**
 * Before a deploy, and before its tag: the checkout is still `commit`, has
 * no changes, not even untracked files, and no files git is told to skip
 * (assume-unchanged or skip-worktree); and the commit is on main's own line
 * (not a commit merged into it from a side branch). main is fetched by name
 * first, whatever the remote's fetch settings. Throws, saying why, when not.
 */
export function releaseCheck(
  cwd = ROOT,
  { remote = "origin", commit = headCommit(cwd) } = {},
) {
  if (headCommit(cwd) !== commit)
    throw new Error(`This checkout is no longer at commit ${commit}.`);
  if (
    git(
      cwd,
      "-c",
      "status.showUntrackedFiles=all",
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--ignore-submodules=none",
    )
  )
    throw new Error(
      "This checkout has changes or untracked files. Deploy only a clean checkout of main.",
    );
  // Lowercase: assume-unchanged; S: skip-worktree. git status hides both.
  if (
    git(cwd, "ls-files", "-v")
      .split("\n")
      .some((line) => /^([a-z]|S) /.test(line))
  )
    throw new Error(
      "Git is told to skip changes to some files here (assume-unchanged or skip-worktree). Deploy only a clean checkout of main.",
    );
  const tracking = `refs/remotes/${remote}/main`;
  try {
    git(cwd, "fetch", "--quiet", remote, `+refs/heads/main:${tracking}`);
  } catch {
    throw new Error(`Could not fetch main from ${remote}.`);
  }
  const main = git(cwd, "rev-parse", "--verify", `${tracking}^{commit}`);
  const line = git(cwd, "rev-list", "--first-parent", main).split("\n");
  if (!line.includes(commit))
    throw new Error(
      `This commit is not on ${remote}/main's own line of commits. Deploy only a checkout of main.`,
    );
}

/**
 * After a verified deploy: tags `commit`, the checked-out one, as
 * web-<version> and pushes that one tag, nothing else. A plain tag, which records no name. The tag is looked up
 * and pushed at one address, the one git pushes to; when fetch and push go
 * to different addresses, nothing is tagged. Returns "tagged" or "already"
 * (a tag of that name is already on this commit); throws when the tag is on
 * another commit, or the addresses differ.
 */
export function tagRelease(
  version,
  cwd = ROOT,
  { remote = "origin", commit = headCommit(cwd) } = {},
) {
  const tag = `web-${version}`;
  const ref = `refs/tags/${tag}`;
  const head = commit;
  if (headCommit(cwd) !== head)
    throw new Error(`This checkout is no longer at commit ${head}.`);
  const fetchUrl = git(cwd, "remote", "get-url", remote);
  const pushUrls = git(cwd, "remote", "get-url", "--push", "--all", remote)
    .split("\n")
    .filter(Boolean);
  if (pushUrls.length !== 1 || pushUrls[0] !== fetchUrl)
    throw new Error(
      `${remote} fetches from one address and pushes to another, so the tag couldn't be checked where it would go.`,
    );
  const url = fetchUrl;
  // An annotated tag is listed twice: itself, and ^{} for its commit.
  const listed = Object.fromEntries(
    git(cwd, "ls-remote", url, ref, `${ref}^{}`)
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(/\s+/).reverse()),
  );
  const pushed = listed[`${ref}^{}`] ?? listed[ref];
  if (pushed) {
    if (pushed === head) return "already";
    throw new Error(`${tag} is already on another commit.`);
  }
  let local = "";
  try {
    local = git(cwd, "rev-parse", "-q", "--verify", `${ref}^{commit}`);
  } catch {}
  if (local && local !== head)
    throw new Error(`The tag ${tag} here is on another commit.`);
  if (!local) git(cwd, "-c", "tag.gpgSign=false", "tag", tag, head);
  // The pre-push hook runs the tests, which a tag doesn't need.
  git(
    cwd,
    "-c",
    "push.followTags=false",
    "push",
    "--quiet",
    "--no-verify",
    "--no-follow-tags",
    url,
    `${ref}:${ref}`,
  );
  return "tagged";
}

/**
 * After the checks of the real site pass: tags its version when the site
 * runs exactly this checkout's commit, and it is on main. Returns the line
 * to print; throws when tagging was tried and failed.
 */
export function tagLive(html, cwd = ROOT, { remote = "origin" } = {}) {
  const live = pageInfo(html);
  // One commit for everything below: the version, the checks and the tag.
  let version;
  let commit;
  try {
    commit = headCommit(cwd);
    version = webVersion(cwd, commit);
  } catch (e) {
    return `Not tagged: ${e.message}`;
  }
  if (live.version !== version || live.commit !== commit)
    return `Not tagged: the site doesn't run this checkout's version ${version} of commit ${commit}. Just after a deploy, wait a minute and try again.`;
  const options = { remote, commit };
  try {
    releaseCheck(cwd, options);
  } catch (e) {
    return `Not tagged: ${e.message}`;
  }
  if (headCommit(cwd) !== commit)
    return `Not tagged: this checkout is no longer at commit ${commit}.`;
  return tagRelease(version, cwd, options) === "tagged"
    ? `Tagged web-${version} and pushed it.`
    : `web-${version} was already tagged.`;
}

/** -1, 0 or 1: how version `a` compares with `b` (major.minor.patch). */
export function compareVersions(a, b) {
  const parts = (v) => String(v).split(".").map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++)
    if (x[i] !== y[i]) return Math.sign((x[i] || 0) - (y[i] || 0));
  return 0;
}
