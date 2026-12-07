// Settings → AI: which service proofreads (OpenRouter, or another service
// that speaks the OpenAI API, elsewhere or on this computer), its key and
// model, and whether the AI's edits wait for the writer. All of it is kept
// on this device only (src/platform/ai.ts), never in the writing's
// settings, so it is saved here at once and not through the dialog's
// draft. Each service keeps its own key and model, so switching back and
// forth loses neither. The longer explanations are in docs/user/ai.md.
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Check, ChevronsUpDown, Eye, EyeOff } from "lucide-react";
import {
  AiError,
  DEFAULT_AI_MODEL,
  aiErrorText,
  type AiEdits,
  type AiModel,
  type AiService,
} from "../core/ai";
import { aiAddress } from "../core/aiAddress";
import {
  AiSaveError,
  aiModels,
  aiProvider,
  aiState,
  saveAiConnection,
  saveAiKey,
  saveAiSettings,
  subscribeAi,
} from "../platform/ai";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

/** The user guide's page, for all that isn't said here. */
export const AI_GUIDE =
  "https://github.com/maxim-kich/faden/blob/main/docs/user/ai.md";

const SERVICES: { value: AiService; label: string; detail: string }[] = [
  { value: "openrouter", label: "OpenRouter", detail: "One key, many models" },
  {
    value: "custom",
    label: "Other service",
    detail: "OpenAI-compatible, or on this computer",
  },
];

const EDITS: { value: AiEdits; label: string; help: string }[] = [
  { value: "approve", label: "Approve", help: "You accept each edit." },
  { value: "auto", label: "Auto", help: "Edits are made at once." },
];

/** Small, fast and cheap OpenRouter models that follow a reply's shape:
 *  first in the list, when OpenRouter still offers them. */
const RECOMMENDED = [
  DEFAULT_AI_MODEL,
  "openai/gpt-5.4-mini",
  "google/gemini-3.1-flash-lite",
  "mistralai/mistral-small-2603",
  "openai/gpt-5.4-nano",
];

type Connect =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "ok"; creditLeft: number | null }
  | { state: "failed"; message: string };

// What Connect found, while the page is open, for what was connected: so
// Settings opened again says so without asking again.
const found = new Map<string, Connect>();
const setupOf = (service: AiService) => {
  const { key, customKey, connection } = aiState();
  return service === "openrouter"
    ? `openrouter\n${key ?? ""}`
    : `custom\n${connection.address}\n${customKey ?? ""}`;
};

const dollars = (amount: number) =>
  new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
  }).format(amount);

const messageOf = (e: unknown, name: string) =>
  e instanceof AiError ? e.message : aiErrorText("other", name);

export function AiSettingsSection() {
  const state = useSyncExternalStore(subscribeAi, aiState);
  const { key, customKey, settings, connection, unsaved } = state;
  const service = connection.use;
  const id = useId();
  const where = aiAddress(connection.address);
  const name =
    service === "openrouter"
      ? "OpenRouter"
      : where.ok
        ? where.host
        : "the service";

  // A refused save is shown from `unsaved`, for as long as it is true.
  const saving = (save: () => void) => {
    try {
      save();
    } catch (e) {
      if (!(e instanceof AiSaveError)) throw e;
    }
  };

  // Connect: for OpenRouter, whether it takes the key and what it may still
  // spend; for another service, whether its list of models answers.
  const [connect, setConnect] = useState<Record<AiService, Connect>>(() => ({
    openrouter: found.get(setupOf("openrouter")) ?? { state: "idle" },
    custom: found.get(setupOf("custom")) ?? { state: "idle" },
  }));
  const connecting = useRef<Partial<Record<AiService, AbortController>>>({});
  const stop = (which: AiService) => {
    connecting.current[which]?.abort();
    delete connecting.current[which];
  };
  useEffect(
    () => () => {
      stop("openrouter");
      stop("custom");
    },
    [],
  );
  const show = (which: AiService, value: Connect) =>
    setConnect((all) => ({ ...all, [which]: value }));
  const doConnect = async (which: AiService) => {
    stop(which);
    const controller = new AbortController();
    connecting.current[which] = controller;
    const setup = setupOf(which);
    // A key Connect itself just saved is this setup, not a change that
    // ends the check.
    before.current = { ...before.current, [which]: setup };
    show(which, { state: "checking" });
    let result: Connect;
    try {
      if (which === "openrouter") {
        const { creditLeft } = await aiProvider(which).checkKey(
          controller.signal,
        );
        result = { state: "ok", creditLeft };
        // The list for the model, at once: it sends no key and no writing.
        void aiModels(which).catch(() => undefined);
      } else {
        await aiModels(which, true);
        result = { state: "ok", creditLeft: null };
      }
      found.set(setup, result);
    } catch (e) {
      result = { state: "failed", message: messageOf(e, name) };
    }
    if (connecting.current[which] !== controller) return;
    delete connecting.current[which];
    show(which, result);
  };

  // A changed key or address is another setup: what was found was about the
  // one before. It is checked only when the writer presses Connect: nothing
  // is sent while typing.
  const setups = {
    openrouter: setupOf("openrouter"),
    custom: setupOf("custom"),
  };
  const before = useRef(setups);
  useEffect(() => {
    for (const which of ["openrouter", "custom"] as const) {
      if (before.current[which] === setups[which]) continue;
      stop(which);
      show(which, found.get(setups[which]) ?? { state: "idle" });
    }
    before.current = setups;
  }, [setups.openrouter, setups.custom]);

  const status = connect[service];
  // The key field's text, saved when the writer leaves the field, presses
  // Enter or Connect, or closes Settings: never a half-typed key.
  const commitKey = useRef<() => void>(() => {});
  const [typing, setTyping] = useState(false);
  const canConnect = service === "openrouter" ? !!key || typing : where.ok;

  return (
    <div className="grid grid-cols-1 gap-8">
      <SettingsSection
        title="AI proofreading"
        description={
          <>
            Finds typos and slips. It doesn’t rewrite your text.{" "}
            <a
              href={AI_GUIDE}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2"
            >
              Learn more
            </a>
          </>
        }
      >
        <fieldset className="grid gap-2 px-4 py-3.5">
          <legend className="mb-2 text-sm font-medium text-foreground">
            Service
          </legend>
          <div className="grid grid-cols-2 gap-2">
            {SERVICES.map((choice) => (
              <label
                key={choice.value}
                className={cn(
                  "flex cursor-pointer flex-col items-center gap-0.5 rounded-md border px-2 py-2.5 text-center motion-safe:transition-colors",
                  "has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50",
                  service === choice.value
                    ? "border-accent-visible bg-accent text-accent-foreground"
                    : "border-border hover:bg-accent/60",
                )}
              >
                <input
                  type="radio"
                  name={`${id}-service`}
                  value={choice.value}
                  checked={service === choice.value}
                  onChange={() =>
                    saving(() => saveAiConnection({ use: choice.value }))
                  }
                  className="sr-only"
                />
                <span className="text-sm font-medium">{choice.label}</span>
                <span className="text-xs text-muted-foreground">
                  {choice.detail}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {service === "custom" && (
          <SettingsRow
            title="Address"
            htmlFor={`${id}-address`}
            stack
            description={
              connection.address && !where.ok ? (
                <span className="text-destructive">{where.reason}</span>
              ) : undefined
            }
            control={
              <Input
                id={`${id}-address`}
                value={connection.address}
                onChange={(e) =>
                  saving(() => saveAiConnection({ address: e.target.value }))
                }
                placeholder="https://api.example.com/v1"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
              />
            }
          />
        )}

        <SettingsRow
          title={service === "openrouter" ? "Key" : "Key (optional)"}
          htmlFor={`${id}-key-${service}`}
          stack
          description={
            service === "openrouter" ? (
              <>
                Get a key at{" "}
                <a
                  href="https://openrouter.ai/settings/keys"
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-2"
                >
                  openrouter.ai
                </a>
                .
              </>
            ) : undefined
          }
          control={
            <div className="grid gap-2">
              <KeyField
                // One field for each service, so neither shows the other's.
                key={service}
                id={`${id}-key-${service}`}
                value={service === "openrouter" ? key : customKey}
                onSave={(value) => saving(() => saveAiKey(value, service))}
                commit={commitKey}
                onTyping={setTyping}
                placeholder={service === "openrouter" ? "sk-or-…" : ""}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!canConnect || status.state === "checking"}
                  onClick={() => {
                    commitKey.current();
                    void doConnect(service);
                  }}
                >
                  Connect
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!(service === "openrouter" ? key : customKey)}
                  onClick={() => saving(() => saveAiKey(null, service))}
                >
                  Remove key
                </Button>
                <span
                  role="status"
                  data-connect={status.state}
                  className={cn(
                    "flex items-center gap-1.5 text-xs",
                    status.state === "failed"
                      ? "text-destructive"
                      : "text-muted-foreground",
                  )}
                >
                  {status.state === "ok" && (
                    <Check aria-hidden className="size-3.5 text-primary" />
                  )}
                  {status.state === "checking"
                    ? "Connecting…"
                    : status.state === "ok"
                      ? `Connected${
                          status.creditLeft === null
                            ? ""
                            : ` · ${dollars(status.creditLeft)} left`
                        }`
                      : status.state === "failed"
                        ? status.message
                        : canConnect
                          ? "Not checked yet"
                          : "Not connected"}
                </span>
              </div>
            </div>
          }
        />

        <SettingsRow
          title="Model"
          htmlFor={`${id}-model`}
          stack
          control={
            <ModelPicker
              key={`${service}\n${service === "custom" ? connection.address : ""}`}
              id={`${id}-model`}
              service={service}
              value={
                service === "openrouter" ? settings.model : connection.model
              }
              // Another service's list only once its address reads.
              canList={service === "openrouter" || where.ok}
              onChange={(model) =>
                saving(() =>
                  service === "openrouter"
                    ? saveAiSettings({ model })
                    : saveAiConnection({ model }),
                )
              }
            />
          }
        />

        <fieldset className="grid gap-2 px-4 py-3.5">
          <legend className="float-left mb-1 text-sm font-medium text-foreground">
            Edits
          </legend>
          {EDITS.map((choice) => (
            <label
              key={choice.value}
              className="clear-left flex items-start gap-2.5 text-sm"
            >
              <input
                type="radio"
                name={`${id}-edits`}
                value={choice.value}
                checked={settings.edits === choice.value}
                onChange={() =>
                  saving(() => saveAiSettings({ edits: choice.value }))
                }
                className="mt-0.5 size-4 accent-primary"
              />
              <span className="font-medium text-foreground">
                {choice.label}
              </span>
              <span className="text-xs text-muted-foreground">
                {choice.help}
              </span>
            </label>
          ))}
        </fieldset>

        <p className="px-4 py-3 text-xs leading-relaxed text-muted-foreground">
          {service === "openrouter"
            ? "Your text goes to OpenRouter only when you start a proofread, and only to models that don’t keep it."
            : `Your text goes to ${name} only when you start a proofread. Faden can’t say what that service keeps.`}
        </p>
      </SettingsSection>
      {(
        [
          [unsaved.key, "The OpenRouter key isn’t saved."],
          [unsaved.customKey, "The other service’s key isn’t saved."],
          [unsaved.settings, "The model and edits aren’t saved."],
          [unsaved.connection, "The service and its address aren’t saved."],
        ] as const
      ).map(
        ([why, what]) =>
          why && (
            <p
              key={what}
              role="alert"
              className="px-1 text-sm text-destructive"
            >
              {what} {why}
            </p>
          ),
      )}
    </div>
  );
}

/** A key's field, hidden until shown. It is left to itself and its text is
 *  set through `.value`: React would also write the key into the field's
 *  value attribute, where a page-wide CSS selector can see it. What is
 *  typed is saved when the writer leaves the field, presses Enter, or the
 *  field goes (Settings closed, another service chosen), and by `commit`,
 *  so a half-typed key is never saved or sent. Until then the field keeps
 *  what was typed; otherwise it shows the key in use, also when another
 *  tab changed it. */
function KeyField({
  id,
  value,
  onSave,
  commit,
  onTyping,
  placeholder,
}: {
  id: string;
  value: string | null;
  onSave(value: string): void;
  commit: { current: () => void };
  onTyping(typing: boolean): void;
  placeholder: string;
}) {
  const [shown, setShown] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const saved = useRef(value);
  saved.current = value;
  // What was typed and isn't saved yet, or null: kept here, as the field
  // may already be gone when Settings closes.
  const typed = useRef<string | null>(null);
  const save = useRef(() => {});
  save.current = () => {
    const value = typed.current;
    if (value === null) return;
    typed.current = null;
    onTyping(false);
    if (value.trim() !== (saved.current ?? "")) onSave(value);
  };
  useEffect(() => {
    commit.current = () => save.current();
    return () => {
      save.current();
      commit.current = () => {};
    };
  }, [commit]);
  useEffect(() => {
    const input = field.current;
    if (input && typed.current === null && input.value.trim() !== (value ?? ""))
      input.value = value ?? "";
  }, [value]);
  return (
    <div className="flex gap-2">
      <Input
        id={id}
        type={shown ? "text" : "password"}
        ref={field}
        onChange={(e) => {
          typed.current = e.target.value;
          onTyping(!!e.target.value.trim());
        }}
        onBlur={() => save.current()}
        onKeyDown={(e) => {
          if (e.key === "Enter") save.current();
        }}
        placeholder={placeholder}
        autoComplete="off"
        // Not a password to offer to save: for the browser's own and
        // common password managers.
        data-1p-ignore=""
        data-lpignore="true"
        data-bwignore=""
        spellCheck={false}
        className="font-mono"
      />
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={shown ? "Hide key" : "Show key"}
        aria-pressed={shown}
        onClick={() => setShown(!shown)}
      >
        {shown ? <EyeOff /> : <Eye />}
      </Button>
    </div>
  );
}

type List =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "ok"; models: AiModel[] }
  | { state: "failed"; message: string };

/** The model: a button that opens the service's list, searchable, with a
 *  few recommended ones first for OpenRouter. A name that isn't in the
 *  list, or any name when the list can't be had, can be typed and used. */
function ModelPicker({
  id,
  service,
  value,
  canList,
  onChange,
}: {
  id: string;
  service: AiService;
  value: string;
  canList: boolean;
  onChange(model: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [list, setList] = useState<List>({ state: "idle" });
  const asking = useRef(0);
  const load = () => {
    if (!canList) return;
    const ask = ++asking.current;
    setList({ state: "loading" });
    aiModels(service).then(
      (models) => ask === asking.current && setList({ state: "ok", models }),
      (e: unknown) =>
        ask === asking.current &&
        setList({ state: "failed", message: messageOf(e, "The service") }),
    );
  };
  useEffect(() => {
    if (open && (list.state === "idle" || list.state === "failed")) load();
  }, [open]);
  useEffect(() => () => void asking.current++, []);

  const models = list.state === "ok" ? list.models : [];
  const named = new Map(models.map((m) => [m.id, m]));
  const recommended =
    service === "openrouter"
      ? RECOMMENDED.flatMap((m) => named.get(m) ?? [])
      : [];
  const rest = models.filter((m) => !recommended.includes(m));
  const typed = query.trim();
  const choose = (model: string) => {
    onChange(model);
    setOpen(false);
    setQuery("");
  };
  const row = (m: AiModel): ReactNode => (
    <CommandItem
      key={m.id}
      value={m.id}
      keywords={m.name ? [m.name] : []}
      onSelect={() => choose(m.id)}
    >
      <Check className={cn(m.id === value ? "opacity-100" : "opacity-0")} />
      <span className="grid min-w-0">
        <span className="truncate">{m.name ?? m.id}</span>
        {m.name && (
          <span className="truncate font-mono text-xs text-muted-foreground">
            {m.id}
          </span>
        )}
      </span>
    </CommandItem>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="w-full justify-between font-mono font-normal"
        >
          <span className={cn("truncate", !value && "text-muted-foreground")}>
            {value || "Choose a model"}
          </span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 max-w-[calc(100vw-1rem)] p-0"
      >
        <Command>
          <CommandInput
            aria-label="Search or type a model"
            placeholder="Search or type a model…"
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            {list.state === "loading" && (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                Loading models…
              </p>
            )}
            {list.state === "failed" && (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                The list couldn’t be loaded: {list.message} Type the model’s
                name instead.
              </p>
            )}
            {!canList && (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                Enter the address first, or type the model’s name.
              </p>
            )}
            {list.state === "ok" && !typed && models.length === 0 && (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                The service lists no models. Type the model’s name.
              </p>
            )}
            {list.state === "ok" && models.length > 0 && (
              <CommandEmpty>No model found.</CommandEmpty>
            )}
            {recommended.length > 0 && (
              <CommandGroup heading="Recommended">
                {recommended.map(row)}
              </CommandGroup>
            )}
            {rest.length > 0 && (
              <CommandGroup
                heading={recommended.length ? "All models" : undefined}
              >
                {rest.map(row)}
              </CommandGroup>
            )}
            {/* Last, so Enter picks a model found first. */}
            {typed && !named.has(typed) && (
              <CommandGroup forceMount>
                <CommandItem
                  forceMount
                  value={`use:${typed}`}
                  onSelect={() => choose(typed)}
                >
                  Use “{typed}”
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
