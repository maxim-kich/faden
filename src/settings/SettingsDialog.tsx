import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  HardDrive,
  Info,
  Keyboard,
  Mic,
  Palette,
  Sparkles,
  UserRound,
  X,
} from "lucide-react";
import {
  FONT_SIZE,
  LINE_HEIGHT,
  LINE_WIDTH,
  defaultAppearance,
  fontStack,
  sanitizeFontFamily,
  schemeFor,
  type AppearanceSettings,
  type FontChoice,
  type FontPreset,
} from "../appearance";
import { applyAppearance, useSystemDark } from "../applyAppearance";
import {
  applySettingsPatch,
  isEmptyPatch,
  settingsDiff,
} from "../settingsPatch";
import type { Settings, WritingDoc } from "../types";
import { type RestoreCopyInfo } from "../historyStorage";
import { version as desktopVersion } from "../../package.json";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AppearanceSettingsPanel } from "./AppearanceSettings";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import { FocusSettingsSection } from "./FocusSettings";
import { flagged } from "../flagged";
import { flagOn } from "../flags";
import { KEEP_ESCAPE } from "./KeybindingRow";
import { KeybindingsSettings } from "./KeybindingsSettings";
import { DictationSettingsSection } from "./DictationSettings";
import { AiSettingsSection } from "./AiSettings";
import { AppSection, BackupSection, StorageSection } from "./StorageSettings";
import { SettingsUpdateButton, type UpdateProps } from "../offline/OfflineUi";
import { loadLicenses } from "../platform/licenses";
import "../ui/settings.css";

// The web app's version, set by vite.config.ts from git
// (scripts/web-version.mjs). The desktop app has its own, in package.json.
declare const __WEB_VERSION__: string;
const webVersion =
  typeof __WEB_VERSION__ === "string" ? __WEB_VERSION__ : "dev";

export type SettingsSectionId =
  | "account"
  | "appearance"
  | "storage"
  | "keybindings"
  | "dictation"
  | "ai"
  | "about";
const SECTIONS: { id: SettingsSectionId; label: string; icon: ReactNode }[] = [
  // Appearance also holds fonts and text: everything about how Faden looks.
  { id: "appearance", label: "Appearance", icon: <Palette /> },
  // Where the writing is saved, storage, backups, offline use and install.
  { id: "storage", label: "Storage and backup", icon: <HardDrive /> },
  { id: "keybindings", label: "Keybindings", icon: <Keyboard /> },
  // Speaking into the page; its choices are kept on this device only.
  ...(flagOn("dictation")
    ? [{ id: "dictation" as const, label: "Dictation", icon: <Mic /> }]
    : []),
  // The writer's own AI provider, kept on this device only.
  { id: "ai", label: "AI", icon: <Sparkles /> },
  { id: "about", label: "About", icon: <Info /> },
];

/** The first one while somebody is signed in, where there are accounts. */
const ACCOUNT = {
  id: "account" as const,
  label: "Account",
  icon: <UserRound />,
};

const narrowQuery = () => window.matchMedia("(max-width: 639px)");
function subscribeNarrow(notify: () => void) {
  const media = narrowQuery();
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}
const isNarrow = () => narrowQuery().matches;
function useNarrow() {
  return useSyncExternalStore(subscribeNarrow, isNarrow);
}

// Color pickers and sliders fire many changes per second; the look follows
// at once while the workspace saves after a short pause.
const COMMIT_DELAY = 400;

function withAppearance(
  settings: Settings,
): Settings & { appearance: AppearanceSettings } {
  return {
    ...settings,
    appearance: settings.appearance ?? defaultAppearance(),
  };
}

export default function SettingsDialog({
  open,
  onOpenChange,
  settings,
  onChange,
  section: requested,
  docs,
  onKeepVersions,
  onRemoveOldVersions,
  onBackup,
  onRestore,
  listRestoreCopies,
  onDownloadRestoreCopy,
  onRestoreCopy,
  desktop,
  onCloseAutoFocus,
  flushRef,
  waitingRef,
  newVersion,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: Settings;
  /** Gets a function that applies this dialog's edit to current settings. */
  onChange: (apply: (settings: Settings) => Settings) => void;
  /** The section to open on; the first one when missing. */
  section?: SettingsSectionId;
  /** The files, with their versions, for the version history cleanup. */
  docs: WritingDoc[];
  /** Sets "Keep automatic versions" and removes older ones. */
  onKeepVersions: (days: number) => void;
  /** Removes automatic versions older than `days`, of one file or all. */
  onRemoveOldVersions: (days: number, docId?: string) => void;
  /** Gets the settings being edited, which may not be saved yet. */
  onBackup: (settings: Settings) => void;
  onRestore: () => void;
  /** Copies of the writing earlier restores replaced, newest first. */
  listRestoreCopies: () => Promise<RestoreCopyInfo[]>;
  onDownloadRestoreCopy: (copy: RestoreCopyInfo) => void;
  onRestoreCopy: (copy: RestoreCopyInfo) => void;
  desktop: boolean;
  onCloseAutoFocus?: (event: Event) => void;
  /** Lets the app save a held-back edit, e.g. before the desktop app closes. */
  flushRef?: { current: () => void };
  /** Lets the app ask whether an edit is held back, e.g. as the page goes. */
  waitingRef?: { current: () => boolean };
  /** Moving to a new version waiting to take over, offered in About. */
  newVersion?: UpdateProps;
}) {
  const [draft, setDraft] = useState(() => withAppearance(settings));
  // The same for as long as it is there: it brings hooks.
  const [accounts] = useState(flagged.accounts);
  const sections = accounts?.useAccountSection()
    ? [ACCOUNT, ...SECTIONS]
    : SECTIONS;
  // The first one of all is where Settings opens, unless asked for another.
  const first = () => requested ?? SECTIONS[0].id;
  const [chosen, setSection] = useState<SettingsSectionId>(first);
  // That of the account goes as the writer signs out.
  const section = sections.some(({ id }) => id === chosen)
    ? chosen
    : SECTIONS[0].id;
  // Each time it opens, Settings starts on the first section (or the one
  // asked for), at its top, not where it was left.
  useLayoutEffect(() => {
    if (!open) return;
    setSection(first());
    const scroller = document.querySelector("[data-settings-scroll]");
    if (scroller) scroller.scrollTop = 0;
  }, [open, requested]);
  // The section's tab in view: on a phone the tabs scroll along, and one
  // opened by name (AI, from a proofread with nothing set up) may be past
  // the edge.
  useEffect(() => {
    if (!open) return;
    // A frame later: the dialog's tabs are drawn by then.
    const frame = requestAnimationFrame(() =>
      document
        .querySelector('[aria-label="Settings sections"] [data-state="active"]')
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [open, section]);
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  // An edit waiting to be saved is marked on the page, so tests can wait
  // for the save instead of sleeping.
  const wait = (timer: ReturnType<typeof setTimeout> | null) => {
    pending.current = timer;
    document.documentElement.toggleAttribute("data-settings-waiting", !!timer);
  };
  const latest = useRef(draft);
  const commit = useRef(onChange);
  commit.current = onChange;
  const systemDark = useSystemDark();
  const narrow = useNarrow();
  const scheme = schemeFor(draft.appearance.mode, systemDark);

  // The settings the draft started from. The draft is that plus this
  // dialog's own edits, and only those edits are saved.
  const base = useRef(draft);
  const save = () => {
    const patch = settingsDiff(base.current, latest.current);
    base.current = latest.current;
    if (isEmptyPatch(patch)) return;
    const fallback = defaultAppearance();
    commit.current((s) => applySettingsPatch(s, patch, fallback));
  };
  const flush = () => {
    if (!pending.current) return;
    clearTimeout(pending.current);
    wait(null);
    save();
  };
  if (flushRef) flushRef.current = flush;
  if (waitingRef) waitingRef.current = () => pending.current !== null;
  // When settings change (this dialog's own save, a restored backup, the
  // custom CSS shortcut), the draft becomes the new settings plus any edit
  // still waiting to be saved. A restore saves waiting edits first.
  useEffect(() => {
    const next = withAppearance(settings);
    const waiting = settingsDiff(base.current, latest.current);
    base.current = next;
    const merged = withAppearance(
      applySettingsPatch(next, waiting, next.appearance),
    );
    latest.current = merged;
    setDraft(merged);
  }, [settings]);
  useEffect(() => {
    if (!open) flush();
  }, [open]);
  useEffect(() => {
    // Save a waiting edit before the page goes away. beforeunload runs before
    // the app's pagehide save; phones may only report the page hiding.
    const hidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    // Capture runs before the app's own beforeunload check, which then sees
    // the unsaved change.
    window.addEventListener("beforeunload", flush, { capture: true });
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("beforeunload", flush, { capture: true });
      document.removeEventListener("visibilitychange", hidden);
      flush();
    };
  }, []);
  useEffect(() => {
    applyAppearance(draft.appearance, draft.fontSize, scheme);
  }, [draft, scheme]);

  // Discrete choices save at once; continuous input (color pickers, sliders,
  // typing) saves after a pause.
  const update = (
    fn: (s: typeof draft) => typeof draft,
    continuous = false,
  ) => {
    const next = fn(latest.current);
    latest.current = next;
    setDraft(next);
    if (pending.current) clearTimeout(pending.current);
    wait(null);
    if (!continuous) {
      save();
      return;
    }
    wait(
      setTimeout(() => {
        wait(null);
        save();
      }, COMMIT_DELAY),
    );
  };
  // Undefined (not deleted), so the saved patch clears it.
  const updateKeybindings = (keybindings: Settings["keybindings"]) =>
    update((s) => ({ ...s, keybindings }));
  const updateAppearance = (
    fn: (a: AppearanceSettings) => AppearanceSettings,
    continuous = false,
  ) => update((s) => ({ ...s, appearance: fn(s.appearance) }), continuous);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        onCloseAutoFocus={onCloseAutoFocus}
        // Esc while recording a shortcut, or in a search with text, is theirs.
        onEscapeKeyDown={(event) => {
          const target = event.target;
          if (target instanceof Element && target.closest(`[${KEEP_ESCAPE}]`))
            event.preventDefault();
        }}
        className="settings-dialog flex h-[min(780px,calc(100dvh-2rem))] max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(980px,calc(100%-2rem))] max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:[--dialog-radius:0] max-sm:border-0 max-sm:data-[state=open]:zoom-in-100 max-sm:data-[state=closed]:zoom-out-100"
      >
        <Tabs
          value={section}
          onValueChange={(v) => {
            setSection(v as SettingsSectionId);
            // Each section opens at its top.
            const scroller = document.querySelector("[data-settings-scroll]");
            if (scroller) scroller.scrollTop = 0;
          }}
          orientation={narrow ? "horizontal" : "vertical"}
          className="min-h-0 min-w-0 flex-1 gap-0 sm:flex-row"
        >
          <div className="settings-nav flex shrink-0 flex-col border-b bg-sidebar text-sidebar-foreground sm:w-52 sm:border-r sm:border-b-0">
            <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-2 sm:pb-3">
              <DialogTitle className="text-base">Settings</DialogTitle>
              <DialogDescription className="sr-only">
                Appearance, fonts and writing, storage and backups, keyboard
                shortcuts, and AI proofreading.
              </DialogDescription>
              <DialogClose asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Close settings"
                  className="sm:hidden"
                >
                  <X />
                </Button>
              </DialogClose>
            </div>
            <TabsList
              aria-label="Settings sections"
              className="h-auto w-full justify-start gap-1 overflow-x-auto rounded-none bg-transparent px-2 pb-2 sm:flex-col sm:items-stretch sm:overflow-visible"
            >
              {sections.map((s) => (
                <TabsTrigger
                  key={s.id}
                  value={s.id}
                  className="flex-none justify-start gap-2 px-2.5 py-1.5 text-sidebar-foreground/80 hover:bg-sidebar-row-hover data-[state=active]:bg-sidebar-row-selected data-[state=active]:text-sidebar-foreground data-[state=active]:font-semibold data-[state=active]:shadow-[inset_0_-2px_0_var(--ring)] sm:data-[state=active]:shadow-[inset_3px_0_0_var(--ring)] forced-colors:data-[state=active]:outline-2 forced-colors:data-[state=active]:outline-solid forced-colors:data-[state=active]:outline-[Highlight]"
                >
                  {s.icon}
                  {s.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <DialogClose asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Close settings"
                className="absolute top-3 right-3 z-10 max-sm:hidden"
              >
                <X />
              </Button>
            </DialogClose>
            <div
              className="min-h-0 flex-1 overflow-y-auto"
              data-settings-scroll
            >
              <div className="mx-auto w-full max-w-3xl px-4 py-5 sm:px-8 sm:py-7">
                {accounts && (
                  <TabsContent value="account">
                    <accounts.AccountSettings />
                  </TabsContent>
                )}
                <TabsContent value="storage" className="grid grid-cols-1 gap-8">
                  <BackupSection
                    onBackup={() => onBackup(latest.current)}
                    onRestore={() => {
                      flush();
                      onRestore();
                    }}
                    listRestoreCopies={listRestoreCopies}
                    onDownloadRestoreCopy={onDownloadRestoreCopy}
                    onRestoreCopy={(copy) => {
                      flush();
                      onRestoreCopy(copy);
                    }}
                    desktop={desktop}
                  />
                  <StorageSection
                    desktop={desktop}
                    docs={docs}
                    keepDays={settings.keepVersionsDays}
                    onKeepVersions={(days) => {
                      flush();
                      onKeepVersions(days);
                    }}
                    onRemoveOldVersions={onRemoveOldVersions}
                    onBackup={() => onBackup(latest.current)}
                  />
                </TabsContent>
                <TabsContent value="appearance">
                  <AppearanceSettingsPanel
                    appearance={draft.appearance}
                    scheme={scheme}
                    update={updateAppearance}
                    active={open}
                    typography={
                      <>
                        <FontSettings
                          appearance={draft.appearance}
                          update={updateAppearance}
                        />
                        <WritingSettings settings={draft} update={update} />
                        <FocusSettingsSection
                          settings={draft}
                          update={update}
                        />
                        <LayoutSettings settings={draft} update={update} />
                      </>
                    }
                  />
                </TabsContent>
                <TabsContent value="keybindings">
                  <KeybindingsSettings
                    keybindings={draft.keybindings}
                    desktop={desktop}
                    onChange={updateKeybindings}
                  />
                </TabsContent>
                <TabsContent value="dictation">
                  <DictationSettingsSection
                    keybindings={draft.keybindings}
                    desktop={desktop}
                    onChange={updateKeybindings}
                  />
                </TabsContent>
                <TabsContent value="ai">
                  <AiSettingsSection />
                </TabsContent>
                <TabsContent value="about">
                  <AboutSettings desktop={desktop} newVersion={newVersion} />
                </TabsContent>
              </div>
            </div>
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

const PRESET_LABELS: Record<Exclude<FontPreset, "custom">, string> = {
  serif: "Serif",
  sans: "Sans serif",
  mono: "Monospace",
};

function FontField({
  id,
  title,
  description,
  choice,
  fallback,
  sample,
  onChange,
}: {
  id: string;
  title: string;
  description: string;
  choice: FontChoice;
  fallback: Exclude<FontPreset, "custom">;
  sample: string;
  onChange: (choice: FontChoice, continuous?: boolean) => void;
}) {
  return (
    <SettingsRow
      title={title}
      description={description}
      control={
        <Select
          value={choice.preset}
          onValueChange={(preset) =>
            onChange({ ...choice, preset: preset as FontPreset })
          }
        >
          <SelectTrigger
            size="sm"
            className="w-full md:w-40"
            aria-label={title}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(PRESET_LABELS) as (keyof typeof PRESET_LABELS)[]).map(
              (preset) => (
                <SelectItem key={preset} value={preset}>
                  {PRESET_LABELS[preset]}
                  {preset === fallback ? " (default)" : ""}
                </SelectItem>
              ),
            )}
            <SelectItem value="custom">Custom…</SelectItem>
          </SelectContent>
        </Select>
      }
    >
      {choice.preset === "custom" && (
        <div className="grid gap-1.5">
          <label htmlFor={id} className="text-xs text-muted-foreground">
            Font family, as installed on this device. Separate fallbacks with
            commas.
          </label>
          <Input
            id={id}
            value={choice.custom}
            placeholder={
              fallback === "mono"
                ? "JetBrains Mono"
                : "Iowan Old Style, Georgia"
            }
            className="h-8"
            maxLength={120}
            onChange={(e) =>
              onChange(
                { ...choice, custom: sanitizeFontFamily(e.target.value) },
                true,
              )
            }
          />
        </div>
      )}
      <p
        className="font-sample truncate rounded-md bg-muted px-3 py-2 text-[15px] text-foreground"
        style={{ fontFamily: fontStack(choice, fallback) }}
        aria-hidden
      >
        {sample}
      </p>
    </SettingsRow>
  );
}

function FontSettings({
  appearance,
  update,
}: {
  appearance: AppearanceSettings;
  update: (
    fn: (a: AppearanceSettings) => AppearanceSettings,
    continuous?: boolean,
  ) => void;
}) {
  const defaults = defaultAppearance();
  const changed =
    JSON.stringify([
      appearance.writingFont,
      appearance.interfaceFont,
      appearance.sourceFont,
    ]) !==
    JSON.stringify([
      defaults.writingFont,
      defaults.interfaceFont,
      defaults.sourceFont,
    ]);
  return (
    <SettingsSection
      title="Fonts"
      description="Custom fonts must be installed on this device. Unknown names fall back to the default."
      action={
        changed && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              update((a) => ({
                ...a,
                writingFont: defaults.writingFont,
                interfaceFont: defaults.interfaceFont,
                sourceFont: defaults.sourceFont,
              }))
            }
          >
            Reset fonts
          </Button>
        )
      }
    >
      <FontField
        id="writing-font-family"
        title="Writing font"
        description="Used for your documents in the visual editor."
        choice={appearance.writingFont}
        fallback="serif"
        sample="The quick brown fox jumps over the lazy dog."
        onChange={(writingFont, continuous) =>
          update((a) => ({ ...a, writingFont }), continuous)
        }
      />
      <FontField
        id="interface-font-family"
        title="Interface font"
        description="Menus, the file list and dialogs."
        choice={appearance.interfaceFont}
        fallback="sans"
        sample="Open Settings to change how Faden looks."
        onChange={(interfaceFont, continuous) =>
          update((a) => ({ ...a, interfaceFont }), continuous)
        }
      />
      <FontField
        id="source-font-family"
        title="Source view font"
        description="Used when editing the Markdown source."
        choice={appearance.sourceFont}
        fallback="mono"
        sample="## Heading  **bold**  [link](notes.md)"
        onChange={(sourceFont, continuous) =>
          update((a) => ({ ...a, sourceFont }), continuous)
        }
      />
    </SettingsSection>
  );
}

function SliderRow({
  title,
  description,
  value,
  range,
  format,
  onChange,
}: {
  title: string;
  description: string;
  value: number;
  range: { min: number; max: number; step: number; default: number };
  format: (value: number) => string;
  onChange: (value: number) => void;
}) {
  return (
    <SettingsRow
      title={title}
      description={description}
      control={
        <div className="flex items-center gap-3 md:w-64">
          <Slider
            min={range.min}
            max={range.max}
            step={range.step}
            value={[value]}
            thumbLabel={title}
            valueText={format(value)}
            onValueChange={([next]) => onChange(next)}
          />
          <output
            aria-hidden
            className="w-14 shrink-0 text-right text-xs tabular-nums text-muted-foreground"
          >
            {format(value)}
          </output>
        </div>
      }
    />
  );
}

function WritingSettings({
  settings,
  update,
}: {
  settings: Settings & { appearance: AppearanceSettings };
  update: (
    fn: (
      s: Settings & { appearance: AppearanceSettings },
    ) => Settings & { appearance: AppearanceSettings },
    continuous?: boolean,
  ) => void;
}) {
  const a = settings.appearance;
  const changed =
    settings.fontSize !== FONT_SIZE.default ||
    a.lineHeight !== LINE_HEIGHT.default ||
    a.lineWidth !== LINE_WIDTH.default;
  const setAppearance = (patch: Partial<AppearanceSettings>) =>
    update((s) => ({ ...s, appearance: { ...s.appearance, ...patch } }), true);
  return (
    <div className="grid grid-cols-1 gap-8">
      <SettingsSection
        title="Text"
        description="How your documents read in the visual editor."
        action={
          changed && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                update((s) => ({
                  ...s,
                  fontSize: FONT_SIZE.default,
                  appearance: {
                    ...s.appearance,
                    lineHeight: LINE_HEIGHT.default,
                    lineWidth: LINE_WIDTH.default,
                  },
                }))
              }
            >
              Reset text
            </Button>
          )
        }
      >
        <SliderRow
          title="Text size"
          description="Phones show text a little smaller."
          value={settings.fontSize}
          range={FONT_SIZE}
          format={(v) => `${v} px`}
          onChange={(fontSize) => update((s) => ({ ...s, fontSize }), true)}
        />
        <SliderRow
          title="Line height"
          description="Space between lines of a paragraph."
          value={a.lineHeight}
          range={LINE_HEIGHT}
          format={(v) => v.toFixed(2)}
          onChange={(lineHeight) =>
            setAppearance({ lineHeight: Math.round(lineHeight * 100) / 100 })
          }
        />
        <SliderRow
          title="Line width"
          description="The widest your text column grows on large screens."
          value={a.lineWidth}
          range={LINE_WIDTH}
          format={(v) => `${v} px`}
          onChange={(lineWidth) => setAppearance({ lineWidth })}
        />
        <div className="px-4 py-3.5">
          <p
            aria-label="Text preview"
            // The live --writing-size, so phones show their smaller size too.
            className="writing-preview rounded-md border bg-background px-4 py-3 text-foreground"
            style={{
              fontFamily: "var(--font-writing)",
              lineHeight: a.lineHeight,
              maxWidth: a.lineWidth,
            }}
          >
            The first draft is just you telling yourself the story. Write it
            plainly, then come back with fresh eyes and make every sentence earn
            its place on the page.
          </p>
        </div>
      </SettingsSection>
    </div>
  );
}

function LayoutSettings({
  settings,
  update,
}: {
  settings: Settings;
  update: (
    fn: (
      s: Settings & { appearance: AppearanceSettings },
    ) => Settings & { appearance: AppearanceSettings },
  ) => void;
}) {
  return (
    <SettingsSection title="Layout">
      <SettingsRow
        title="Open to the file list on phones"
        htmlFor="open-to-library"
        description="On narrow screens, start with your files instead of the last document."
        control={
          <Switch
            id="open-to-library"
            checked={settings.openToLibrary}
            onCheckedChange={(openToLibrary) =>
              update((s) => ({ ...s, openToLibrary }))
            }
          />
        }
      />
    </SettingsSection>
  );
}

function AboutSettings({
  desktop,
  newVersion,
}: {
  desktop: boolean;
  newVersion?: UpdateProps;
}) {
  return (
    <div className="grid grid-cols-1 gap-8">
      <SettingsSection title="About Faden">
        <SettingsRow
          title="Faden"
          description="A simple editor for writers."
          control={
            <div className="flex flex-col items-start gap-2 md:items-end">
              {/* While a new version waits, Update sits above the number. */}
              {!desktop && newVersion && (
                <SettingsUpdateButton {...newVersion} />
              )}
              <span className="settings-value text-xs tabular-nums text-muted-foreground">
                Version {desktop ? desktopVersion : webVersion}
              </span>
              {/* Under the number, with no dot. */}
              {desktop && (
                <span className="settings-value text-xs text-muted-foreground">
                  Desktop
                </span>
              )}
            </div>
          }
        />
      </SettingsSection>
      {!desktop && <AppSection />}
      {/* The source code, licenses and privacy and legal notice as plain
          links under a line. */}
      <AboutLinks />
    </div>
  );
}

/** Faden's source code. */
const SOURCE_CODE = "https://github.com/maxim-kich/faden";

/** Where the licenses are online, for when they can't be loaded here. */
const LICENSES_ONLINE =
  "https://github.com/maxim-kich/faden/blob/main/THIRD_PARTY_NOTICES.md";

/** Who provides Faden (Impressum) and what it does with personal data. */
const PRIVACY_AND_LEGAL =
  "https://github.com/maxim-kich/faden/blob/main/PRIVACY.md";

/**
 * Faden's license and the third-party notices (src/platform/licenses.ts).
 * Shown here rather than opened as a page: the offline worker answers every
 * page address with the app, and the desktop app opens no second window.
 * They load on each Show until they have loaded once in this window.
 */
function useLicenses(open: boolean) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || text !== null) return;
    let current = true;
    setFailed(false);
    loadLicenses().then((body) => {
      if (!current) return;
      if (body === null) setFailed(true);
      else setText(body);
    });
    return () => {
      current = false;
    };
  }, [open, text]);
  return failed
    ? `The licenses couldn’t be loaded here. You can read them online: ${LICENSES_ONLINE}`
    : (text ?? "Loading…");
}

/** The licenses, shown in a box under what opened them. */
function LicensesText({ id, text }: { id: string; text: string }) {
  return (
    <pre
      id={id}
      role="region"
      tabIndex={0}
      aria-label="Licenses"
      className="max-h-80 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]"
    >
      {text}
    </pre>
  );
}

function AboutLinks() {
  const [open, setOpen] = useState(false);
  const text = useLicenses(open);
  const id = useId();
  const heading = useId();
  return (
    <section
      aria-labelledby={heading}
      className="about-links grid gap-3 border-t pt-4"
    >
      <h3 id={heading} className="text-[14px] font-semibold text-foreground">
        Links
      </h3>
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-[13px]">
        {/* A new tab on the web; the desktop app hands the address to the
            system browser (setWindowOpenHandler in desktop/main.js). */}
        <a
          href={SOURCE_CODE}
          target="_blank"
          rel="noopener noreferrer"
          className="text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
        >
          Source code
        </a>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((was) => !was)}
          className="cursor-pointer text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
        >
          Licenses
        </button>
        <a
          href={PRIVACY_AND_LEGAL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
        >
          Privacy and legal notice
        </a>
      </div>
      {open && <LicensesText id={id} text={text} />}
    </section>
  );
}
