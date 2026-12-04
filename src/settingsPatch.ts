// What the Settings dialog changed, as a patch the app applies to whatever
// settings are current. Saving only the changed fields means an edit can't
// carry stale values over settings that changed elsewhere meanwhile (a
// restored backup, the custom CSS shortcut).
import type { AppearanceSettings } from "./appearance";
import type { Settings } from "./types";

export type SettingsPatch = {
  settings: Partial<Omit<Settings, "appearance">>;
  appearance: Partial<AppearanceSettings>;
};

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/** The fields that differ from `from` to `to`, appearance field by field. */
export function settingsDiff(from: Settings, to: Settings): SettingsPatch {
  const patch: SettingsPatch = { settings: {}, appearance: {} };
  for (const key of Object.keys(to) as (keyof Settings)[]) {
    if (key === "appearance") continue;
    if (!same(from[key], to[key]))
      (patch.settings as Record<string, unknown>)[key] = to[key];
  }
  const before = (from.appearance ?? {}) as Partial<AppearanceSettings>;
  const after = (to.appearance ?? {}) as Partial<AppearanceSettings>;
  for (const key of Object.keys(after) as (keyof AppearanceSettings)[])
    if (!same(before[key], after[key]))
      (patch.appearance as Record<string, unknown>)[key] = after[key];
  return patch;
}

export function isEmptyPatch(patch: SettingsPatch): boolean {
  return (
    !Object.keys(patch.settings).length && !Object.keys(patch.appearance).length
  );
}

/** Applies a patch; settings without appearance get it from `fallback`. */
export function applySettingsPatch(
  settings: Settings,
  patch: SettingsPatch,
  fallback: AppearanceSettings,
): Settings {
  return {
    ...settings,
    ...patch.settings,
    appearance: {
      ...(settings.appearance ?? fallback),
      ...patch.appearance,
    },
  };
}
