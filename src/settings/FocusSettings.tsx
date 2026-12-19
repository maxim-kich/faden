import type { FocusSettings } from "../focusSettings";
import { fullscreenAvailable } from "../fullscreen";
import { focusSettingsOf } from "../useWritingFocus";
import { useShortcutLabel } from "../useKeybindings";
import type { Settings } from "../types";
import { Switch } from "@/components/ui/switch";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

/** Focus mode's choices, in Settings → Appearance. */
export function FocusSettingsSection<S extends Settings>({
  settings,
  update,
}: {
  settings: S;
  update: (fn: (s: S) => S) => void;
}) {
  const focus = focusSettingsOf(settings);
  const focusKeys = useShortcutLabel("focusMode");
  const set = (patch: Partial<FocusSettings>) =>
    update((s) => ({
      ...s,
      writingFocus: { ...focusSettingsOf(s), ...patch },
    }));
  return (
    <SettingsSection
      title="Focus"
      description={
        <>
          How focus mode looks. It shows only your writing.
          {focusKeys && (
            <>
              {" "}
              <kbd>{focusKeys}</kbd>
            </>
          )}
        </>
      }
    >
      <SettingsRow
        title="Hyper focus"
        htmlFor="hyper-focus"
        description="Highlights the paragraph you're writing and keeps it in the middle of the screen."
        control={
          <Switch
            id="hyper-focus"
            checked={focus.hyperFocus}
            onCheckedChange={(hyperFocus) => set({ hyperFocus })}
          />
        }
      />
      {fullscreenAvailable() && (
        <SettingsRow
          title="Full screen"
          htmlFor="focus-fullscreen"
          description="Focus mode fills the screen. Esc leaves both."
          control={
            <Switch
              id="focus-fullscreen"
              checked={focus.fullscreen}
              onCheckedChange={(fullscreen) => set({ fullscreen })}
            />
          }
        />
      )}
    </SettingsSection>
  );
}
