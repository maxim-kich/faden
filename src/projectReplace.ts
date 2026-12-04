/**
 * Replace across every file in the project.
 *
 * Searching runs in short slices so a large project never freezes the
 * window. Replacing first keeps each changed file's text as a named version
 * ("Before replace"), so any file can be put back from its history; files
 * without a chosen match are not touched at all. On the desktop, a file that
 * matched what was on disk is saved there too, through the same hash check
 * as Save; a file that changed on disk is never overwritten.
 */
import { recordRevision } from "./history";
import { limitHistory } from "./history";
import { sourceOnlyReason } from "./markdownPolicy";
import { replaceInMarkdown, type FindOptions, type TextMatch } from "./replace";
import { findInMarkdown, type MarkdownMatch } from "./readingText";
import type { DesktopBridge } from "./desktop";
import type { Workspace, WritingDoc } from "./types";

export const BEFORE_REPLACE = "Before replace";

export type FileMatches = {
  doc: WritingDoc;
  /** The text that was searched; a replace checks it is still the same. */
  markdown: string;
  matches: MarkdownMatch[];
};
export type FilePlan = {
  id: string;
  title: string;
  before: string;
  after: string;
  count: number;
};

const key = (id: string, m: Pick<TextMatch, "from">) => `${id}:${m.from}`;
export const matchKey = key;

/**
 * Searches every document, yielding to the browser between slices. Returns
 * null when `signal` was aborted (a newer search started).
 */
export async function searchProject(
  docs: readonly WritingDoc[],
  pattern: RegExp,
  signal?: AbortSignal,
  slice = 12,
): Promise<FileMatches[] | null> {
  const results: FileMatches[] = [];
  let started = performance.now();
  for (const doc of docs) {
    if (signal?.aborted) return null;
    const matches = findInMarkdown(doc.markdown, pattern);
    if (matches.length) results.push({ doc, markdown: doc.markdown, matches });
    if (performance.now() - started > slice) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      started = performance.now();
    }
  }
  return signal?.aborted ? null : results;
}

/** What a replace would change, leaving out `excluded` match keys. */
export function planReplace(
  results: readonly FileMatches[],
  options: FindOptions & { replacement: string },
  excluded: ReadonlySet<string> = new Set(),
): FilePlan[] {
  return results.flatMap(({ doc, markdown, matches }) => {
    const chosen = matches.filter(
      (m) => !m.crosses && !excluded.has(key(doc.id, m)),
    );
    if (!chosen.length) return [];
    const after = replaceInMarkdown(
      markdown,
      chosen,
      options.replacement,
      !!options.regex,
    );
    return after === markdown
      ? []
      : [
          {
            id: doc.id,
            title: doc.title,
            before: markdown,
            after,
            count: chosen.length,
          },
        ];
  });
}

/**
 * The workspace with the plan applied. Each changed file keeps its earlier
 * text as a named version first. A file edited since the search is left
 * alone and listed as `stale`.
 */
export function applyReplace(
  workspace: Workspace,
  plans: readonly FilePlan[],
  description: string,
  now = Date.now(),
): { workspace: Workspace; applied: FilePlan[]; stale: FilePlan[] } {
  const byId = new Map(plans.map((p) => [p.id, p]));
  const applied: FilePlan[] = [];
  const stale: FilePlan[] = [];
  const at = new Date(now).toISOString();
  const docs = workspace.docs.map((doc) => {
    const plan = byId.get(doc.id);
    if (!plan) return doc;
    if (doc.markdown !== plan.before) {
      stale.push(plan);
      return doc;
    }
    applied.push(plan);
    return {
      ...doc,
      markdown: plan.after,
      content: undefined,
      sourceAnchors: undefined,
      sourceOnlyReason: sourceOnlyReason(plan.after),
      originalMarkdown: doc.originalMarkdown ?? doc.markdown,
      updated: at,
      revisions: recordRevision(
        doc.revisions,
        {
          markdown: doc.markdown,
          at: doc.updated,
          name: BEFORE_REPLACE,
          description,
        },
        now,
      ),
    };
  });
  return {
    workspace: applied.length
      ? limitHistory({ ...workspace, docs })
      : workspace,
    applied,
    stale,
  };
}

async function sha256(text: string): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export type ReplaceReport = {
  matches: number;
  files: number;
  /** Edited since the search; not changed. */
  stale: string[];
  /** Desktop: written to the file on disk. */
  saved: number;
  /** Desktop: had edits not yet saved to disk, so left for Save. */
  unsaved: string[];
  /** Desktop: changed on disk (or could not be written); kept in Faden only. */
  failed: { title: string; message: string }[];
};

/**
 * Applies a plan through the app's state (`read` the newest workspace,
 * `update` it), then saves the files that were already saved on disk.
 */
export async function replaceAcrossProject(
  plans: readonly FilePlan[],
  description: string,
  app: {
    read(): Workspace | null;
    update(change: (w: Workspace) => Workspace): void;
    /** Called when the open document changed and its editor must reload. */
    reload(): void;
    desktop?: DesktopBridge;
  },
): Promise<ReplaceReport> {
  const current = app.read();
  const report: ReplaceReport = {
    matches: 0,
    files: 0,
    stale: [],
    saved: 0,
    unsaved: [],
    failed: [],
  };
  if (!current) return report;
  const now = Date.now();
  const result = applyReplace(current, plans, description, now);
  report.stale = result.stale.map((p) => p.title);
  report.files = result.applied.length;
  report.matches = result.applied.reduce((n, p) => n + p.count, 0);
  if (!result.applied.length) return report;
  const ids = new Set(result.applied.map((p) => p.id));
  app.update(
    (w) => applyReplace(w, result.applied, description, now).workspace,
  );
  if (ids.has(current.activeId)) app.reload();
  if (!app.desktop) return report;
  for (const plan of result.applied) {
    const doc = current.docs.find((d) => d.id === plan.id)!;
    if (!doc.fileHandle || !doc.fileHash) continue;
    // Only a file whose text matched the disk is saved; other edits wait
    // for the writer's own Save.
    if ((await sha256(plan.before)) !== doc.fileHash) {
      report.unsaved.push(doc.title);
      continue;
    }
    try {
      const { hash } = await app.desktop.saveFile(
        doc.fileHandle,
        plan.after,
        doc.fileHash,
      );
      report.saved++;
      app.update((w) => ({
        ...w,
        docs: w.docs.map((d) =>
          d.id === doc.id && d.markdown === plan.after
            ? { ...d, fileHash: hash }
            : d,
        ),
      }));
    } catch (e) {
      report.failed.push({ title: doc.title, message: (e as Error).message });
    }
  }
  return report;
}
