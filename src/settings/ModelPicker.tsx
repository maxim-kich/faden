// Settings → AI's model: a button that opens the provider’s list of models,
// searchable, with arrow keys, Enter and Escape. A list of its own, not the
// file search's: sharing that one's on-demand part would add to what loads
// at the start.
import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import {
  AiError,
  DEFAULT_AI_MODEL,
  aiErrorText,
  type AiModel,
} from "../core/ai";
import { aiModelName, aiModels } from "../platform/ai";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** Small, fast and cheap OpenRouter models that follow a reply's shape:
 *  first in the list, when OpenRouter still offers them. */
const RECOMMENDED = [
  DEFAULT_AI_MODEL,
  "anthropic/claude-haiku-5.5",
  "openai/gpt-5.4-mini",
  "google/gemini-3.1-flash-lite",
  "mistralai/mistral-small-2603",
  "openai/gpt-5.4-nano",
];

const messageOf = (e: unknown) =>
  e instanceof AiError ? e.message : aiErrorText("other");

type List =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "ok"; models: AiModel[] }
  | { state: "failed"; message: string };

/** The model: a button that opens the provider’s list, searchable, with a
 *  few recommended ones first for OpenRouter. A name that isn't in the
 *  list, or any name when the list can't be had, can be typed and used. */
export default function ModelPicker({
  id,
  provider,
  openRouter,
  value,
  canList,
  onChange,
}: {
  id: string;
  /** The provider whose list it is. */
  provider: string;
  /** OpenRouter's list has a few recommended models first. */
  openRouter: boolean;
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
    aiModels(provider).then(
      (models) => ask === asking.current && setList({ state: "ok", models }),
      (e: unknown) =>
        ask === asking.current &&
        setList({ state: "failed", message: messageOf(e) }),
    );
  };
  useEffect(() => {
    if (open && (list.state === "idle" || list.state === "failed")) load();
  }, [open]);
  useEffect(() => () => void asking.current++, []);

  const models = list.state === "ok" ? list.models : [];
  const named = new Map(models.map((m) => [m.id, m]));
  const recommended = openRouter
    ? RECOMMENDED.flatMap((m) => named.get(m) ?? [])
    : [];
  const rest = models.filter((m) => !recommended.includes(m));
  const typed = query.trim();
  const choose = (model: string) => {
    onChange(model);
    setOpen(false);
    setQuery("");
  };
  // What the search keeps, in the order shown; the typed name last, so
  // Enter picks a model found first.
  const needle = typed.toLowerCase();
  const found = (m: AiModel) =>
    !needle ||
    m.id.toLowerCase().includes(needle) ||
    !!m.name?.toLowerCase().includes(needle);
  const groups: { heading?: string; items: AiModel[] }[] = [
    { heading: "Recommended", items: recommended.filter(found) },
    {
      heading: recommended.length ? "All models" : undefined,
      items: rest.filter(found),
    },
  ].filter((g) => g.items.length);
  const options: { id: string; use?: boolean }[] = [
    ...groups.flatMap((g) => g.items.map((m) => ({ id: m.id }))),
    ...(typed && !named.has(typed) ? [{ id: typed, use: true }] : []),
  ];
  const [active, setActive] = useState(0);
  const at = Math.min(active, options.length - 1);
  const listId = useId();
  const optionId = (n: number) => `${listId}-${n}`;
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-n="${at}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [at]);
  let n = 0;
  const option = (choice: { id: string; use?: boolean }, model?: AiModel) => {
    const index = n++;
    return (
      <div
        key={`${choice.use ? "use" : "model"}:${choice.id}`}
        id={optionId(index)}
        role="option"
        aria-selected={index === at}
        data-n={index}
        onPointerMove={() => setActive(index)}
        onClick={() => choose(choice.id)}
        className={cn(
          "flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm select-none",
          index === at && "bg-accent text-accent-foreground",
        )}
      >
        {choice.use ? (
          <>Use “{choice.id}”</>
        ) : (
          <>
            <Check
              className={cn(
                "size-4 shrink-0",
                choice.id !== value && "invisible",
              )}
            />
            <span className="grid min-w-0">
              <span className="truncate">{model?.name ?? choice.id}</span>
              {model?.name && (
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {choice.id}
                </span>
              )}
            </span>
          </>
        )}
      </div>
    );
  };
  const note = (text: string) => (
    <p className="px-3 py-2 text-xs text-muted-foreground">{text}</p>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setActive(0);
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
          className="w-full min-w-0 justify-between font-normal"
        >
          <span
            className={cn(
              "flex min-w-0 items-baseline gap-1",
              !value && "text-muted-foreground",
            )}
          >
            <span className="truncate">
              {value ? aiModelName(provider, value) : "Choose a model"}
            </span>
            {/* Its id beside its name, once a list has said the name: it
                gives way first on a narrow screen. */}
            {value && aiModelName(provider, value) !== value && (
              <span className="min-w-0 shrink-[9] truncate font-mono text-xs text-muted-foreground">
                {value}
              </span>
            )}
          </span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 max-w-[calc(100vw-1rem)] p-0"
      >
        <input
          role="combobox"
          aria-label="Search or type a model"
          aria-expanded
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={options.length ? optionId(at) : undefined}
          placeholder="Search or type a model…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (options.length)
                setActive(
                  (at + (e.key === "ArrowDown" ? 1 : -1) + options.length) %
                    options.length,
                );
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (options[at]) choose(options[at].id);
            }
          }}
          autoComplete="off"
          spellCheck={false}
          className="h-10 w-full border-b bg-transparent px-3 text-sm outline-hidden placeholder:text-muted-foreground"
        />
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label="Models"
          className="max-h-[300px] overflow-y-auto p-1"
        >
          {list.state === "loading" && note("Loading models…")}
          {list.state === "failed" &&
            note(
              `The list couldn’t be loaded: ${list.message} Type the model’s name instead.`,
            )}
          {!canList &&
            note("Enter the address first, or type the model’s name.")}
          {list.state === "ok" &&
            !typed &&
            models.length === 0 &&
            note("The provider lists no models. Type the model’s name.")}
          {list.state === "ok" &&
            models.length > 0 &&
            typed &&
            !groups.length &&
            note("No model found.")}
          {groups.map((g) => (
            <div key={g.heading ?? "all"} role="group" aria-label={g.heading}>
              {g.heading && (
                <div
                  aria-hidden
                  className="px-2 py-1.5 text-xs font-medium text-muted-foreground"
                >
                  {g.heading}
                </div>
              )}
              {g.items.map((m) => option({ id: m.id }, m))}
            </div>
          ))}
          {options.at(-1)?.use && option(options.at(-1)!)}
        </div>
      </PopoverContent>
    </Popover>
  );
}
