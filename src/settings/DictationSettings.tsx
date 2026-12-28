// Settings → Dictation: a switch, off until the writer turns it on
// (src/platform/dictationSwitch.ts), then where the microphone is, how it
// starts, the languages, and its shortcuts, which are the same as in
// Settings → Keybindings. All but the shortcuts is kept on this device only
// (src/platform/dictationSettings.ts), so it is saved here at once and not
// through the dialog's draft.
import { useRef, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { spokenLanguage } from "../core/spokenText";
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
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { comesWith, languageProgress, useLanguage } from "../ui/languageWords";
import { AddLanguage } from "./AddLanguage";
import { KeybindingRow, type KeybindingsProps } from "./KeybindingRow";
import { MoveHandle, useReorder, type MoveHandleProps } from "./reorder";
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
        {on && voice && <StartLanguage voice={voice} />}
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

/** While none of the writer's languages is on this device: the first, to
 *  download. */
function StartLanguage({ voice }: { voice: Voice }) {
  const { languages } = useSyncExternalStore(
    subscribeDictationSettings,
    dictationSettings,
  );
  const none = useSyncExternalStore(voice.subscribe, () =>
    languages.every((code) => voice.language(code)?.state !== "ready"),
  );
  return none && languages.length ? (
    <FirstLanguage voice={voice} language={languages[0]} />
  ) : null;
}
function FirstLanguage({
  voice,
  language,
}: {
  voice: Voice;
  language: string;
}) {
  const state = useLanguage(voice, language);
  if (!state) return null;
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
      <Languages voice={voice} languages={settings.languages} />
      <SettingsSection title="Shortcuts" className="dictation-shortcuts">
        <VoiceKeyRow />
        {SHORTCUTS.map((command) => (
          <KeybindingRow key={command.id} command={command} {...keys} />
        ))}
      </SettingsSection>
    </>
  );
}

/** The languages to switch between, in the writer's order: dictation starts
 *  in the first. */
function Languages({
  voice,
  languages,
}: {
  voice: Voice;
  languages: string[];
}) {
  const add = useRef<HTMLButtonElement>(null);
  const { list, order, dragged, said, follow, handle } = useReorder(
    languages,
    (code) => spokenLanguage(code).name,
    (code, to) => {
      const moved = languages.filter((other) => other !== code);
      moved.splice(to, 0, code);
      changeDictationSettings({ languages: moved });
    },
  );
  const remove = (code: string) => {
    const others = languages.filter((other) => other !== code);
    changeDictationSettings({ languages: others });
    voice.remove(code, others);
    // Its button goes with it.
    add.current?.focus();
  };
  return (
    <SettingsSection title="Languages">
      <SettingsRow
        title="Languages to switch between"
        description={
          languages.length
            ? "Dictation starts in the first one. They are shown above your words while you speak."
            : "There are none. Add one to dictate."
        }
      >
        {!!languages.length && (
          <ul
            ref={list}
            aria-label="Languages to switch between"
            className="divide-y rounded-md border"
            {...follow}
          >
            {order.map((code, index) => (
              <LanguageItem
                key={code}
                code={code}
                index={index}
                voice={voice}
                dragged={dragged === code}
                handle={handle(code)}
                onRemove={() => remove(code)}
              />
            ))}
          </ul>
        )}
        <div className="provider-add">
          <AddLanguage ref={add} voice={voice} languages={languages} />
          <p aria-live="polite" className="sr-only">
            {said}
          </p>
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

/** One language: a handle to move it by, its place, its name, its download
 *  unless it is on this device, and a button to take it off the list, and
 *  off the device with that. */
function LanguageItem({
  code,
  index,
  voice,
  dragged,
  handle,
  onRemove,
}: {
  code: string;
  index: number;
  voice: Voice;
  dragged: boolean;
  handle: MoveHandleProps;
  onRemove: () => void;
}) {
  const state = useLanguage(voice, code);
  const { name } = spokenLanguage(code);
  const progress = languageProgress(voice, code, state);
  return (
    <li
      className={cn(
        "flex min-h-10 items-center gap-2 px-1.5 py-1",
        dragged && "bg-accent/60",
      )}
    >
      <MoveHandle {...handle} />
      <span
        aria-hidden
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm bg-muted text-xs font-semibold text-muted-foreground"
      >
        {index + 1}
      </span>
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
    </li>
  );
}
