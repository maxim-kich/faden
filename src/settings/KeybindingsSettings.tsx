// Settings → Keybindings: every shortcut on its own row. Clicking a
// shortcut records a new one; each row's menu can unassign it or reset it
// to its default. The logic lives in keybindings.ts.
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { AlertTriangle, RotateCcw, Search } from "lucide-react";
import {
  COMMANDS,
  assignBinding,
  bindingFromEvent,
  bindingProblem,
  commandLabel,
  commandOffered,
  commandsUsing,
  fixedShortcuts,
  formatBinding,
  isCustom,
  defaultBinding,
  resetBinding,
  resolveKeybindings,
  type CommandId,
  type CommandInfo,
  type FixedShortcut,
  type KeybindingOverrides,
  type ResolvedKeybindings,
} from "../keybindings";
import { mac } from "../platform";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { SettingsSection } from "./SettingsLayout";

/** Esc on an element with this attribute is the element's, not the dialog's. */
export const KEEP_ESCAPE = "data-keep-escape";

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
}: {
  keybindings: KeybindingOverrides | undefined;
  desktop: boolean;
  onChange: (next: KeybindingOverrides | undefined) => void;
}) {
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
  const anyCustom = offered.some((c) => isCustom(keybindings, c.id, mac));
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
              onClick={() => onChange(undefined)}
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
        if (!commands.length && !fixedRows.length) return null;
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
            {commands.map((c) => (
              <KeybindingRow
                key={c.id}
                command={c}
                resolved={resolved}
                custom={isCustom(keybindings, c.id, mac)}
                desktop={desktop}
                onAssign={(binding) =>
                  onChange(assignBinding(keybindings, c.id, binding, mac))
                }
                onReset={() => onChange(resetBinding(keybindings, c.id, mac))}
              />
            ))}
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
      {!shownCommands.length && !shownFixed.length && (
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

function Row({
  title,
  badge,
  description,
  control,
  command,
}: {
  title: string;
  badge?: ReactNode;
  description?: ReactNode;
  control: ReactNode;
  command?: CommandId;
}) {
  return (
    <div
      className="group/row flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3"
      data-keybinding={command}
    >
      <div className="grid min-w-0 flex-1 basis-48 gap-1">
        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
          {title}
          {badge}
        </div>
        {description && (
          <div className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            {description}
          </div>
        )}
      </div>
      <div className="ml-auto flex min-w-0 items-center justify-end gap-1.5">
        {control}
      </div>
    </div>
  );
}

function KeybindingRow({
  command,
  resolved,
  custom,
  desktop,
  onAssign,
  onReset,
}: {
  command: CommandInfo;
  resolved: ResolvedKeybindings;
  custom: boolean;
  desktop: boolean;
  onAssign: (binding: string) => void;
  onReset: () => void;
}) {
  const current = resolved[command.id];
  const keys = formatBinding(current, mac);
  // The keys pressed, waiting for Save; undefined when nothing was pressed.
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const [editing, setEditing] = useState(false);
  const [recording, setRecording] = useState(false);
  const pill = useRef<HTMLButtonElement>(null);
  const problem = draft
    ? bindingProblem(draft, { mac, desktop }, command.id)
    : null;
  const takenFrom = draft
    ? commandsUsing(resolved, draft, command.id).filter(commandOffered)
    : [];

  const finish = () => {
    flushSync(() => {
      setDraft(undefined);
      setEditing(false);
      setRecording(false);
    });
    pill.current?.focus();
  };
  const save = () => {
    if (!draft || problem?.blocking) return;
    onAssign(draft);
    finish();
  };
  const record = (event: KeyboardEvent<HTMLInputElement>) => {
    const plain =
      !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    // Tab still moves on, so the keyboard never gets stuck here.
    if (
      event.key === "Tab" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    )
      return;
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape" && plain) {
      finish();
      return;
    }
    if (event.key === "Enter" && plain && draft && !recording) {
      save();
      return;
    }
    const pressed = bindingFromEvent(event.nativeEvent, mac);
    // Only modifiers so far: keep listening.
    if (!pressed) return;
    if (pressed === current) {
      finish();
      return;
    }
    setDraft(pressed);
    setRecording(false);
  };

  let description: ReactNode = command.description;
  if (draft && problem)
    description = (
      <Warning blocking={problem.blocking}>{problem.message}</Warning>
    );
  else if (draft && takenFrom.length)
    description = (
      <Warning>
        {formatBinding(draft, mac)} is the shortcut for{" "}
        {takenFrom.map(commandLabel).join(", ")}.{" "}
        {current
          ? `Saving swaps them: ${takenFrom.map(commandLabel).join(", ")} gets ${keys}.`
          : "Saving moves it here."}
      </Warning>
    );
  else if (!current && !draft)
    description = "No shortcut. Click Unassigned to set one.";

  const showField = editing || draft !== undefined;
  return (
    <Row
      command={command.id}
      title={command.label}
      badge={
        custom && (
          <span className="rounded-full border px-1.5 py-px text-[10px] leading-4 font-medium text-muted-foreground">
            Custom
          </span>
        )
      }
      description={description}
      control={
        <>
          {custom && !showField && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Reset ${command.label} to its default`}
                  className="text-muted-foreground"
                  onClick={() => {
                    onReset();
                    // The button goes with the change; the keys keep focus.
                    pill.current?.focus();
                  }}
                >
                  <RotateCcw />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                Reset to {formatBinding(defaultBinding(command.id, mac), mac)}
              </TooltipContent>
            </Tooltip>
          )}
          {draft !== undefined && (
            <Button
              size="sm"
              disabled={!!problem?.blocking}
              // Keeps the field focused, so Esc still cancels after a miss.
              onMouseDown={(e) => e.preventDefault()}
              onClick={save}
            >
              Save
            </Button>
          )}
          {showField ? (
            <Input
              autoFocus
              readOnly
              {...{ [KEEP_ESCAPE]: "" }}
              aria-label={`New shortcut for ${command.label}`}
              aria-invalid={problem?.blocking || undefined}
              value={recording || !draft ? "" : formatBinding(draft, mac)}
              placeholder={recording ? "Press shortcut" : keys || "Unassigned"}
              className="h-8 w-40 font-mono text-xs md:text-xs"
              onFocus={() => setRecording(true)}
              onBlur={() => {
                setRecording(false);
                if (draft === undefined) setEditing(false);
              }}
              onClick={() => setRecording(true)}
              onKeyDown={record}
            />
          ) : (
            <button
              ref={pill}
              type="button"
              aria-label={`Change shortcut for ${command.label}: ${keys || "Unassigned"}`}
              className="inline-flex h-8 min-w-12 cursor-pointer items-center justify-center rounded-md border border-transparent px-2 outline-none transition-colors hover:border-border hover:bg-accent focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              onClick={() => {
                setEditing(true);
                setRecording(true);
              }}
            >
              {keys ? (
                <kbd className="text-xs">{keys}</kbd>
              ) : (
                <span className="text-sm text-muted-foreground">
                  Unassigned
                </span>
              )}
            </button>
          )}
        </>
      }
    />
  );
}

function Warning({
  blocking = false,
  children,
}: {
  blocking?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      role="status"
      className={cn(
        "inline-flex items-start gap-1.5",
        blocking ? "text-destructive" : "text-foreground",
      )}
    >
      <AlertTriangle aria-hidden className="mt-px size-3.5 shrink-0" />
      <span>{children}</span>
    </span>
  );
}
