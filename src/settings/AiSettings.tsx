// Settings → AI: a switch for AI proofreading, off until the writer turns
// it on (src/platform/aiSwitch.ts). Then the writer's AI providers, one
// accordion each, in the order they chose (drag one, open or closed, by its
// handle, or use its arrow keys); the first one set up proofreads.
// OpenRouter needs a key and a model; an OpenAI-compatible provider (another service, or a
// model on this computer) an address, a model and maybe a key. And Approve
// or Auto, for every provider. All of it is kept on this device only
// (src/platform/ai.ts), never in the writing's settings, so it is saved here
// at once and not through the dialog's draft. Each fact has a line of its
// own. The longer explanations are in docs/user/ai.md.
import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  GripVertical,
  Plus,
} from "lucide-react";
import {
  AiError,
  aiErrorText,
  type AiEdits,
  type AiErrorKind,
  type AiProviderEntry,
} from "../core/ai";
import { aiAddress } from "../core/aiAddress";
import {
  AiSaveError,
  addAiProvider,
  aiCheckKeys,
  aiForgetFailure,
  aiMarkChecked,
  aiKey,
  aiModelName,
  aiDescribe,
  aiHasKeys,
  aiInUse,
  forgetAiKeys,
  aiModels,
  aiProvider,
  aiState,
  moveAiProvider,
  removeAiProvider,
  saveAiKey,
  saveAiSettings,
  subscribeAi,
  updateAiProvider,
  type AiState,
} from "../platform/ai";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  aiOn,
  aiOnUnsaved,
  setAiOn,
  subscribeAiOn,
} from "../platform/aiSwitch";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

// With its list, on demand: see ModelPicker.tsx.
const ModelPicker = lazy(() => import("./ModelPicker"));

/** The user guide's page, for all that isn't said here. */
export const AI_GUIDE =
  "https://github.com/maxim-kich/faden/blob/main/docs/user/ai.md";

const EDITS: { value: AiEdits; label: string; help: string }[] = [
  { value: "approve", label: "Approve", help: "You accept each edit." },
  { value: "auto", label: "Auto", help: "Edits are made at once." },
];

type Connect =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "ok"; creditLeft: number | null; model?: string }
  | { state: "failed"; kind: AiErrorKind; message: string };

/** A failure in two or three words, for the closed accordion. */
const SHORT: Partial<Record<AiErrorKind, string>> = {
  "no-key": "Needs a key",
  "key-refused": "Key refused",
  "no-credit": "Out of credit",
  "rate-limit": "Too many requests",
  offline: "Can’t reach it",
  "model-not-found": "Model not found",
};

// What Connect found, while the page is open, for what was connected: so
// Settings opened again says so without asking again.
const found = new Map<string, Connect>();
// The OpenRouter keys checked by themselves already (see ProviderItem).
const checkedOnce = new Set<string>();
const setupOf = (state: AiState, entry: AiProviderEntry) =>
  `${entry.id}\n${entry.kind === "openai" ? entry.address : ""}\n${
    state.keys[entry.id] ?? ""
  }`;

/** A failure's words as said inside Settings → AI: without pointing to
 *  Settings → AI ("didn't accept the key in Settings → AI." → "didn't
 *  accept the key."). */
const hereInSettings = (message: string) =>
  message
    .replace(/Add it in Settings → AI\./g, "Add it here.")
    .replace(/ (?:set )?in Settings → AI(?=[.:])/g, "");

const dollars = (amount: number) =>
  new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
  }).format(amount);

/** Runs a save; a refused one is shown from `unsaved`, as long as it is
 *  true. */
const saving = (save: () => void | Promise<void>): Promise<void> => {
  const refused = (e: unknown) => {
    if (!(e instanceof AiSaveError)) throw e;
  };
  try {
    return Promise.resolve(save()).catch(refused);
  } catch (e) {
    refused(e);
    return Promise.resolve();
  }
};

/** Settings → AI: the switch first; the providers and the choice of edits
 *  only while it is on. Off, nothing below it runs, so nothing is asked of
 *  a provider either. */
export function AiSettingsSection() {
  const on = useSyncExternalStore(subscribeAiOn, aiOn);
  const unsavedChoice = useSyncExternalStore(subscribeAiOn, aiOnUnsaved);
  // Turning it off with keys saved asks first: the keys are deleted.
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const turn = (next: boolean) => {
    if (next || !aiHasKeys()) return setAiOn(next);
    setRefused(null);
    setAsking(true);
  };
  const turnOff = () => {
    try {
      forgetAiKeys();
    } catch (e) {
      if (!(e instanceof AiSaveError)) throw e;
      setRefused("This browser didn’t let Faden delete the keys.");
      return;
    }
    setAiOn(false);
    setAsking(false);
  };
  return (
    <div className="grid grid-cols-1 gap-8">
      <SettingsSection title="AI functionality">
        <SettingsRow
          title="Use AI proofreading"
          htmlFor="ai-on"
          description={
            <>
              Finds typos, spelling, grammar and punctuation slips. It doesn’t
              rewrite your text. A proofread sends the text to the AI provider
              you set up below.{" "}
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
          control={<Switch id="ai-on" checked={on} onCheckedChange={turn} />}
        />
        {unsavedChoice && (
          <p role="alert" className="px-4 py-3 text-sm text-destructive">
            This choice isn’t saved: this browser didn’t let Faden save it. It
            counts until Faden closes.
          </p>
        )}
      </SettingsSection>
      {on && <AiSetup />}
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Turn off AI proofreading?</DialogTitle>
            <DialogDescription>
              This deletes your AI keys from this device. To proofread again
              later, turn it back on and enter the keys again.
            </DialogDescription>
          </DialogHeader>
          {refused && (
            <p role="alert" className="text-sm text-destructive">
              {refused}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button type="button" variant="destructive" onClick={turnOff}>
              Turn off and delete keys
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The providers and the choice of edits, while AI proofreading is on. */
function AiSetup() {
  const state = useSyncExternalStore(subscribeAi, aiState);
  const { providers, settings, unsaved } = state;
  const id = useId();
  const inUse = aiInUse(state);
  // A row's Connect that failed is said here too: it is redrawn then.
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  // "In use": the first provider set up that hasn't failed the last time
  // it was asked (by Connect or in a proofread). A proofread still goes
  // down the list from the top, passing over one that fails.
  const usable = (p: AiProviderEntry) =>
    aiDescribe(p, state).ready &&
    !state.failed[p.id] &&
    !state.lost.includes(p.id) &&
    found.get(setupOf(state, p))?.state !== "failed";
  const inUseId = providers.find(usable)?.id ?? null;
  // Whether each saved key can still be read, to say which can't.
  useEffect(() => void aiCheckKeys().catch(() => {}), []);
  // Open accordions. At first: the first provider, when none is set up.
  const [open, setOpen] = useState<Set<string>>(() =>
    inUse.ready || !providers[0] ? new Set() : new Set([providers[0].id]),
  );
  const toggle = (which: string, to = !open.has(which)) =>
    setOpen((now) => {
      const next = new Set(now);
      if (to) next.add(which);
      else next.delete(which);
      return next;
    });

  // Moving: the order while a provider is dragged, what a screen reader
  // hears after a move, and the handle that keeps the focus.
  const [dragging, setDragging] = useState<{
    id: string;
    order: string[];
  } | null>(null);
  const [said, setSaid] = useState("");
  const focusHandle = useRef<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const which = focusHandle.current;
    if (!which) return;
    focusHandle.current = null;
    list.current
      ?.querySelector<HTMLElement>(`[data-handle="${which}"]`)
      ?.focus();
  });
  const order = dragging?.order ?? providers.map((p) => p.id);
  const shown = order
    .map((which) => providers.find((p) => p.id === which))
    .filter((p): p is AiProviderEntry => !!p);
  const move = (which: string, to: number, keepFocus: boolean) => {
    if (to < 0 || to >= providers.length) return;
    saving(() => moveAiProvider(which, to));
    const name = aiDescribe(
      providers.find((p) => p.id === which)!,
      state,
    ).name;
    setSaid(`${name} moved to position ${to + 1} of ${providers.length}.`);
    if (keepFocus) focusHandle.current = which;
  };
  // Dragging by the handle, with a mouse, a pen or a finger: the item goes
  // where the pointer is, between the others' middles; let go to keep it.
  const startDrag = (which: string, event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    setDragging({ id: which, order: providers.map((p) => p.id) });
  };
  const orderAt = (event: ReactPointerEvent) => {
    if (!dragging || !list.current) return null;
    const items = [
      ...list.current.querySelectorAll<HTMLElement>("[data-provider]"),
    ];
    const others = items.filter((el) => el.dataset.provider !== dragging.id);
    const at = others.filter((el) => {
      const r = el.getBoundingClientRect();
      return event.clientY > r.top + r.height / 2;
    }).length;
    const rest = dragging.order.filter((p) => p !== dragging.id);
    rest.splice(at, 0, dragging.id);
    return rest;
  };
  const dragTo = (event: ReactPointerEvent) => {
    const to = orderAt(event);
    if (dragging && to && to.join() !== dragging.order.join())
      setDragging({ ...dragging, order: to });
  };
  // Where the pointer is as it lets go: the last move may not be drawn yet.
  const endDrag = (event: ReactPointerEvent) => {
    if (!dragging) return;
    const to = (orderAt(event) ?? dragging.order).indexOf(dragging.id);
    setDragging(null);
    if (to !== providers.findIndex((p) => p.id === dragging.id))
      move(dragging.id, to, false);
  };

  // A provider added opens, and its first field takes the focus once the
  // menu has closed (instead of the menu's button).
  const focusNew = useRef<string | null>(null);
  const focusAdded = (event: Event) => {
    const which = focusNew.current;
    focusNew.current = null;
    const field = which
      ? list.current?.querySelector<HTMLElement>(
          `[data-provider="${which}"] input`,
        )
      : null;
    if (!field) return;
    event.preventDefault();
    field.focus();
  };
  const add = (kind: AiProviderEntry["kind"]) => {
    let added = "";
    void saving(() => {
      added = addAiProvider(kind);
    });
    if (!added) return;
    focusNew.current = added;
    toggle(added, true);
  };

  return (
    <div className="grid grid-cols-1 gap-8">
      <SettingsSection
        title="Providers"
        description="Tried in this order. If one fails, the next takes over."
      >
        <ul
          ref={list}
          aria-label="Providers"
          className="provider-list divide-y"
          onPointerMove={dragTo}
          onPointerUp={endDrag}
          onPointerCancel={() => setDragging(null)}
        >
          {shown.map((entry, index) => (
            <ProviderItem
              key={entry.id}
              entry={entry}
              state={state}
              index={index}
              count={shown.length}
              inUse={inUseId === entry.id}
              onChecked={redraw}
              open={open.has(entry.id)}
              dragged={dragging?.id === entry.id}
              onToggle={() => toggle(entry.id)}
              onMove={(to, keepFocus) => move(entry.id, to, keepFocus)}
              onDragStart={(event) => startDrag(entry.id, event)}
            />
          ))}
        </ul>
        <div className="provider-add px-4 py-3">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="sm">
                <Plus />
                Add provider
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" onCloseAutoFocus={focusAdded}>
              <DropdownMenuItem onSelect={() => add("openrouter")}>
                OpenRouter
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => add("openai")}>
                OpenAI-compatible
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <p aria-live="polite" className="sr-only">
            {said}
          </p>
        </div>
      </SettingsSection>

      <SettingsSection title="Edits">
        <fieldset className="grid gap-2 px-4 py-3.5">
          <legend className="sr-only">Edits</legend>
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
              <span className="grid gap-0.5">
                <span className="font-medium text-foreground">
                  {choice.label}
                </span>
                <span className="text-xs text-muted-foreground">
                  {choice.help}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      </SettingsSection>
      {unsaved.map((u) => (
        <p
          key={`${u.what}${u.id ?? ""}`}
          role="alert"
          className="px-1 text-sm text-destructive"
        >
          {u.what === "key"
            ? `The key for ${
                providers.find((p) => p.id === u.id)
                  ? aiDescribe(
                      providers.find((p) => p.id === u.id)!,
                      state,
                    ).name
                  : "a provider"
              } isn’t saved.`
            : u.what === "settings"
              ? "The model and edits aren’t saved."
              : "The list of providers isn’t saved."}{" "}
          {u.why}
        </p>
      ))}
    </div>
  );
}

/** One provider: a header that opens and closes it, with its name, its
 *  state and its model each on a line of its own, and a handle to drag it
 *  by; inside, what it needs. */
function ProviderItem({
  entry,
  state,
  index,
  count,
  inUse,
  open,
  dragged,
  onToggle,
  onMove,
  onDragStart,
  onChecked,
}: {
  entry: AiProviderEntry;
  state: AiState;
  index: number;
  count: number;
  inUse: boolean;
  open: boolean;
  dragged: boolean;
  onToggle(): void;
  onMove(to: number, keepFocus: boolean): void;
  onDragStart(event: ReactPointerEvent): void;
  /** A Connect finished, well or not. */
  onChecked(): void;
}) {
  const id = useId();
  const about = aiDescribe(entry, state);
  const key = state.keys[entry.id] ?? null;
  const where = entry.kind === "openai" ? aiAddress(entry.address) : null;
  // Connected once: the Model field shows. A set-up stored before that was
  // kept counts when it has its model and a key (or, for a server without
  // one, its address), so nobody set up loses the field.
  const checked =
    !!entry.checked ||
    (!!entry.model && (!!key || (entry.kind === "openai" && !!where?.ok)));
  const setup = setupOf(state, entry);

  // Connect: for OpenRouter, whether it takes the key and what it may still
  // spend; for an OpenAI-compatible one, whether its list of models
  // answers.
  const [connect, setConnect] = useState<Connect>(
    () => found.get(setup) ?? { state: "idle" },
  );
  const connecting = useRef<AbortController | null>(null);
  const stop = () => {
    connecting.current?.abort();
    connecting.current = null;
  };
  useEffect(() => stop, []);
  // A changed key or address is another setup: what was found was about
  // the one before. It is checked only when the writer presses Connect:
  // nothing is sent while typing.
  const before = useRef(setup);
  useEffect(() => {
    if (before.current === setup) return;
    before.current = setup;
    stop();
    setConnect(found.get(setup) ?? { state: "idle" });
  }, [setup]);
  const doConnect = async () => {
    stop();
    const controller = new AbortController();
    connecting.current = controller;
    const now = setupOf(aiState(), entry);
    // A key Connect itself just saved is this setup, not a change.
    before.current = now;
    setConnect({ state: "checking" });
    let result: Connect;
    try {
      if (entry.kind === "openrouter") {
        const { creditLeft } = await aiProvider(entry.id).checkKey(
          controller.signal,
        );
        result = { state: "ok", creditLeft, model: about.model };
        // The list for the model, at once: it sends no key and no writing.
        void aiModels(entry.id).catch(() => undefined);
      } else {
        const listed = await aiModels(entry.id, true);
        // A server that lists one model (often the one it has running):
        // chosen at once, the writer can still change it.
        let model = about.model;
        if (listed.length === 1 && listed[0].id !== model) {
          model = listed[0].id;
          await saving(() => updateAiProvider(entry.id, { model }));
        }
        result = { state: "ok", creditLeft: null, model };
      }
      found.set(now, result);
      // Connected again: an earlier failure in a proofread is over, and
      // the row shows its model from now on.
      aiForgetFailure(entry.id);
      void saving(() => aiMarkChecked(entry.id, true));
    } catch (e) {
      result = {
        state: "failed",
        kind: e instanceof AiError ? e.kind : "other",
        message:
          e instanceof AiError ? e.message : aiErrorText("other", about.name),
      };
    }
    if (connecting.current !== controller) return;
    connecting.current = null;
    setConnect(result);
    onChecked();
  };

  // An OpenRouter key is checked once while the page is open, when its row
  // is first shown with the key saved: the row then says what it can still
  // spend. It sends only the key, to OpenRouter (as Connect does), and
  // nothing again for the same key until the page is reloaded.
  useEffect(() => {
    if (
      entry.kind !== "openrouter" ||
      !key ||
      state.lost.includes(entry.id) ||
      checkedOnce.has(setup) ||
      found.has(setup)
    )
      return;
    checkedOnce.add(setup);
    void doConnect();
  }, [setup]);

  const commitKey = useRef<() => Promise<void>>(async () => {});
  const [typing, setTyping] = useState(false);
  const canConnect =
    entry.kind === "openrouter" ? !!key || typing : !!where?.ok;
  const [removing, setRemoving] = useState(false);

  const lost = state.lost.includes(entry.id);
  // Failed in a proofread (and the next took over): said like a failed
  // Connect, until it is connected or answers again.
  const shown: Connect =
    connect.state !== "checking" && state.failed[entry.id]
      ? { state: "failed", ...state.failed[entry.id] }
      : connect;
  // The key is (or would be) kept in plain text here: said under it.
  const plainHere = state.plain || state.plainKeys.includes(entry.id);
  // A key storage refused: kept in this tab only.
  const held = state.unsaved.some((u) => u.what === "key" && u.id === entry.id);
  // The state, as a pill at the row's right: a failure (the proofread's
  // own, or Connect's) wins over an older "Connected".
  const pill: { text: string; tone: "ok" | "bad" | "idle" } = lost
    ? { text: "Not connected", tone: "bad" }
    : shown.state === "checking"
      ? { text: "Connecting…", tone: "idle" }
      : shown.state === "failed"
        ? { text: SHORT[shown.kind] ?? "Couldn’t connect", tone: "bad" }
        : !about.ready
          ? (shown.state === "ok" || checked) && !about.model
            ? { text: "Choose a model", tone: "idle" }
            : shown.state === "ok"
              ? { text: "Connected", tone: "idle" }
              : { text: "Not set up", tone: "idle" }
          : inUse
            ? { text: "In use", tone: "ok" }
            : { text: "Ready", tone: "idle" };
  // Connected: the last check of this key, address and model went well,
  // and no proofread has failed since. Connect shows only otherwise.
  const connected =
    !lost && shown.state === "ok" && shown.model === about.model;
  // What OpenRouter says this key can still spend, when known.
  const credit =
    shown.state === "ok" && shown.creditLeft !== null
      ? `${dollars(shown.creditLeft)} left`
      : null;
  // The model only once the provider has connected; before that, nothing
  // about a model (a server on this computer says so: that is its address).
  const second = checked
    ? about.model
      ? aiModelName(entry.id, about.model)
      : "No model yet"
    : entry.kind === "openai" && about.local
      ? "On this computer"
      : null;

  return (
    <li
      data-provider={entry.id}
      className={cn("grid grid-cols-1", dragged && "bg-accent/60")}
    >
      <div className="provider-head flex items-center gap-1 px-2 py-1.5">
        <button
          type="button"
          data-handle={entry.id}
          aria-label={`Move ${about.name}, number ${index + 1} of ${count}`}
          aria-description="Drag, or use the up and down arrow keys."
          title="Drag to change the order"
          onPointerDown={onDragStart}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault();
              onMove(index + (event.key === "ArrowUp" ? -1 : 1), true);
            }
          }}
          className="cursor-pointer touch-none rounded-md p-1 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <GripVertical className="size-4" aria-hidden />
        </button>
        <button
          type="button"
          id={`${id}-header`}
          data-header
          aria-expanded={open}
          aria-controls={`${id}-body`}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-1.5 py-1.5 hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span
            aria-hidden
            className={cn(
              "inline-flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
              inUse && pill.tone === "ok"
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground",
            )}
          >
            {index + 1}
          </span>
          <span
            className="flex min-h-9 min-w-0 flex-1 flex-col justify-center"
            // Start-aligned, as a button centres its text (an inline style:
            // the stylesheet that loads at start stays as it is).
            style={{ textAlign: "start" }}
          >
            <span className="w-full truncate text-sm font-medium text-foreground">
              {about.name}
            </span>
            {second && (
              <span className="w-full truncate text-xs text-muted-foreground">
                {second}
              </span>
            )}
          </span>
          {/* On a very narrow screen the credit goes under the state, so
              the name keeps its room. */}
          <span className="flex shrink-0 items-center gap-2.5 max-[359px]:flex-col-reverse max-[359px]:items-end max-[359px]:gap-0.5">
            {credit && (
              <span
                data-credit
                className="shrink-0 text-xs whitespace-nowrap text-muted-foreground"
              >
                {credit}
              </span>
            )}
            <span
              data-state-of={entry.id}
              className={cn(
                "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap",
                pill.tone === "ok"
                  ? "bg-accent text-primary"
                  : pill.tone === "bad"
                    ? "bg-error-surface text-destructive"
                    : "bg-muted text-muted-foreground",
              )}
            >
              {pill.text}
            </span>
          </span>
          {open ? (
            <ChevronUp
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
          ) : (
            <ChevronDown
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
          )}
        </button>
      </div>
      {open && (
        <div
          id={`${id}-body`}
          role="region"
          aria-labelledby={`${id}-header`}
          className="provider-body grid grid-cols-1 gap-3 px-4 py-3"
        >
          <div className="grid gap-1.5">
            <label
              htmlFor={`${id}-name`}
              className="field-label text-sm font-medium text-foreground"
            >
              Name
            </label>
            <TextField
              id={`${id}-name`}
              value={entry.name ?? ""}
              onSave={(name) =>
                saving(() => updateAiProvider(entry.id, { name }))
              }
              placeholder={
                entry.kind === "openrouter"
                  ? "OpenRouter"
                  : where?.ok
                    ? where.host
                    : "My provider"
              }
              maxLength={80}
              autoComplete="off"
            />
          </div>
          {entry.kind === "openai" && (
            <div className="grid gap-1.5">
              <label
                htmlFor={`${id}-address`}
                className="field-label text-sm font-medium text-foreground"
              >
                Address
              </label>
              <TextField
                id={`${id}-address`}
                value={entry.address}
                onSave={(address) =>
                  saving(() => updateAiProvider(entry.id, { address }))
                }
                placeholder="https://api.example.com/v1"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
              />
              {entry.address && where && !where.ok && (
                <p className="text-xs text-destructive">{where.reason}</p>
              )}
            </div>
          )}
          <div className="grid gap-1.5">
            <label
              htmlFor={`${id}-key`}
              className="field-label text-sm font-medium text-foreground"
            >
              {entry.kind === "openrouter" ? "Key" : "Key (optional)"}
            </label>
            <div className="flex gap-2">
              <div className="min-w-0 flex-1">
                <KeyField
                  id={`${id}-key`}
                  stored={key}
                  held={held}
                  reveal={() => aiKey(entry.id).catch(() => null)}
                  onSave={(value) => saving(() => saveAiKey(value, entry.id))}
                  // Enter saves, then checks (an OpenRouter key saved is
                  // checked by itself already).
                  onEnter={() => {
                    if (entry.kind === "openai") void doConnect();
                  }}
                  commit={commitKey}
                  onTyping={setTyping}
                  placeholder={entry.kind === "openrouter" ? "sk-or-…" : ""}
                />
              </div>
              {(!connected || typing) && (
                <Button
                  type="button"
                  size="sm"
                  className="h-9"
                  disabled={!canConnect || connect.state === "checking"}
                  onClick={() =>
                    void commitKey.current().then(() => doConnect())
                  }
                >
                  Connect
                </Button>
              )}
            </div>
            {(lost || shown.state === "failed") && (
              <div
                role="status"
                data-connect={shown.state}
                className="grid gap-0.5 text-xs text-destructive"
              >
                {lost && shown.state !== "checking" && (
                  <span>
                    The saved key can’t be read here any more. Enter the key
                    again.
                  </span>
                )}
                {shown.state === "failed" && (
                  <span>{hereInSettings(shown.message)}</span>
                )}
              </div>
            )}
            {entry.kind === "openrouter" && !key && (
              <p className="text-xs text-muted-foreground">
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
              </p>
            )}
            {plainHere && (
              <p className="text-xs text-muted-foreground">
                This browser can’t encrypt the key. It is kept as plain text on
                this device.
              </p>
            )}
            {key && (
              <button
                type="button"
                className="w-fit text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                onClick={() => saving(() => saveAiKey(null, entry.id))}
              >
                Remove key
              </button>
            )}
          </div>
          {/* The model, once the provider has connected (its key in and
              accepted, or its address answering). A new one has its
              default already, so Connect alone makes it ready. */}
          {checked && (
            <div className="grid gap-1.5">
              <label
                htmlFor={`${id}-model`}
                className="field-label text-sm font-medium text-foreground"
              >
                Model
              </label>
              <Suspense
                fallback={
                  <Button
                    type="button"
                    variant="outline"
                    disabled
                    className="w-full justify-start font-normal"
                  >
                    {about.model
                      ? aiModelName(entry.id, about.model)
                      : "Choose a model"}
                  </Button>
                }
              >
                <ModelPicker
                  key={entry.kind === "openai" ? entry.address : ""}
                  id={`${id}-model`}
                  provider={entry.id}
                  openRouter={entry.kind === "openrouter"}
                  value={about.model}
                  // An OpenAI-compatible one's list once its address reads.
                  canList={entry.kind === "openrouter" || !!where?.ok}
                  onChange={(model) =>
                    saving(() => updateAiProvider(entry.id, { model }))
                  }
                />
              </Suspense>
            </div>
          )}
          <div className="provider-remove border-t pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive"
              onClick={() => {
                if (!removing) return setRemoving(true);
                saving(() => removeAiProvider(entry.id));
              }}
              onBlur={() => setRemoving(false)}
            >
              {removing
                ? `Remove ${about.name} and its key`
                : "Remove provider"}
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

/** A text field saved as it is typed. While it has the focus it shows
 *  what was typed, whatever storage says meanwhile; otherwise what is
 *  saved, also when another tab changed it. */
function TextField({
  value,
  onSave,
  ...props
}: Omit<ComponentProps<typeof Input>, "value" | "onChange"> & {
  value: string;
  onSave(value: string): unknown;
}) {
  const [text, setText] = useState(value);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(value);
  }, [value]);
  return (
    <Input
      {...props}
      value={text}
      onFocus={() => {
        focused.current = true;
      }}
      onBlur={() => {
        focused.current = false;
        setText(value);
      }}
      onChange={(e) => {
        setText(e.target.value);
        onSave(e.target.value);
      }}
    />
  );
}

/** A key's field. A saved key isn't put in it: the field says that one is
 *  saved, and the eye button decrypts it and shows it, on request. What is
 *  typed is saved (encrypted) when the writer leaves the field, presses
 *  Enter, or the field goes (Settings closed, the provider closed), and by
 *  `commit`, so a half-typed key is never saved or sent. Its text is set
 *  through `.value`: React would also write it into the field's value
 *  attribute, where a page-wide CSS selector can see it. */
function KeyField({
  id,
  stored,
  held,
  reveal,
  onSave,
  onEnter,
  commit,
  onTyping,
  placeholder,
}: {
  id: string;
  /** The key as stored (encrypted), or null: to know when it changes. */
  stored: string | null;
  /** The key isn't saved: storage refused it; it is kept until Faden
   *  closes. */
  held: boolean;
  reveal(): Promise<string | null>;
  onSave(value: string): Promise<void>;
  /** After Enter saved what was typed. */
  onEnter?(): void;
  commit: { current: () => Promise<void> };
  onTyping(typing: boolean): void;
  placeholder: string;
}) {
  const [shown, setShown] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const latest = useRef(stored);
  latest.current = stored;
  // A key shown from storage goes from the page again when it is hidden.
  const hide = () => {
    setShown(false);
    if (typed.current === null && field.current) field.current.value = "";
  };
  // ...also when the writer turns to another tab or window.
  useEffect(() => {
    if (!shown) return;
    const away = () => {
      if (document.visibilityState === "hidden" || !document.hasFocus()) hide();
    };
    document.addEventListener("visibilitychange", away);
    window.addEventListener("blur", away);
    return () => {
      document.removeEventListener("visibilitychange", away);
      window.removeEventListener("blur", away);
    };
  }, [shown]);
  // What was typed and isn't saved yet, or null: kept here, as the field
  // may already be gone when Settings closes.
  const typed = useRef<string | null>(null);
  const save = useRef(async () => {});
  save.current = async () => {
    const value = typed.current;
    if (value === null) return;
    typed.current = null;
    onTyping(false);
    if (value.trim()) await onSave(value);
  };
  useEffect(() => {
    commit.current = () => save.current();
    return () => {
      void save.current();
      commit.current = async () => {};
    };
  }, [commit]);
  // Another key saved (here or in another tab): the field no longer holds
  // the one shown.
  useEffect(() => {
    const input = field.current;
    if (input && typed.current === null) {
      input.value = "";
      setShown(false);
    }
  }, [stored]);
  const toggle = async () => {
    const input = field.current;
    if (!input) return;
    if (shown) return hide();
    if (typed.current === null && stored) {
      const asked = stored;
      const key = await reveal();
      // Another key saved meanwhile, or typing begun: not this one.
      if (key === null || typed.current !== null || latest.current !== asked)
        return;
      input.value = key;
    }
    setShown(true);
  };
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
        onBlur={() => void save.current()}
        onKeyDown={(e) => {
          if (e.key === "Enter") void save.current().then(() => onEnter?.());
        }}
        placeholder={
          stored
            ? held
              ? "Kept until Faden closes"
              : "A key is saved"
            : placeholder
        }
        maxLength={1000}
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
        title={shown ? "Hide key" : "Show key"}
        aria-pressed={shown}
        // Keeps what is typed from being saved by leaving the field.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void toggle()}
      >
        {shown ? <EyeOff /> : <Eye />}
      </Button>
    </div>
  );
}
