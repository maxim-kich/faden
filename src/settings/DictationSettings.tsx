// Settings → Dictation: a switch, off until the writer turns it on
// (src/platform/dictationSwitch.ts), then where the microphone is, how it
// starts, the languages, and its shortcuts, which are the same as in
// Settings → Keybindings. All but the shortcuts is kept on this device only
// (src/platform/dictationSettings.ts), so it is saved here at once and not
// through the dialog's draft.
import { useRef, useSyncExternalStore } from "react";
import { Plus, X } from "lucide-react";
import { SPOKEN_LANGUAGES, spokenLanguage } from "../core/spokenText";
import { dictationMissing, subscribeDictationPart } from "../flagged";
import { COMMANDS } from "../keybindings";
import {
  changeDictationSettings,
  dictationSettings,
  dictationSettingsUnsaved,
  subscribeDictationSettings,
  type DictationSettings,
} from "../platform/dictationSettings";
import {
  dictationOn,
  dictationOnUnsaved,
  setDictationOn,
  subscribeDictationOn,
} from "../platform/dictationSwitch";
import { theVoice, type LanguageState, type Voice } from "../platform/voice";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { KeybindingRow, type KeybindingsProps } from "./KeybindingRow";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import { SettingsSelect } from "./SettingsSelect";
import { VoiceKeyRow } from "./VoiceKeyRow";

const PLACES: { value: DictationSettings["place"]; label: string }[] = [
  { value: "bar", label: "Beside the formatting bar" },
  { value: "right", label: "On the right, under the icons" },
  { value: "line", label: "In the margin, at your line" },
];
const STARTS: {
  value: DictationSettings["start"];
  label: string;
  help: string;
}[] = [
  {
    value: "both",
    label: "Tap or hold",
    help: "Tap the microphone or the dictation key to start and again to stop, or hold it while you speak.",
  },
  {
    value: "tap",
    label: "Tap",
    help: "Tap the microphone or the dictation key to start, and again to stop.",
  },
  {
    value: "hold",
    label: "Hold",
    help: "Hold the microphone or the dictation key while you speak.",
  },
];
const SHORTCUTS = COMMANDS.filter(({ flag }) => flag === "dictation");

export function DictationSettingsSection(keys: KeybindingsProps) {
  const on = useSyncExternalStore(subscribeDictationOn, dictationOn);
  const unsaved = useSyncExternalStore(
    subscribeDictationOn,
    dictationOnUnsaved,
  );
  const missing = useSyncExternalStore(
    subscribeDictationPart,
    dictationMissing,
  );
  const voice = useSyncExternalStore(subscribeDictationPart, theVoice);
  return (
    <div className="grid grid-cols-1 gap-8">
      <SettingsSection title="Dictation">
        <SettingsRow
          title="Use dictation"
          htmlFor="dictation-on"
          description="Speak, and your words go into the page. They are recognised on this device and sent nowhere."
          control={
            <Switch
              id="dictation-on"
              checked={on}
              onCheckedChange={setDictationOn}
            />
          }
        />
        {unsaved && <Unsaved />}
        {on && missing && (
          <p role="status" className="px-4 py-3 text-sm text-foreground">
            Dictation can’t listen here yet.
          </p>
        )}
      </SettingsSection>
      {on && voice && <DictationSetup voice={voice} keys={keys} />}
    </div>
  );
}

const Unsaved = () => (
  <p role="alert" className="px-4 py-3 text-sm text-destructive">
    This choice isn’t saved: this browser didn’t let Faden save it. It counts
    until Faden closes.
  </p>
);

/** The choices, while dictation is on. */
function DictationSetup({
  voice,
  keys,
}: {
  voice: Voice;
  keys: KeybindingsProps;
}) {
  const settings = useSyncExternalStore(
    subscribeDictationSettings,
    dictationSettings,
  );
  const unsaved = useSyncExternalStore(
    subscribeDictationSettings,
    dictationSettingsUnsaved,
  );
  return (
    <>
      <SettingsSection title="Microphone">
        <SettingsRow
          title="Position of the button"
          control={
            <SettingsSelect
              label="Position of the button"
              value={settings.place}
              options={PLACES}
              onChange={(place) => changeDictationSettings({ place })}
            />
          }
        />
        <SettingsRow
          title="Start and stop"
          description={
            STARTS.find(({ value }) => value === settings.start)!.help
          }
          control={
            <SettingsSelect
              label="Start and stop"
              value={settings.start}
              options={STARTS}
              onChange={(start) => changeDictationSettings({ start })}
            />
          }
        />
        {unsaved && <Unsaved />}
      </SettingsSection>
      <Languages voice={voice} settings={settings} />
      <SettingsSection
        title="Shortcuts"
        description="Click a shortcut, then press the keys you want instead. They are in Keybindings too."
      >
        <VoiceKeyRow />
        {SHORTCUTS.map((command) => (
          <KeybindingRow key={command.id} command={command} {...keys} />
        ))}
      </SettingsSection>
    </>
  );
}

/** The languages to switch between, and the one dictation starts in. */
function Languages({
  voice,
  settings: { language, languages },
}: {
  voice: Voice;
  settings: DictationSettings;
}) {
  const further = SPOKEN_LANGUAGES.filter(
    ({ code }) => !languages.includes(code) && voice.language(code),
  );
  const add = useRef<HTMLButtonElement>(null);
  return (
    <SettingsSection title="Languages">
      <SettingsRow
        title="Default language"
        description="The one dictation starts in."
        control={
          <SettingsSelect
            label="Default language"
            value={language}
            options={languages.map((code) => ({
              value: code,
              label: spokenLanguage(code).name,
            }))}
            onChange={(language) => changeDictationSettings({ language })}
          />
        }
      />
      <SettingsRow
        title="Languages to switch between"
        description="Shown above your words while you speak."
      >
        <ul
          aria-label="Languages to switch between"
          className="divide-y rounded-md border"
        >
          {languages.map((code) => (
            <LanguageItem
              key={code}
              code={code}
              voice={voice}
              onRemove={
                languages.length > 1
                  ? () => {
                      changeDictationSettings({
                        languages: languages.filter((other) => other !== code),
                      });
                      // Its button goes with it.
                      add.current?.focus();
                    }
                  : undefined
              }
            />
          ))}
        </ul>
        <div className="provider-add">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button ref={add} type="button" variant="outline" size="sm">
                <Plus />
                Add language
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-72">
              {further.map(({ code, name }) => (
                <DropdownMenuItem
                  key={code}
                  lang={code}
                  onSelect={() => {
                    changeDictationSettings({
                      languages: [...languages, code],
                    });
                    if (voice.language(code)?.state !== "ready")
                      voice.download(code);
                  }}
                >
                  {name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}

/** One language: its name, how far it is on this device unless it is ready,
 *  and a button to take it off the list. */
function LanguageItem({
  code,
  voice,
  onRemove,
}: {
  code: string;
  voice: Voice;
  onRemove?: () => void;
}) {
  const state = useSyncExternalStore(voice.subscribe, () =>
    voice.language(code),
  );
  const { name } = spokenLanguage(code);
  return (
    <li className="flex min-h-10 items-center gap-2 py-1 pr-1.5 pl-3">
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span
          lang={code}
          className="text-[15px] text-foreground sm:text-[13px]"
        >
          {name}
        </span>
        <LanguageProgress state={state} />
      </div>
      {(state?.state === "available" || state?.state === "failed") && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={
            state.state === "failed"
              ? `Try to download ${name} again`
              : `Download ${name}`
          }
          onClick={() => voice.download(code)}
        >
          {state.state === "failed" ? "Try again" : "Download"}
        </Button>
      )}
      {onRemove && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Remove ${name}`}
          className="text-muted-foreground"
          onClick={onRemove}
        >
          <X />
        </Button>
      )}
    </li>
  );
}

function LanguageProgress({ state }: { state: LanguageState | null }) {
  if (state?.state === "ready") return null;
  const failed = state?.state === "failed";
  return (
    <span
      role="status"
      className={`text-xs ${failed ? "text-destructive" : "text-muted-foreground"}`}
    >
      {!state
        ? "Not available here"
        : state.state === "downloading"
          ? `Downloading ${Math.round(state.progress * 100)}%`
          : failed
            ? "Couldn’t be downloaded"
            : "Not on this device yet"}
    </span>
  );
}
