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
import { comesWith, languageProgress, megabytes } from "../ui/languageWords";
import { KeybindingRow, type KeybindingsProps } from "./KeybindingRow";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import { SettingsSelect } from "./SettingsSelect";
import { VoiceKeyRow } from "./VoiceKeyRow";

const PLACES: { value: DictationSettings["place"]; label: string }[] = [
  { value: "bar", label: "Beside the formatting bar" },
  { value: "right", label: "On the right, under the icons" },
  { value: "line", label: "In the margin, at your line" },
];
const STARTS: { value: DictationSettings["start"]; label: string }[] = [
  { value: "both", label: "Tap or hold" },
  { value: "tap", label: "Tap" },
  { value: "hold", label: "Hold" },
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
            Dictation doesn’t work in this browser.
          </p>
        )}
        {on && voice && <FirstLanguage voice={voice} />}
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

const useLanguage = (voice: Voice, code: string) =>
  useSyncExternalStore(voice.subscribe, () => voice.language(code));

/** While none of the writer's languages is on this device: the one dictation
 *  starts in, to download. */
function FirstLanguage({ voice }: { voice: Voice }) {
  const { language, languages } = useSyncExternalStore(
    subscribeDictationSettings,
    dictationSettings,
  );
  const state = useLanguage(voice, language);
  const none = useSyncExternalStore(voice.subscribe, () =>
    languages.every((code) => voice.language(code)?.state !== "ready"),
  );
  if (!none || !state) return null;
  const { name } = spokenLanguage(language);
  return (
    <SettingsRow
      title={`Download ${name} to start`}
      description={
        <span role="status">
          {languageProgress(voice, language, state)}
          {state.state === "available" &&
            `, once. It works offline then. ${comesWith(voice, language)}`}
        </span>
      }
      control={<Download voice={voice} code={language} state={state} />}
    />
  );
}

/** Downloads a language that isn't on this device, or stops that. */
function Download({
  voice,
  code,
  state,
}: {
  voice: Voice;
  code: string;
  state: LanguageState | null;
}) {
  if (!state || state.state === "ready") return null;
  const { name } = spokenLanguage(code);
  const [text, label, press] =
    state.state === "downloading"
      ? ["Cancel", `Cancel the download of ${name}`, voice.cancel]
      : state.state === "failed"
        ? ["Try again", `Try to download ${name} again`, voice.download]
        : ["Download", `Download ${name}`, voice.download];
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={label}
      onClick={() => press(code)}
    >
      {text}
    </Button>
  );
}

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
      <SettingsSection title="Shortcuts" className="dictation-shortcuts">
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
                      const others = languages.filter(
                        (other) => other !== code,
                      );
                      changeDictationSettings({ languages: others });
                      voice.remove(code, others);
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
                  <span className="flex-1">{name}</span>
                  <Size voice={voice} code={code} />
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </SettingsRow>
      {voice.madeWith && (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          Speech is recognised by {voice.madeWith.name}, free software under the{" "}
          {voice.madeWith.license}.{" "}
          <a
            href={voice.madeWith.url}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-border underline-offset-4 hover:text-foreground"
          >
            License and source
          </a>
        </p>
      )}
    </SettingsSection>
  );
}

/** One language: its name, its download unless it is on this device, and a
 *  button to take it off the list, and off the device with that. */
function LanguageItem({
  code,
  voice,
  onRemove,
}: {
  code: string;
  voice: Voice;
  onRemove?: () => void;
}) {
  const state = useLanguage(voice, code);
  const { name } = spokenLanguage(code);
  const progress = languageProgress(voice, code, state);
  return (
    <li className="flex min-h-10 items-center gap-2 py-1 pr-1.5 pl-3">
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span
          lang={code}
          className="text-[15px] text-foreground sm:text-[13px]"
        >
          {name}
        </span>
        <span
          role="status"
          className={`text-xs ${state?.state === "failed" ? "text-destructive" : "text-muted-foreground"}`}
        >
          {progress}
          {state?.state === "available" && `. ${comesWith(voice, code)}`}
        </span>
      </div>
      <Download voice={voice} code={code} state={state} />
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

/** In the list to add from: what choosing it downloads. */
function Size({ voice, code }: { voice: Voice; code: string }) {
  const state = useLanguage(voice, code);
  return (
    state?.state === "available" && (
      <span className="text-xs text-muted-foreground">{megabytes(state)}</span>
    )
  );
}
