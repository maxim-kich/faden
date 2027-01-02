// What other devices sent, a batch at a time, opened and in the form the rules
// take in (`planBatch`, src/sync/round.ts). It only asks and opens: it stores
// nothing and changes nothing here.
import type { Listed, Page } from "../../core/sync/answers";
import { bytesOf, openUnit, serverId } from "../../core/sync/items";
import type { End, ManyDeleted } from "../../core/sync/sending";
import {
  fileKey,
  isDeleted,
  readVersionKey,
  type Progress,
} from "../../sync/progress";
import {
  isKnown,
  versionsKnown,
  type Incoming,
  type Outgoing,
} from "../../sync/round";
import type { WritingDoc } from "../../types";
import type { Connection } from "../account/connection";
import { endOf, whyNot } from "./ends";
import { askChanges, fetchItem } from "./requests";

/** The most items that are fetched for one batch, and about how many bytes: all
 *  of it is in memory at once. A larger one comes alone. */
const ITEMS = 50;
const BYTES = 10_000_000;
/** How many at the same time. */
const AT_ONCE = 4;
/** How many files here another device may delete without a question. */
const DELETED = 10;

/** The server's ids of what this device knows, by the keys of the rules. They
 *  never change, so whoever goes on asking keeps them. */
export type Ids = Map<string, string>;

export type Arrived = {
  is: "arrived";
  /** In the order of the list, for `planBatch`. */
  incoming: Incoming[];
  /** `BatchInput.keyOf`. */
  keyOf(id: string): string | undefined;
  /** The items' own keys, locked, by the server's ids: to be stored with the
   *  notes of the batch. */
  keys: ReadonlyMap<string, string>;
  /** The server's ids of all that was asked for. */
  asked: string[];
  /** Those of what can't be read here. It is passed over, and comes again only
   *  once it was changed. */
  unread: string[];
};
/** Fetched and opened, with its version number. */
type Got = { unit: Incoming["unit"]; rev: number; key?: string };
/** Nothing to take in. `none`: the server hasn't got it, and who has it sends
 *  it again. */
type Not = "none" | "unread";
/** `Late`: not this time, though others may come. */
type Late = { end: End };

/** The unit whose id is that of `key` (`unitKey`). */
function unitFor(key: string) {
  const parts: unknown = JSON.parse(key);
  if (!Array.isArray(parts)) return { kind: "settings" } as Outgoing["unit"];
  if (!parts.length) return { kind: "list" } as unknown as Outgoing["unit"];
  const [file, version] = readVersionKey(key);
  const deletion = { sends: [], at: "", device: "" };
  return version === undefined
    ? { kind: "deleted" as const, file, deletion }
    : { kind: "cleared" as const, file, version, deletion };
}

export function fetching(by: Connection, ids: Ids, most = ITEMS) {
  /** The page being taken in. */
  let page: Page | null = null;
  /** What was fetched of it already, if a batch is worked out again. */
  const got = new Map<string, Got | Not>();
  let unread = 0;
  let read = 0;

  const idOf = async (key: string) => {
    const id = ids.get(key) ?? (await serverId(by.key, unitFor(key)));
    ids.set(key, id);
    return id;
  };

  /** One item, in version `least` or a newer one. */
  async function fetchOne(
    id: string,
    restored: number,
    least: number,
    size?: number,
  ): Promise<Got | Not | Late | { over: End }> {
    const said = await fetchItem(by, id, restored, size);
    if (said.is === "gone" || said.is === "lost") return "none";
    if (said.is === "not-available" || said.is === "no-answer")
      return { end: { is: said.is } };
    if (said.is !== "ok") return { over: endOf(said) };
    if (said.version < least) return { over: { is: "damaged" } };
    try {
      const unit = await openUnit(by.key, id, said);
      read++;
      const { version: rev, state, key } = said;
      return { unit, rev, ...(state !== "emptied" && { key }) };
    } catch (error) {
      const is = whyNot(error);
      // If nothing can be read, it isn't the items.
      if (is !== "damaged" || (!read && ++unread >= AT_ONCE))
        return { over: { is } };
      return "unread";
    }
  }

  /** Fetches `all`, and gives how many of the first came, and why no more. What
   *  is behind one that failed waits for it: nothing is ever passed over that
   *  may still come. */
  async function fetchAll(
    all: readonly { id: string; least: number; size?: number }[],
    restored: number,
  ): Promise<{ count: number; end?: End }> {
    const late: { at: number; end: End }[] = [];
    let over: End | null = null;
    const turns = all.entries();
    const lane = async () => {
      for (const [at, { id, least, size }] of turns) {
        if (over || late.length) return;
        const one = await fetchOne(id, restored, least, size);
        if (typeof one === "string" || "unit" in one) got.set(id, one);
        else if ("end" in one) late.push({ at, end: one.end });
        else over ??= one.over;
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, lane));
    if (over) return { count: 0, end: over };
    const [first] = late.sort((a, b) => a.at - b.at);
    return first ? { count: first.at, end: first.end } : { count: all.length };
  }

  const arrived = (
    incoming: Incoming[],
    known: ReadonlyMap<string, string>,
    asked: string[],
  ): Arrived => {
    const keys = new Map<string, string>();
    const unread: string[] = [];
    for (const id of asked) {
      const one = got.get(id);
      if (one === "unread") unread.push(id);
      else if (typeof one === "object" && one.key) keys.set(id, one.key);
    }
    const keyOf = (id: string) => known.get(id);
    return { is: "arrived", incoming, keyOf, keys, asked, unread };
  };

  /** The keys of all that this device knows, by the server's ids. */
  async function knownBy(p: Progress, docs: readonly WritingDoc[]) {
    const files = new Set([...p.files.keys(), ...docs.map(({ id }) => id)]);
    const keys = ["[]", "{}", ...[...files].map(fileKey)];
    const all = [...keys, ...versionsKnown(docs, p)];
    const known = new Map<string, string>();
    for (let i = 0; i < all.length; i += 100)
      await Promise.all(
        all
          .slice(i, i + 100)
          .map(async (key) => known.set(await idOf(key), key)),
      );
    return known;
  }

  /** On which device it was deleted, as the list has it. */
  async function deletedOn({ id, version, state, key, locked = "" }: Listed) {
    try {
      const item = { version, state, key, locked: bytesOf(locked) };
      const unit = await openUnit(by.key, id, item);
      return unit.kind === "deleted" ? unit.deletion.device : undefined;
    } catch {
      // It is only said which one.
      return undefined;
    }
  }

  /** The question to the writer, if the list, from `page` to its end, says that
   *  more files that are here were deleted than may go without one. All of it is
   *  looked at before the first one goes: they may come in several batches. What
   *  was answered isn't asked again. If there is more, the question is about all
   *  that is still to come, as its answer goes for all of that. A
   *  file that was never in common stays anyway. */
  async function areMany(
    page: Page,
    p: Progress,
    docs: readonly WritingDoc[],
  ): Promise<End | null> {
    const known = await knownBy(p, docs);
    const byKey = new Map(docs.map((doc) => [fileKey(doc.id), doc]));
    const deleted = new Map<string, { file: string; entry: Listed }>();
    for (;;) {
      for (const entry of page.changes) {
        const { id, seq, state, version } = entry;
        // It may be back, or deleted again, since an earlier page was read.
        deleted.delete(id);
        const key = known.get(id) ?? "";
        const doc = byKey.get(key);
        if (state !== "deleted" || seq <= p.cursor || !doc) continue;
        const noted = p.files.get(doc.id);
        if ((!noted || isDeleted(noted)) && !p.sent.has(doc.id)) continue;
        if (!isKnown(p, key, version, doc))
          deleted.set(id, { file: doc.id, entry });
      }
      if (!deleted.size || !page.more) break;
      const said = await askChanges(by, page.next, p.restored);
      if (said.is !== "ok") return endOf(said);
      page = said;
    }
    const all = [...deleted.values()];
    const answered = p.answered?.upTo ?? 0;
    if (all.filter(({ entry }) => entry.seq > answered).length <= DELETED)
      return null;
    const files: ManyDeleted["files"] = [];
    for (const { file, entry } of all) {
      const device = await deletedOn(entry);
      files.push({ file, ...(device && { device }) });
    }
    const upTo = Math.max(...all.map(({ entry }) => entry.seq));
    return { is: "many-deleted", upTo, restored: p.restored, files };
  }

  return {
    /** The next batch of changes after those the notes `p` say were read; null
     *  once there are no more. `p` and `docs` are the notes and the writing the
     *  batch is worked out from: if they changed, ask again, and nothing is
     *  fetched twice. */
    async next(
      p: Progress,
      docs: readonly WritingDoc[],
    ): Promise<Arrived | null | End> {
      const isNew = ({ seq }: Listed) => seq > p.cursor;
      while (!page?.changes.some(isNew)) {
        if (page && !page.more) return null;
        got.clear();
        const said = await askChanges(by, p.cursor, p.restored);
        if (said.is !== "ok") return endOf(said);
        if (!said.changes.length) return null;
        const many = await areMany(said, p, docs);
        if (many) return many;
        page = said;
      }
      // Stored in the writing by now.
      for (const entry of page.changes) if (!isNew(entry)) got.delete(entry.id);
      const known = await knownBy(p, docs);
      const byId = new Map(docs.map((doc) => [doc.id, doc]));
      /** Whether it comes without being fetched, and as what. */
      const without = ({ id, version, state }: Listed): Got | null => {
        // Its text is gone there, and its number is the one it had.
        if (state === "emptied")
          return { unit: { kind: "emptied", id }, rev: version };
        const key = known.get(id);
        const doc = key && byId.get(readVersionKey(key)[0]);
        return key && isKnown(p, key, version, doc || undefined)
          ? { unit: { kind: "skipped", key }, rev: version }
          : null;
      };
      const batch: { entry: Listed; one: Got | null }[] = [];
      let items = 0;
      let bytes = 0;
      for (const entry of page.changes.filter(isNew)) {
        const one = without(entry);
        if (!one) {
          items++;
          bytes += entry.size;
          if (items > most || (items > 1 && bytes > BYTES)) break;
        }
        batch.push({ entry, one });
      }
      const toFetch = batch.flatMap(({ entry: { id, version, size }, one }) =>
        one || got.has(id) ? [] : [{ id, least: version, size }],
      );
      const { count, end } = await fetchAll(toFetch, p.restored);
      const last = toFetch[count]?.id;
      // The list doesn't have it as deleted yet, so it wasn't counted: the next
      // round reads the list anew.
      const isNews = ({ entry: { id, version } }: { entry: Listed }) => {
        const one = got.get(id);
        return (
          typeof one === "object" &&
          one.unit.kind === "deleted" &&
          one.rev > version &&
          byId.has(one.unit.file)
        );
      };
      if (batch.some(isNews)) return { is: "again" };
      const incoming: Incoming[] = [];
      const taken: string[] = [];
      for (const { entry, one } of batch) {
        const { id, version, seq } = entry;
        if (id === last) break;
        const found = one ?? got.get(id)!;
        const listed = { seq, rev: version };
        if (!one) taken.push(id);
        incoming.push(
          typeof found === "string"
            ? // So that the list isn't read up to here for ever.
              {
                unit: { kind: "skipped", key: known.get(id) ?? id },
                rev: version,
                listed,
              }
            : { unit: found.unit, rev: found.rev, listed },
        );
      }
      return incoming.length ? arrived(incoming, known, taken) : end!;
    },

    /** What the rules ask for by its key (`missing`), and before that what has
     *  the server's ids `first`: as many as one batch may have. `none`: the
     *  keys that nothing came for. */
    async named(
      wanted: readonly string[],
      p: Progress,
      docs: readonly WritingDoc[],
      first: readonly string[] = [],
    ): Promise<(Arrived & { none: string[] }) | End> {
      got.clear();
      const ids = first.slice(0, most).map((id) => ({ key: "", id, least: 0 }));
      const keys = wanted
        .slice(0, most - ids.length)
        .map(async (key) => ({ key, id: await idOf(key), least: 0 }));
      const some = [...ids, ...(await Promise.all(keys))];
      const { count, end } = await fetchAll(some, p.restored);
      if (!count && end) return end;
      const incoming: Incoming[] = [];
      const none: string[] = [];
      for (const { key, id } of some.slice(0, count)) {
        const one = got.get(id)!;
        if (typeof one !== "string")
          incoming.push({ unit: one.unit, rev: one.rev });
        else if (key) none.push(key);
      }
      const asked = some.slice(0, count).map(({ id }) => id);
      return { ...arrived(incoming, await knownBy(p, docs), asked), none };
    },
  };
}
