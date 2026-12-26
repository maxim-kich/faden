// The key that starts and stops dictation on its own: one row, shown in
// Settings → Dictation and in Settings → Keybindings.
import { useSyncExternalStore } from "react";
import {
  VOICE_KEYS,
  changeDictationSettings,
  dictationSettings,
  subscribeDictationSettings,
} from "../platform/dictationSettings";
import { Row } from "./KeybindingRow";
import { SettingsSelect } from "./SettingsSelect";

export const VOICE_KEY_ROW = {
  title: "Dictation key",
  description:
    "Starts and stops dictation on its own. Shortcuts with it still work.",
};

export function VoiceKeyRow() {
  const { key } = useSyncExternalStore(
    subscribeDictationSettings,
    dictationSettings,
  );
  return (
    <Row
      {...VOICE_KEY_ROW}
      control={
        <SettingsSelect
          label={VOICE_KEY_ROW.title}
          value={key}
          options={[
            ...VOICE_KEYS.map(({ code, label }) => ({ value: code, label })),
            { value: "none", label: "None" },
          ]}
          onChange={(key) => changeDictationSettings({ key })}
        />
      }
    />
  );
}
