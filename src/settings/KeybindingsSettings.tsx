// Settings → Keybindings: every shortcut on its own row. Clicking a
// shortcut records a new one; each row's menu can unassign it or reset it
// to its default. The logic lives in keybindings.ts.
import { useState, useSyncExternalStore } from "react";
import { Search } from "lucide-react";
import {
  COMMANDS,
  commandOffered,
  fixedShortcuts,
  formatBinding,
  isCustom,
  resolveKeybindings,
  type CommandInfo,
  type FixedShortcut,
} from "../keybindings";
import { mac } from "../platform";
import {
  dictationSettings,
  resetVoiceKey,
  subscribeDictationSettings,
  VOICE_KEYS,
} from "../platform/dictationSettings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  KEEP_ESCAPE,
  KeybindingRow,
  Row,
  type KeybindingsProps,
} from "./KeybindingRow";
import { SettingsSection } from "./SettingsLayout";
import { VOICE_KEY_ROW, VoiceKeyRow } from "./VoiceKeyRow";

const GROUPS = [
  { id: "General", title: "General" },
  { id: "Find", title: "Find" },
  { id: "Writing", title: "Writing" },
  { id: "Editor", title: "Editor" },
] as const;

export function KeybindingsSettings({
  keybindings,
  desktop,
  onChange,
}: KeybindingsProps) {
  const [query, setQuery] = useState("");
  const resolved = resolveKeybindings(keybindings, mac);
  const fixed = fixedShortcuts(mac);
  const needle = query.trim().toLowerCase();
  const matches = (...texts: (string | undefined)[]) =>
    !needle ||
    texts.some((t) => t?.toLowerCase().replace(/\s+/g, " ").includes(needle));
  const offered = COMMANDS.filter((c) => commandOffered(c.id));
  const shownCommands = offered.filter((c) =>
    matches(
      c.label,
      c.description,
      c.group,
      formatBinding(resolved[c.id], mac),
    ),
  );
  const shownFixed = fixed.filter((f) =>
    matches(f.label, f.description, f.group, fixedLabel(f)),
  );
  // Kept with dictation's settings, but a key like the others to a writer.
  const { key } = useSyncExternalStore(
    subscribeDictationSettings,
    dictationSettings,
  );
  const voiceKey = commandOffered("dictation");
  const voiceKeyShown =
    voiceKey &&
    matches(
      VOICE_KEY_ROW.title,
      VOICE_KEY_ROW.description,
      "Writing",
      VOICE_KEYS.find(({ code }) => code === key)?.label ?? "None",
    );
  const anyCustom =
    offered.some((c) => isCustom(keybindings, c.id, mac)) ||
    (voiceKey && key !== VOICE_KEYS[0].code);
  return (
    <div className="grid grid-cols-1 gap-8">
      <SettingsSection
        title="Keyboard shortcuts"
        description={
          desktop
            ? "Click a shortcut, then press the keys you want instead. Esc cancels. A changed shortcut has a reset button beside it."
            : `Click a shortcut, then press the keys you want instead. Esc cancels. A changed shortcut has a reset button beside it. Your browser keeps some shortcuts for itself, such as ${formatBinding("mod+t", mac)} and ${formatBinding("mod+w", mac)}; the desktop app can use more of them.`
        }
        action={
          anyCustom && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                onChange(undefined);
                if (voiceKey) resetVoiceKey();
              }}
            >
              Reset all
            </Button>
          )
        }
      >
        <div className="relative px-4 py-3">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-6.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="text"
            role="searchbox"
            value={query}
            placeholder="Search shortcuts"
            aria-label="Search keybindings"
            className="h-8 pl-8"
            {...(query ? { [KEEP_ESCAPE]: "" } : {})}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || !query || e.nativeEvent.isComposing)
                return;
              e.preventDefault();
              setQuery("");
            }}
          />
        </div>
      </SettingsSection>
      {GROUPS.map((group) => {
        const commands = shownCommands.filter((c) => c.group === group.id);
        const fixedRows = shownFixed.filter((f) => f.group === group.id);
        const withVoiceKey = voiceKeyShown && group.id === "Writing";
        // Before dictation's shortcuts, as in Settings → Dictation.
        const first = commands.findIndex((c) => c.flag === "dictation");
        const above = first < 0 ? commands.length : first;
        const row = (c: CommandInfo) => (
          <KeybindingRow
            key={c.id}
            command={c}
            keybindings={keybindings}
            desktop={desktop}
            onChange={onChange}
          />
        );
        if (!commands.length && !fixedRows.length && !withVoiceKey) return null;
        return (
          <SettingsSection
            key={group.id}
            title={group.title}
            description={
              group.id === "Editor"
                ? "Set by the editor, so they stay as they are. Other shortcuts can’t use these keys."
                : undefined
            }
          >
            {commands.slice(0, above).map(row)}
            {withVoiceKey && <VoiceKeyRow />}
            {commands.slice(above).map(row)}
            {fixedRows.map((f) => (
              <Row
                key={f.label}
                title={f.label}
                description={f.description}
                control={<kbd className="px-1.5 text-xs">{fixedLabel(f)}</kbd>}
              />
            ))}
          </SettingsSection>
        );
      })}
      {!shownCommands.length && !shownFixed.length && !voiceKeyShown && (
        <p className="px-1 py-8 text-center text-sm text-muted-foreground">
          No shortcuts match your search.
        </p>
      )}
    </div>
  );
}

function fixedLabel(f: FixedShortcut) {
  if (f.display) return mac ? f.display.mac : f.display.other;
  return f.keys.map((k) => formatBinding(k, mac)).join(" or ");
}
