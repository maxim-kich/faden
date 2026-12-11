// Which Scrolls open in their Markdown view, on this device, for each
// workspace: a Scroll's own choice, as sourceViews.ts keeps a file's. Kept
// apart from the writing, so the saved workspace and backups stay as they
// are and versions of the app that don't know Scrolls read them unchanged.

// New name: see tests/kept-names.test.js.
export const SCROLL_SOURCE_VIEWS_KEY = "faden.scrollSourceViews";

/** The choices as last read or set here. */
let cached: Record<string, string[]> | null = null;

/** Folder paths by workspace, as stored now; what this page knows if
 *  storage can't be read. */
function read(): Record<string, string[]> {
  const all: Record<string, string[]> = {};
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(SCROLL_SOURCE_VIEWS_KEY) ?? "{}",
    );
    if (!value || typeof value !== "object" || Array.isArray(value)) return all;
    for (const [workspace, folders] of Object.entries(value))
      if (Array.isArray(folders))
        put(
          all,
          workspace,
          folders.filter((f): f is string => typeof f === "string"),
        );
  } catch {
    // Unreadable or refused: what this page knows stands.
    return cached ?? all;
  }
  return (cached = all);
}

function write(all: Record<string, string[]>) {
  cached = all;
  try {
    localStorage.setItem(SCROLL_SOURCE_VIEWS_KEY, JSON.stringify(all));
  } catch {
    // Private windows may refuse storage: the choice holds until the page
    // closes. No writing is in it.
  }
}

/** Sets a workspace's list; defined, never assigned, as a workspace id
 *  could be any text. */
const put = (all: Record<string, string[]>, workspace: string, v: string[]) =>
  Object.defineProperty(all, workspace, {
    value: v,
    enumerable: true,
    writable: true,
    configurable: true,
  });

const foldersOf = (all: Record<string, string[]>, workspace: string) =>
  Object.hasOwn(all, workspace) ? all[workspace] : [];

/** Whether the Scroll of `folder` opens in its Markdown view. */
export const showsScrollSource = (workspace: string, folder: string) =>
  foldersOf(cached ?? read(), workspace).includes(folder);

/** Sets whether the Scroll of `folder` opens in its Markdown view. */
export function setShowsScrollSource(
  workspace: string,
  folder: string,
  on: boolean,
) {
  const all = read();
  const folders = foldersOf(all, workspace).filter((f) => f !== folder);
  if (on) folders.push(folder);
  put(all, workspace, folders);
  if (!folders.length) delete all[workspace];
  write(all);
}

/** The choices follow folders renamed or moved (`remap`: a folder's path
 *  before, to its path now). */
export function remapScrollSources(
  workspace: string,
  remap: (folder: string) => string,
) {
  const all = read();
  const folders = foldersOf(all, workspace);
  if (!folders.length) return;
  const next = folders.map(remap);
  if (next.every((f, i) => f === folders[i])) return;
  put(all, workspace, next);
  write(all);
}
