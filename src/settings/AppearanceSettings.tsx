import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  Check,
  ChevronRight,
  Download,
  Monitor,
  Moon,
  Palette as PaletteIcon,
  RotateCcw,
  Sun,
  TriangleAlert,
  Upload,
} from "lucide-react";
import {
  BUILT_IN_THEMES,
  COLOR_ROLES,
  CSS_MAX_LENGTH,
  CUSTOM_THEME_ID,
  ROLE_LABELS,
  contrastReport,
  customThemeFrom,
  defaultAppearance,
  derivePalette,
  exportTheme,
  parseThemeFile,
  themeById,
  variantPalette,
  type AppearanceMode,
  type AppearanceSettings,
  type ColorRole,
  type ImportedTheme,
  type Palette,
  type Scheme,
  type ThemeDefinition,
  type ThemeVariant,
} from "../appearance";
import { normalizeHex } from "../color";
import { download } from "../platform/download";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { cn } from "@/lib/utils";
import { flagOn } from "../flags";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

/** Whether a custom theme differs from an untouched copy of a built-in. */
function isWorkedOn(custom: ThemeDefinition): boolean {
  const { label: _b, ...current } = custom;
  return !BUILT_IN_THEMES.some((t) => {
    const { label: _a, ...copy } = customThemeFrom(t);
    return JSON.stringify(copy) === JSON.stringify(current);
  });
}

/** Moves focus once React has rendered the element, e.g. after a prompt. */
function focusSoon(selector: string) {
  requestAnimationFrame(() =>
    document
      .querySelector<HTMLElement>(`.settings-dialog ${selector}`)
      ?.focus(),
  );
}

type Update = (
  fn: (a: AppearanceSettings) => AppearanceSettings,
  /** Saves after a pause, for color pickers and typing. */
  continuous?: boolean,
) => void;

const MODES: { value: AppearanceMode; label: string; icon: ReactNode }[] = [
  { value: "system", label: "System", icon: <Monitor size={14} /> },
  { value: "light", label: "Light", icon: <Sun size={14} /> },
  { value: "dark", label: "Dark", icon: <Moon size={14} /> },
];

/** A miniature of the app drawn in a palette's colors. */
export function ThemePreview({
  palette,
  className,
}: {
  palette: Palette;
  className?: string;
}) {
  const bar = (color: string, width: string, opacity = 1) => (
    <span
      className="block h-1.5 rounded-full"
      style={{ background: color, width, opacity }}
    />
  );
  return (
    <div
      aria-hidden
      className={cn(
        "theme-preview flex h-16 overflow-hidden rounded-md border",
        className,
      )}
      style={{ background: palette.canvas, borderColor: palette.border }}
    >
      <div
        className="grid w-[30%] content-start gap-1.5 p-1.5"
        style={{
          background: palette.sidebar,
          borderRight: `1px solid ${palette.border}`,
        }}
      >
        <span
          className="block h-2.5 rounded-sm"
          style={{ background: palette.sidebarRowSelected }}
        />
        {bar(palette.sidebarForeground, "80%", 0.45)}
        {bar(palette.sidebarForeground, "60%", 0.45)}
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-2">
        {bar(palette.text, "55%")}
        {bar(palette.textMuted, "95%")}
        {bar(palette.textMuted, "80%")}
        <span className="mt-auto flex items-center gap-1">
          <span
            className="block size-2.5 rounded-full"
            style={{ background: palette.accent }}
          />
          {bar(palette.link, "35%")}
        </span>
      </div>
    </div>
  );
}

/** Radio tiles: native radios keep arrow-key selection and form semantics. */
function RadioTile({
  name,
  checked,
  onSelect,
  label,
  children,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  label: ReactNode;
  children: ReactNode;
}) {
  return (
    <label
      className={cn(
        "settings-tile relative grid cursor-pointer gap-2 rounded-lg border bg-background p-2 text-sm transition-colors hover:bg-accent/60",
        // A solid ring: the half-opacity shadcn ring fades on light canvases.
        "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring",
        // The focus color always reads at 3:1 on the page; the accent may not.
        checked &&
          "border-ring ring-1 ring-ring forced-colors:outline-3 forced-colors:outline-offset-1 forced-colors:outline-solid forced-colors:outline-[Highlight]",
      )}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={onSelect}
        // Covers the tile so a click anywhere selects it.
        className="absolute inset-0 z-10 m-0 cursor-pointer appearance-none rounded-lg opacity-0"
      />
      {children}
      <span className="flex min-w-0 items-center gap-1.5 font-medium [&>svg]:shrink-0">
        {label}
        {checked && (
          <Check
            size={14}
            className="ml-auto shrink-0 text-ring max-[400px]:hidden sm:max-md:hidden forced-colors:inline"
            aria-hidden
          />
        )}
      </span>
    </label>
  );
}

function ColorField({
  label,
  value,
  onChange,
  onReset,
  hideLabel = false,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
  onReset?: () => void;
  hideLabel?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState(value);
  const field = useRef<HTMLInputElement>(null);
  // While typing, the field keeps what was typed even when the color it
  // applied comes back normalized (#b37 applies #bb3377).
  useEffect(() => {
    if (document.activeElement !== field.current) setText(value);
  }, [value]);
  const valid = normalizeHex(text) !== null;
  return (
    <div className="flex items-center gap-2">
      {!hideLabel && (
        <label
          htmlFor={id}
          className="field-label min-w-0 flex-1 truncate text-xs"
        >
          {label}
        </label>
      )}
      <input
        type="color"
        aria-label={`Pick ${label} color`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 w-9 shrink-0 cursor-pointer rounded-md border bg-transparent p-0.5"
      />
      <Input
        id={id}
        aria-label={hideLabel ? `${label} hex value` : undefined}
        aria-invalid={!valid}
        value={text}
        spellCheck={false}
        maxLength={7}
        className="h-8 w-[5.5rem] font-mono text-xs md:text-xs"
        ref={field}
        onChange={(e) => {
          setText(e.target.value);
          // Three or six digits apply as they are typed.
          const typed = e.target.value.trim();
          if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(typed)) {
            const hex = normalizeHex(typed)!;
            if (hex !== value) onChange(hex);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") setText(value);
        }}
        onBlur={() => setText(value)}
      />
      {onReset ? (
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          aria-label={`Reset ${label}`}
          title={`Reset ${label}`}
          onClick={onReset}
        >
          <RotateCcw />
        </Button>
      ) : (
        <span className="size-8 shrink-0" aria-hidden />
      )}
    </div>
  );
}

function ContrastSummary({ palette }: { palette: Palette }) {
  const checks = contrastReport(palette);
  const failing = checks.filter((c) => !c.pass);
  return (
    <div className="grid gap-2 text-xs">
      {failing.length ? (
        <Alert className="border-destructive/40 py-2 text-destructive">
          <TriangleAlert />
          <AlertDescription className="text-destructive">
            <p className="font-medium">
              {failing.length === 1
                ? "One color pair is hard to read"
                : `${failing.length} color pairs are hard to read`}
            </p>
            <ul className="mt-1 grid gap-0.5">
              {failing.map((c) => (
                <li key={c.label}>
                  {c.label}: {c.ratio.toFixed(1)}:1, needs {c.minimum}:1
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : (
        <p className="flex items-center gap-1.5 text-muted-foreground">
          <Check size={14} className="text-ring" aria-hidden />
          All {checks.length} checks pass: text meets WCAG AA, and controls and
          highlights stand out.
        </p>
      )}
    </div>
  );
}

function VariantEditor({
  scheme,
  variant,
  onChange,
}: {
  scheme: Scheme;
  variant: ThemeVariant;
  onChange: (variant: ThemeVariant) => void;
}) {
  const derived = derivePalette(variant.canvas, variant.accent);
  const palette = { ...derived.palette, ...variant.colors };
  const overrides = variant.colors ?? {};
  const count = Object.keys(overrides).length;
  // Fine-tuned colors stay as set; the contrast check flags any that no
  // longer suit the new base.
  const setBase = (key: "canvas" | "accent", hex: string) =>
    onChange({ ...variant, [key]: hex });
  const setRole = (role: ColorRole, hex: string | null) => {
    const colors = { ...overrides };
    if (hex === null || hex === derived.palette[role]) delete colors[role];
    else colors[role] = hex;
    onChange({ ...variant, colors });
  };
  const word = scheme === "light" ? "light" : "dark";
  return (
    <div className="grid gap-4 pt-2">
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto]">
        <div className="grid gap-2">
          <ColorField
            label={`Canvas (${word})`}
            value={variant.canvas}
            onChange={(hex) => setBase("canvas", hex)}
          />
          <ColorField
            label={`Accent (${word})`}
            value={variant.accent}
            onChange={(hex) => setBase("accent", hex)}
          />
          {derived.canvasAdjusted && (
            <p className="text-xs text-muted-foreground">
              This canvas is between light and dark, so Faden uses{" "}
              <span className="font-mono">{derived.palette.canvas}</span> to
              keep text readable.
            </p>
          )}
          {count > 0 && (
            <p className="text-xs text-muted-foreground">
              {count === 1 ? "One color is" : `${count} colors are`} fine-tuned
              and won't follow the canvas and accent.{" "}
              <button
                type="button"
                className="underline underline-offset-2 hover:text-foreground"
                onClick={() => onChange({ ...variant, colors: {} })}
              >
                Clear fine-tuning
              </button>
            </p>
          )}
        </div>
        <ThemePreview palette={palette} className="h-24 lg:w-44" />
      </div>
      <ContrastSummary palette={palette} />
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="group -ml-2 w-fit text-muted-foreground"
          >
            <ChevronRight className="transition-transform group-data-[state=open]:rotate-90" />
            Fine-tune individual colors
            {count > 0 && ` (${count} changed)`}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="grid gap-2 pt-2">
          <p className="text-xs text-muted-foreground">
            Each color starts from the canvas and accent. Changing one here
            overrides it for {word} mode.
          </p>
          <div className="grid gap-x-6 gap-y-2 lg:grid-cols-2">
            {COLOR_ROLES.filter((r) => r !== "canvas" && r !== "accent").map(
              (role) => (
                <ColorField
                  key={role}
                  label={ROLE_LABELS[role]}
                  value={palette[role]}
                  onChange={(hex) => setRole(role, hex)}
                  onReset={
                    overrides[role] ? () => setRole(role, null) : undefined
                  }
                />
              ),
            )}
          </div>
          {count > 0 && (
            <Button
              variant="outline"
              size="sm"
              className="w-fit"
              onClick={() => onChange({ ...variant, colors: {} })}
            >
              Clear fine-tuning
            </Button>
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

function CustomThemeEditor({
  theme,
  scheme,
  update,
  changed,
}: {
  theme: ThemeDefinition;
  scheme: Scheme;
  update: Update;
  /** Whether the custom theme differs from the default one. */
  changed: boolean;
}) {
  const [pendingStart, setPendingStart] = useState<ThemeDefinition | null>(
    null,
  );
  // The select returns focus to itself on close; the prompt should get it.
  const focusPrompt = useRef(false);
  const startFrom = (source: ThemeDefinition) => {
    setPendingStart(null);
    setCustom((t) => ({ ...customThemeFrom(source), label: t.label }));
    focusSoon("[data-start-from]");
  };
  const [tab, setTab] = useState<Scheme>(scheme);
  useEffect(() => setTab(scheme), [scheme]);
  const setCustom = (
    fn: (t: ThemeDefinition) => ThemeDefinition,
    continuous = false,
  ) => update((a) => ({ ...a, custom: fn(a.custom) }), continuous);
  return (
    <SettingsSection
      title="Custom theme"
      description="Pick a canvas and an accent; Faden derives the rest and checks that text stays readable."
    >
      <SettingsRow
        title="Name"
        htmlFor="custom-theme-name"
        control={
          <Input
            id="custom-theme-name"
            value={theme.label}
            maxLength={40}
            className="h-8 md:w-56"
            onChange={(e) =>
              setCustom((t) => ({ ...t, label: e.target.value }), true)
            }
            onBlur={(e) => {
              if (!e.target.value.trim())
                setCustom((t) => ({ ...t, label: "Custom" }));
            }}
          />
        }
      />
      <SettingsRow
        title="Start from"
        description="Start again from a built-in theme’s canvas and accent."
        control={
          <Select
            value=""
            onValueChange={(id) => {
              const source = BUILT_IN_THEMES.find((t) => t.id === id);
              if (!source) return;
              if (changed) {
                focusPrompt.current = true;
                setPendingStart(source);
              } else startFrom(source);
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full md:w-44"
              aria-label="Copy colors from"
              data-start-from
            >
              <SelectValue
                placeholder={
                  flagOn("stone") ? "Copy colors from" : "Copy colors from…"
                }
              />
            </SelectTrigger>
            <SelectContent
              onCloseAutoFocus={(event) => {
                if (!focusPrompt.current) return;
                focusPrompt.current = false;
                event.preventDefault();
                focusSoon("[data-start-cancel]");
              }}
            >
              {BUILT_IN_THEMES.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      {pendingStart && (
        <SettingsRow
          title={`Start from ${pendingStart.label}?`}
          description={`This replaces the colors of “${theme.label}” in light and dark mode.`}
          control={
            <div className="flex gap-2">
              <Button
                size="sm"
                data-start-replace
                data-confirm
                onClick={() => startFrom(pendingStart)}
              >
                Replace
              </Button>
              <Button
                data-start-cancel
                variant="ghost"
                size="sm"
                onClick={() => {
                  setPendingStart(null);
                  focusSoon("[data-start-from]");
                }}
              >
                Cancel
              </Button>
            </div>
          }
        />
      )}
      <div className="px-4 py-3.5">
        <Tabs value={tab} onValueChange={(v) => setTab(v as Scheme)}>
          <TabsList aria-label="Colors for">
            <TabsTrigger value="light">
              <Sun /> Light colors
            </TabsTrigger>
            <TabsTrigger value="dark">
              <Moon /> Dark colors
            </TabsTrigger>
          </TabsList>
          {(["light", "dark"] as const).map((s) => (
            <TabsContent key={s} value={s}>
              <VariantEditor
                scheme={s}
                variant={theme[s]}
                onChange={(variant) =>
                  setCustom((t) => ({ ...t, [s]: variant }), true)
                }
              />
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </SettingsSection>
  );
}

export function AppearanceSettingsPanel({
  appearance,
  scheme,
  update,
  active: shown = true,
  typography,
}: {
  appearance: AppearanceSettings;
  scheme: Scheme;
  update: Update;
  /** Fonts and text settings, shown between the theme and custom CSS. */
  typography?: ReactNode;
  /** False while Settings closes; pending imports are dropped then. */
  active?: boolean;
}) {
  const modeName = useId();
  const themeName = useId();
  const importInput = useRef<HTMLInputElement>(null);
  const [pendingImport, setPendingImport] = useState<ImportedTheme | null>(
    null,
  );
  const [message, setMessage] = useState<{
    text: string;
    error?: boolean;
  } | null>(null);
  const [confirmCustomize, setConfirmCustomize] = useState(false);
  // A custom theme someone has worked on is only replaced after asking.
  // An untouched copy of a built-in theme doesn't count, whatever its name.
  const customChanged = isWorkedOn(appearance.custom);
  // The latest settings, for decisions made after an async file read.
  const latestAppearance = useRef(appearance);
  latestAppearance.current = appearance;
  // Each import gets a number. A read that finishes after a newer import
  // started, or after this panel closed (another section, or Settings
  // closing), is dropped rather than applied to whatever is there now.
  const importRun = useRef(0);
  useEffect(() => {
    if (!shown) importRun.current++;
  }, [shown]);
  useEffect(
    () => () => {
      importRun.current++;
    },
    [],
  );
  const [confirmReset, setConfirmReset] = useState(false);
  const active = themeById(appearance.theme, appearance.custom);
  const isCustom = appearance.theme === CUSTOM_THEME_ID;
  const applyImport = (imported: ImportedTheme, withCss: boolean) => {
    update((a) => ({
      ...a,
      theme: CUSTOM_THEME_ID,
      custom: imported.theme,
      ...(withCss ? { css: imported.css, cssEnabled: true } : {}),
    }));
    setPendingImport(null);
    focusSoon("[data-import]");
    setMessage({
      text: `Imported “${imported.theme.label}” as your custom theme.`,
    });
  };
  const themes: ThemeDefinition[] = [...BUILT_IN_THEMES, appearance.custom];
  const customize = () => {
    setConfirmCustomize(false);
    focusSoon("#custom-theme-name");
    update((a) => ({
      ...a,
      theme: CUSTOM_THEME_ID,
      custom: customThemeFrom(active, `${active.label} custom`),
    }));
  };
  return (
    <div className="grid grid-cols-1 gap-8">
      <SettingsSection
        title="Appearance"
        description="Choose light, dark, or follow your system."
      >
        <fieldset className="px-4 py-3.5">
          <legend className="sr-only">Appearance mode</legend>
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            {MODES.map((mode) => (
              <RadioTile
                key={mode.value}
                name={modeName}
                checked={appearance.mode === mode.value}
                onSelect={() => update((a) => ({ ...a, mode: mode.value }))}
                label={
                  <>
                    <span className="contents max-[400px]:hidden sm:max-md:hidden">
                      {mode.icon}
                    </span>
                    <span className="truncate">{mode.label}</span>
                  </>
                }
              >
                {mode.value === "system" ? (
                  <div className="relative h-16" aria-hidden>
                    <ThemePreview
                      palette={variantPalette(active.light)}
                      className="absolute inset-0 [clip-path:polygon(0_0,100%_0,0_100%)]"
                    />
                    <ThemePreview
                      palette={variantPalette(active.dark)}
                      className="absolute inset-0 [clip-path:polygon(100%_0,100%_100%,0_100%)]"
                    />
                  </div>
                ) : (
                  <ThemePreview palette={variantPalette(active[mode.value])} />
                )}
              </RadioTile>
            ))}
          </div>
        </fieldset>
      </SettingsSection>

      <SettingsSection
        title="Theme"
        description={`Previews show ${scheme} mode.`}
        action={
          <div className="flex gap-1">
            <Button
              variant="ghost"
              size="sm"
              data-import
              onClick={() => importInput.current?.click()}
            >
              <Upload /> {flagOn("stone") ? "Import" : "Import…"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                download(
                  `${active.label.replace(/[^\w -]+/g, "").trim() || "theme"}.faden-theme.json`,
                  exportTheme(active, appearance.css),
                  "application/json",
                )
              }
            >
              <Download /> Export
            </Button>
          </div>
        }
      >
        <input
          ref={importInput}
          type="file"
          hidden
          accept=".json,application/json"
          aria-label="Import theme file"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            const run = ++importRun.current;
            setPendingImport(null);
            setMessage(null);
            try {
              if (file.size > 200_000)
                throw new Error("This file is too large for a theme.");
              const imported = parseThemeFile(await file.text());
              if (run !== importRun.current) return;
              if (
                imported.css.trim() ||
                isWorkedOn(latestAppearance.current.custom)
              )
                setPendingImport(imported);
              else applyImport(imported, false);
            } catch (err) {
              if (run !== importRun.current) return;
              setMessage({
                text: `Couldn't import the theme. ${(err as Error).message}`,
                error: true,
              });
            }
          }}
        />
        <fieldset className="px-4 py-3.5">
          <legend className="sr-only">Theme</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4">
            {themes.map((theme) => (
              <RadioTile
                key={theme.id}
                name={themeName}
                checked={appearance.theme === theme.id}
                onSelect={() => update((a) => ({ ...a, theme: theme.id }))}
                label={
                  <span className="relative truncate">
                    {/* relative: keeps the sr-only suffix inside the truncated
                        label, so a long name can't widen Settings. */}
                    {theme.id === CUSTOM_THEME_ID ? (
                      <>
                        <PaletteIcon
                          size={13}
                          className="mr-1 inline align-[-2px]"
                          aria-hidden
                        />
                        {theme.label}
                        <span className="sr-only"> (custom theme)</span>
                      </>
                    ) : (
                      theme.label
                    )}
                  </span>
                }
              >
                <ThemePreview palette={variantPalette(theme[scheme])} />
              </RadioTile>
            ))}
          </div>
        </fieldset>
        {/* Always mounted so screen readers announce what appears in it. */}
        <div role="status">
          {message && !pendingImport && (
            <p
              className={cn(
                "px-4 py-3.5 text-xs [overflow-wrap:anywhere]",
                message.error ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {message.text}
            </p>
          )}
        </div>
        {pendingImport && (
          <div
            className="grid grid-cols-1 gap-2 px-4 py-3.5"
            role="alertdialog"
            aria-label={`Import “${pendingImport.theme.label}”`}
            aria-describedby="import-prompt-text"
          >
            <Alert>
              <TriangleAlert />
              <AlertDescription className="grid min-w-0 grid-cols-1 gap-2">
                <div
                  id="import-prompt-text"
                  className="grid min-w-0 grid-cols-1 gap-2 [overflow-wrap:anywhere]"
                >
                  {customChanged && (
                    <p>
                      Importing “{pendingImport.theme.label}” replaces your
                      custom theme “{appearance.custom.label}”.{" "}
                      <button
                        type="button"
                        className="underline underline-offset-2"
                        onClick={() =>
                          download(
                            `${appearance.custom.label.replace(/[^\w -]+/g, "").trim() || "theme"}.faden-theme.json`,
                            exportTheme(appearance.custom, appearance.css),
                            "application/json",
                          )
                        }
                      >
                        Export “{appearance.custom.label}”
                      </button>{" "}
                      first to keep a copy.
                    </p>
                  )}
                  {pendingImport.css.trim() && (
                    <>
                      <p>
                        “{pendingImport.theme.label}” includes custom CSS.
                        Custom CSS can change anything on the page and load
                        files from the internet, so only apply it if you trust
                        where the file came from.
                      </p>
                      {appearance.css.trim() && (
                        <p>
                          Importing the CSS replaces your current custom CSS.{" "}
                          <button
                            type="button"
                            className="underline underline-offset-2"
                            onClick={() =>
                              download("custom.css", appearance.css, "text/css")
                            }
                          >
                            Download your current CSS
                          </button>{" "}
                          first to keep a copy.
                        </p>
                      )}
                      <pre className="max-h-32 min-w-0 overflow-auto rounded-md bg-muted p-2 font-mono text-[11px] whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {pendingImport.css}
                      </pre>
                    </>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    data-confirm
                    onClick={() => applyImport(pendingImport, false)}
                  >
                    {pendingImport.css.trim()
                      ? "Import colors only"
                      : "Replace custom theme"}
                  </Button>
                  {pendingImport.css.trim() && (
                    <Button
                      size="sm"
                      variant="outline"
                      data-confirm
                      onClick={() => applyImport(pendingImport, true)}
                    >
                      Import colors and CSS
                    </Button>
                  )}
                  <Button
                    autoFocus
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setPendingImport(null);
                      focusSoon("[data-import]");
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          </div>
        )}
        {!isCustom && (
          <SettingsRow
            title={`Customize ${active.label}`}
            description={
              confirmCustomize
                ? `This replaces your custom theme “${appearance.custom.label}”.`
                : "Start a custom theme from this theme’s canvas and accent."
            }
            control={
              confirmCustomize ? (
                <div className="flex gap-2">
                  <Button size="sm" data-confirm onClick={customize}>
                    Replace
                  </Button>
                  <Button
                    autoFocus
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setConfirmCustomize(false);
                      focusSoon("[data-customize]");
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  data-customize
                  onClick={() =>
                    customChanged ? setConfirmCustomize(true) : customize()
                  }
                >
                  <PaletteIcon /> Customize
                </Button>
              )
            }
          />
        )}
      </SettingsSection>

      {isCustom && (
        <CustomThemeEditor
          theme={appearance.custom}
          scheme={scheme}
          update={update}
          changed={customChanged}
        />
      )}

      {typography}

      <SettingsSection
        title="Custom CSS"
        description="Applied after Faden's own styles, with any theme. It is saved with your workspace and backups."
      >
        <SettingsRow
          title="Apply custom CSS"
          htmlFor="custom-css-enabled"
          description={
            appearance.cssEnabled
              ? "Turn off to see Faden without your styles."
              : "Off. CSS restored from a backup stays off until you turn it on."
          }
          control={
            <Switch
              id="custom-css-enabled"
              checked={appearance.cssEnabled}
              onCheckedChange={(cssEnabled) =>
                update((a) => ({ ...a, cssEnabled }))
              }
            />
          }
        />
        <SettingsRow
          title="Styles"
          htmlFor="custom-css"
          stack
          description={
            <>
              Theme colors are variables such as{" "}
              <code className="font-mono">--background</code>,{" "}
              <code className="font-mono">--foreground</code>,{" "}
              <code className="font-mono">--primary</code> and{" "}
              <code className="font-mono">--font-writing</code>.
            </>
          }
        >
          <Textarea
            id="custom-css"
            value={appearance.css}
            maxLength={CSS_MAX_LENGTH}
            spellCheck={false}
            rows={6}
            placeholder={".writing-editor {\n  letter-spacing: 0;\n}"}
            className="max-h-80 min-h-28 font-mono text-xs md:text-xs"
            onChange={(e) =>
              update((a) => ({ ...a, css: e.target.value }), true)
            }
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Reset">
        <SettingsRow
          title="Reset colors and custom CSS"
          description={`Returns to the ${BUILT_IN_THEMES[0].label} theme in light mode, and removes your custom theme and CSS. Fonts and text have their own reset buttons above.`}
          control={
            confirmReset ? (
              <div className="flex gap-2">
                <Button
                  variant="destructive"
                  size="sm"
                  data-confirm
                  onClick={() => {
                    const defaults = defaultAppearance();
                    update((a) => ({
                      ...a,
                      mode: defaults.mode,
                      theme: defaults.theme,
                      custom: defaults.custom,
                      css: defaults.css,
                      cssEnabled: defaults.cssEnabled,
                    }));
                    setConfirmReset(false);
                    setMessage(null);
                    focusSoon("[data-reset]");
                  }}
                >
                  Reset
                </Button>
                <Button
                  autoFocus
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setConfirmReset(false);
                    focusSoon("[data-reset]");
                  }}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <Button
                variant="outline"
                size="sm"
                data-reset
                onClick={() => setConfirmReset(true)}
              >
                <RotateCcw /> {flagOn("stone") ? "Reset" : "Reset…"}
              </Button>
            )
          }
        />
      </SettingsSection>
    </div>
  );
}
