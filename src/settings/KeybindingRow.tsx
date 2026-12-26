// One shortcut's row, in Settings → Keybindings and in the section of what it
// belongs to: clicking the shortcut records a new one, and a changed one can
// be reset to its default. The logic lives in keybindings.ts.
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { AlertTriangle, RotateCcw } from "lucide-react";
import {
  assignBinding,
  bindingFromEvent,
  bindingProblem,
  commandLabel,
  commandOffered,
  commandsUsing,
  formatBinding,
  isCustom,
  defaultBinding,
  resetBinding,
  resolveKeybindings,
  type CommandId,
  type CommandInfo,
  type KeybindingOverrides,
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

/** Esc on an element with this attribute is the element's, not the dialog's. */
export const KEEP_ESCAPE = "data-keep-escape";

export function Row({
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

/** The writer's shortcuts, and what saves a change to them. */
export type KeybindingsProps = {
  keybindings: KeybindingOverrides | undefined;
  desktop: boolean;
  onChange: (next: KeybindingOverrides | undefined) => void;
};

export function KeybindingRow({
  command,
  keybindings,
  desktop,
  onChange,
}: KeybindingsProps & { command: CommandInfo }) {
  const resolved = resolveKeybindings(keybindings, mac);
  const custom = isCustom(keybindings, command.id, mac);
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
    onChange(assignBinding(keybindings, command.id, draft, mac));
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
                    onChange(resetBinding(keybindings, command.id, mac));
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
