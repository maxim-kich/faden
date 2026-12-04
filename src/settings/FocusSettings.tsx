import type { FocusSettings } from "../focusSettings";
import { fullscreenAvailable, setFullscreen } from "../fullscreen";
import { focusSettingsOf, useFullscreen } from "../useWritingFocus";
import { useShortcutLabel } from "../useKeybindings";
import type { Settings } from "../types";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

/** Typewriter mode and full screen, in Settings → Appearance. */
export function FocusSettingsSection<S extends Settings>({
  settings,
  update,
}: {
  settings: S;
  update: (fn: (s: S) => S) => void;
}) {
  const focus = focusSettingsOf(settings);
  const fullscreen = useFullscreen();
  const typewriterKeys = useShortcutLabel("typewriter");
  const fullscreenKeys = useShortcutLabel("fullscreen");
  const set = (patch: Partial<FocusSettings>) =>
    update((s) => ({
      ...s,
      writingFocus: { ...focusSettingsOf(s), ...patch },
    }));
  return (
    <SettingsSection
      title="Focus"
      description="Both work with or without focus mode."
    >
      <SettingsRow
        title="Typewriter mode"
        htmlFor="typewriter-mode"
        description={
          <>
            Keeps the line you're writing in the middle of the screen and fades
            the other paragraphs back.
            {typewriterKeys && (
              <>
                {" "}
                <kbd>{typewriterKeys}</kbd>
              </>
            )}
          </>
        }
        control={
          <Switch
            id="typewriter-mode"
            checked={focus.typewriter}
            onCheckedChange={(typewriter) => set({ typewriter })}
          />
        }
      />
      {fullscreenAvailable() && (
        <SettingsRow
          title="Full screen"
          description={
            <>
              Fills the screen with Faden. Esc leaves it.
              {fullscreenKeys && (
                <>
                  {" "}
                  <kbd>{fullscreenKeys}</kbd>
                </>
              )}
            </>
          }
          control={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void setFullscreen(!fullscreen)}
            >
              {fullscreen ? "Leave full screen" : "Enter full screen"}
            </Button>
          }
        />
      )}
    </SettingsSection>
  );
}
