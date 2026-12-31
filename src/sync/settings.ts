// What of the settings travels between a writer's devices: changed shortcuts,
// how long versions are kept, the daily goal and the word targets of files. One
// item for the account, joined entry by entry. Looks, dictation and AI stay on
// each device, and so do targets of folders, which only an earlier build had.
import { sanitizeGoals } from "../goals";
import { RETENTION_DAYS, validKeepDays } from "../history";
import { sanitizeKeybindings } from "../keybindings";
import type { Workspace } from "../types";
import { FORMAT } from "./format";

/** The settings as they travel, each by its name. An app keeps an entry it
 *  doesn't know, or a value it can't use, as it came, and sends it on: a newer
 *  app on another device may know it. */
export type SettingsUnit = { format: number; entries: Record<string, unknown> };
type Entries = ReadonlyMap<string, unknown>;
export type Settled = Pick<Workspace, "settings" | "goals">;

const KEEP = "keepVersionsDays";
const DAILY = "dailyGoal";
const SHORTCUT = "shortcut ";
/** With the file's id. */
const TARGET = "target file ";

export const readSettings = (unit?: SettingsUnit): Entries =>
  new Map(Object.entries(unit?.entries ?? {}));
export const settingsUnit = (entries: Entries): SettingsUnit => ({
  format: FORMAT,
  // In one order: settings are compared as text.
  entries: Object.fromEntries(
    [...entries].sort(([a], [b]) => (a < b ? -1 : 1)),
  ),
});
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
export const sameSettings = (a: Entries, b: Entries) =>
  same(settingsUnit(a), settingsUnit(b));

/** What the app here has of them. */
function shownIn({ settings, goals }: Settled): Entries {
  const entries = new Map<string, unknown>();
  for (const [command, keys] of Object.entries(settings.keybindings ?? {}))
    entries.set(SHORTCUT + command, keys);
  const days = validKeepDays(settings.keepVersionsDays);
  if (days) entries.set(KEEP, days);
  if (goals?.daily) entries.set(DAILY, goals.daily);
  for (const { scope, id, words, deadline } of goals?.targets ?? [])
    if (scope === "doc")
      entries.set(TARGET + id, deadline ? { words, deadline } : { words });
  return entries;
}

/** `w` with these settings; the same object if nothing changes. What the app
 *  can't use is left out. */
export function withSettings<W extends Settled>(w: W, entries: Entries): W {
  const named = (start: string) =>
    [...entries].flatMap(([name, value]) =>
      name.startsWith(start)
        ? [[name.slice(start.length), value] as const]
        : [],
    );
  const { keybindings: _, keepVersionsDays: __, ...settings } = w.settings;
  const { daily: ___, targets = [], ...goals } = w.goals ?? {};
  const keybindings = sanitizeKeybindings(Object.fromEntries(named(SHORTCUT)));
  const keepVersionsDays = validKeepDays(entries.get(KEEP));
  const next = {
    ...w,
    settings: {
      ...settings,
      ...(keybindings && { keybindings }),
      ...(keepVersionsDays && { keepVersionsDays }),
    },
    goals: {
      ...goals,
      ...sanitizeGoals({
        daily: entries.get(DAILY),
        targets: [
          ...targets.filter((t) => t.scope !== "doc"),
          ...named(TARGET).map(([id, value]) => ({
            ...Object(value),
            scope: "doc",
            id,
          })),
        ],
      }),
    },
  };
  return sameSettings(shownIn(next), shownIn(w)) ? w : next;
}

/** What this device says, going on from what was last in common. An entry it
 *  can't use isn't one that the writer took away. */
export function settingsHere(w: Settled, common: Entries): Entries {
  const here = shownIn(w);
  const shown = shownIn(withSettings(w, common));
  const entries = new Map(here);
  for (const [name, value] of common)
    if (same(here.get(name), shown.get(name))) entries.set(name, value);
  return entries;
}

/**
 * The settings of both. An entry changed on one device is taken; if both
 * changed it, the account's stands. `common`: what was last in common, none on
 * a device that is new to the account. `sent`: what this device sent since
 * without an answer. It may have arrived, and is no change of another device.
 * `isKeeping`: this device has automatic versions.
 */
export function joinSettings({
  common,
  sent,
  here,
  there,
  isKeeping,
}: {
  common?: Entries;
  sent: readonly Entries[];
  here: Entries;
  there: Entries;
  isKeeping: boolean;
}): Entries {
  // This device's own, whose answer got lost: then that is what is in common.
  common = sent.find((s) => sameSettings(s, there)) ?? common;
  const entries = new Map<string, unknown>();
  for (const name of new Set([...there.keys(), ...here.keys()])) {
    const [mine, other] = [here.get(name), there.get(name)];
    const isKnown = (value: unknown) =>
      [common, ...sent].some((x) => same(x?.get(name), value));
    let value = isKnown(other) ? mine : other;
    if (name === KEEP && (!common || !(isKnown(other) || isKnown(mine))))
      value = longer(mine ?? (common || isKeeping ? RETENTION_DAYS : 0), other);
    if (value !== undefined) entries.set(name, value);
  }
  return entries;
}
/** With the shorter time, versions would go that the writer wants to keep. */
const longer = (mine: unknown, other: unknown = RETENTION_DAYS) =>
  typeof mine === "number" && typeof other === "number"
    ? Math.max(mine, other)
    : other;
