// The formats the app stores writing in, and what a deploy does when one
// changes. A version older than the stored format refuses to write over it
// and says "saved by a newer version", so going back never loses writing;
// but whoever opened the newer version can't save on the older one until a
// newer version is live again.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * Every stored format number in src/: a constant, or the literal in a
 * stored type's `version` field. The tests fail when src/ sets a number of
 * either kind that isn't listed here or in NOT_STORED.
 *
 * Only numbers are compared. A change to what is stored that doesn't raise
 * one of them is not noticed here: review has to catch it.
 */
export const FORMATS = [
  {
    name: "workspace",
    declares: "FORMAT",
    file: "src/historyStorage.ts",
    pattern: /^const FORMAT = (\d+);$/m,
  },
  {
    name: "record store",
    declares: "FORMAT",
    file: "src/store/records.ts",
    pattern: /^export const FORMAT = (\d+);$/m,
  },
  {
    name: "workspace type",
    declares: "Workspace",
    file: "src/types.ts",
    pattern: /^export type Workspace = \{[^}]*?\n {2}version: (\d+);/m,
  },
  {
    name: "history record",
    declares: "HistoryRecord",
    file: "src/historyStorage.ts",
    pattern: /^export type HistoryRecord = \{\n {2}version: (\d+);/m,
  },
  {
    name: "restore copy",
    declares: "RestoreCopy",
    file: "src/historyStorage.ts",
    pattern: /^export type RestoreCopy = \{\n {2}version: (\d+);/m,
  },
  {
    // What a signed-in device keeps, in a database of its own. An older
    // version leaves a later format alone, and says that it can't read it.
    name: "sign-in and keys",
    declares: "FORMAT",
    file: "src/core/account/kept.ts",
    pattern: /^const FORMAT = (\d+);$/m,
  },
  {
    // The account key locked with the recovery key: on the device and with the
    // server, and what a printed recovery key has to open years later.
    name: "locked account key",
    declares: "FORMAT",
    file: "src/keys/inner/recovery.ts",
    pattern: /^const FORMAT = (\d+);$/m,
  },
  {
    // What sync sends, locked, and what is in it. Another device with an older
    // version leaves an item of a later format alone.
    name: "locked items",
    declares: "FORMAT",
    file: "src/keys/inner/items.ts",
    pattern: /^const FORMAT = (\d+);$/m,
  },
  {
    name: "what is in locked items",
    declares: "FORMAT",
    file: "src/sync/format.ts",
    pattern: /^(?:export )?const FORMAT = (\d+);$/m,
  },
  {
    // What sync notes, in a database of its own. An older version leaves a
    // later format alone, and then syncs nothing.
    name: "sync's notes",
    declares: "FORMAT",
    file: "src/core/sync/notes.ts",
    pattern: /^const FORMAT = (\d+);$/m,
  },
  {
    // Which batch of sync's was stored last. One that can't read it takes
    // nothing in, and saves the writing as always.
    name: "what sync took in",
    declares: "BATCH_FORMAT",
    file: "src/store/saved.ts",
    pattern: /^(?:export )?const BATCH_FORMAT = (\d+);$/m,
  },
];

/** Numbers of these kinds that no deploy has to compare, and why. */
export const NOT_STORED = {
  // A theme file the writer exports and imports, never kept in storage.
  "src/appearance.ts THEME_FILE_VERSION": "theme file",
  // Proofreads kept across a reload, apart from the writing: a version
  // reads only records of its own format and discards any other, so no
  // deploy order matters for them.
  "src/core/proofreadKeep.ts KEPT_VERSION": "kept proofreads",
  // Deleted files, in a database of their own: a version leaves an entry of
  // a later format alone, and an older one never opens the trash. No save
  // is refused because of them, and none is lost.
  "src/core/trash.ts TrashEntry": "deleted files",
  // The id and times of a file deleted for good, in the same database. No
  // version takes it for a file.
  "src/core/trashTrace.ts Trace": "what sync keeps of deleted files",
};

/** The format and version constants a text sets: names ending in FORMAT
 *  or VERSION, typed or not, set to a number. */
export const numberConstants = (text) =>
  [
    ...text.matchAll(
      /\b(?:const|let|var)\s+([A-Z0-9_]*(?:FORMAT|VERSION))\s*(?::[^=;]+)?=\s*\d/g,
    ),
  ].map((m) => m[1]);

/** The types in a text with a `version` field set to a number literal. */
export const versionTypes = (text) =>
  [
    ...text.matchAll(
      /\b(?:type|interface)\s+(\w+)\s*=?\s*\{[^}]*?\bversion\??\s*:\s*\d+\s*[;,]/g,
    ),
  ].map((m) => m[1]);

/** The format number an entry reads from a file's text, or null. */
export const formatIn = (text, entry = FORMATS[0]) => {
  const match = entry.pattern.exec(text ?? "");
  return match ? Number(match[1]) : null;
};

/**
 * { name: number } for each format at `commit`; null when any can't be read
 * (the commit isn't here, or a file has moved). A format that came after
 * `commit` has null for its number: its file isn't there, and the list kept in
 * this file at that commit doesn't name it.
 */
export function readFormats(commit, cwd = ROOT) {
  const at = (file) => {
    try {
      return execFileSync("git", ["show", `${commit}:${file}`], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return null;
    }
  };
  const list = at("scripts/stored-formats.mjs");
  const found = {};
  for (const entry of FORMATS) {
    const { name, file } = entry;
    const text = at(file);
    if (text === null && list && !list.includes(`name: "${name}"`)) {
      found[name] = null;
      continue;
    }
    const number = formatIn(text, entry);
    if (number === null) return null;
    found[name] = number;
  }
  return found;
}

/**
 * The policy: may this deploy go on, given the formats of the live version
 * and of this one? `acknowledged`: the run was started saying that a format
 * change is intended. Formats that can't be read count as changed. One the
 * live version doesn't have yet doesn't: nothing is stored in it there.
 * Returns { go, changed, text, warning }. `warning` is said if the new
 * version is rolled back.
 */
export function formatDecision({ live, next, acknowledged }) {
  const names = FORMATS.map((f) => f.name);
  const changes =
    live && next
      ? names
          .filter((name) => live[name] !== null && live[name] !== next[name])
          .map((name) => `${name} ${live[name]} → ${next[name]}`)
      : null;
  const changed = changes === null || changes.length > 0;
  const what =
    changes === null
      ? "The stored formats of the live version couldn't be read, so they count as changed"
      : `The stored format changes (${changes.join(", ")})`;
  if (!changed)
    return {
      go: true,
      changed,
      text: "The stored formats are the same as the live version's.",
    };
  if (!acknowledged)
    return {
      go: false,
      changed,
      text: `${what}. Deploy it only on purpose: start the Deploy web app workflow with "format change" ticked.`,
    };
  return {
    go: true,
    changed,
    text: `${what}, as intended.`,
    warning:
      'This version changed the stored format. Anyone who opened it while it was live may now see "saved by a newer version" on the live site, and can\'t save there until a newer version is live. Nothing saved is lost. Deploy a fixed version soon.',
  };
}
