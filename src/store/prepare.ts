/**
 * Writing from outside (the workspace stored before records, a backup),
 * made ready to convert (`convert.ts`). Needed by the move to records and
 * by writing that comes in with ids it can't keep, so it is loaded only
 * then.
 */
import { derivedId, uid } from "../id";
import type { Workspace } from "../types";
import { ORIGINAL_ID, validRevisions } from "../history";
import { canonical, fromV1 } from "./convert";
import type { Scope } from "./records";

/**
 * The stored workspace with each document's version history put back in
 * from the records it names (`historyRef`), as it is stored today, so that
 * `prepare` gives its versions ids before anything else can. A record that
 * is missing or can't be read is left out, and `fromV1` then refuses the
 * workspace rather than lose that history. A document with versions inline
 * keeps those, as the app does.
 */
export function hydrate(
  raw: unknown,
  history: ReadonlyMap<string, unknown>,
): unknown {
  const w = structuredClone(raw) as { docs?: Record<string, unknown>[] } | null;
  for (const d of w?.docs ?? []) {
    if (!d || typeof d !== "object" || d.revisions !== undefined) continue;
    // The same checks the stored history passes when the app reads it.
    const record = history.get(String(d.historyRef)) as
      { version?: unknown; docId?: unknown; revisions?: unknown } | undefined;
    if (
      record &&
      record.version === 1 &&
      record.docId === d.id &&
      validRevisions(record.revisions)
    ) {
      d.revisions = record.revisions;
      delete d.historyRef;
    }
  }
  return w;
}

/**
 * Writing from outside (the stored workspace, a backup), made ready to
 * convert, before it is validated. Refuses, with one message, only what
 * can't be kept at all: values that aren't plain data. And gives, once and
 * the same every time, an id of its own to what has none or shares one:
 * the workspace, a version, a source, a folder whose carried id another
 * folder has too. From then on they are ordinary records.
 */
export function prepare(raw: unknown): unknown {
  const onPath = new Set<object>();
  const plain = (v: unknown): boolean => {
    if (
      v === null ||
      v === undefined ||
      typeof v === "string" ||
      typeof v === "boolean"
    )
      return true;
    if (typeof v === "number") return true;
    if (typeof v !== "object" || onPath.has(v)) return false;
    const proto = Object.getPrototypeOf(v);
    if (!Array.isArray(v) && proto !== Object.prototype && proto !== null)
      return false;
    onPath.add(v);
    const ok = Object.values(v).every(plain);
    onPath.delete(v);
    return ok;
  };
  if (!plain(raw))
    throw new Error(
      "This writing has values that aren’t plain text, numbers or lists, which this version of Faden can’t keep. Nothing has been changed.",
    );
  const w = structuredClone(raw) as {
    id?: unknown;
    docs?: { id?: unknown; revisions?: Record<string, unknown>[] }[];
    sources?: { id?: unknown }[];
  };
  if (!w || typeof w !== "object") return raw;
  const content = canonical;
  if (typeof w.id !== "string" || !w.id)
    w.id = derivedId("workspace", content(w.docs?.map((d) => d?.id) ?? []));
  const give = (
    items: { id?: unknown }[] | undefined,
    kind: string,
    owner: string,
  ) => {
    const seen = new Set<unknown>();
    const alike = new Map<string, number>();
    for (const item of items ?? []) {
      if (!item || typeof item !== "object") continue;
      if (
        typeof item.id === "string" &&
        item.id &&
        !(kind === "version" && item.id === ORIGINAL_ID) &&
        !seen.has(item.id)
      ) {
        seen.add(item.id);
        continue;
      }
      const { id: _, ...rest } = item;
      const what = derivedId(kind, owner, content(rest));
      const nth = alike.get(what) ?? 0;
      alike.set(what, nth + 1);
      let id = derivedId(what, String(nth));
      for (let salt = 1; seen.has(id); salt++)
        id = derivedId(what, String(nth), String(salt));
      item.id = id;
      seen.add(id);
    }
  };
  for (const d of w.docs ?? [])
    if (d && typeof d === "object") {
      // A time written without an offset is read as UTC, here once, so the
      // order of versions never depends on where the writing is opened.
      for (const r of d.revisions ?? [])
        for (const field of ["at", "captured"])
          if (
            typeof r?.[field] === "string" &&
            /^\d{4}-\d\d-\d\dT[\d:.]+$/.test(r[field] as string)
          )
            r[field] = `${r[field]}Z`;
      give(d.revisions, "version", String(d.id));
    }
  give(w.sources, "source", String(w.id));
  // Folder ids two folders share: the first, by path, keeps it; the others
  // get the id a folder without one gets.
  const folderIds = (w as { folderIds?: unknown }).folderIds;
  if (folderIds && typeof folderIds === "object") {
    const taken = new Set<unknown>();
    for (const path of Object.keys(folderIds).sort()) {
      const id = (folderIds as Record<string, unknown>)[path];
      if (taken.has(id)) delete (folderIds as Record<string, unknown>)[path];
      taken.add(id);
    }
  }
  return w;
}

/** The writing stored before records, as records, with ids given for this
 *  person and device; or null if it can't be. */
export function moved(
  old: unknown,
  history: Map<string, unknown>,
  validate: (value: unknown) => Workspace,
) {
  try {
    const w = validate(prepare(hydrate(old, history)));
    const scope: Scope = { workspace: w.id!, person: uid(), device: uid() };
    return { scope, records: fromV1(w, scope).records };
  } catch {
    return null;
  }
}
