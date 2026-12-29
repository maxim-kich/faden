// Keyboard shortcuts the writer can change in Settings → Keybindings.
//
// A binding is stored as text such as "mod+shift+f": modifiers in a fixed
// order, then one key. "mod" is ⌘ on a Mac and Ctrl elsewhere, so a backup
// moved between computers keeps meaning the same keys. "ctrl" on a Mac is
// the Control key. ("meta" is read but not recorded.)
//
// Settings keep only the commands the writer changed; `null` means the
// command has no shortcut. Everything else uses the defaults below.
import { flagOn, type Flag } from "./flags";
import { mac } from "./platform";

export type CommandId =
  | "settings"
  | "quickOpen"
  | "goBack"
  | "save"
  | "find"
  | "replace"
  | "replaceAll"
  | "link"
  | "comment"
  | "focusMode"
  | "dictation"
  | "dictationHere"
  | "dictationLanguage"
  | "dictationAccept"
  | "dictationDecline"
  | "history"
  | "previousFile"
  | "nextFile";

export type KeybindingOverrides = Partial<Record<CommandId, string | null>>;
export type ResolvedKeybindings = Record<CommandId, string | null>;

export type KeybindingGroup = "General" | "Find" | "Writing";

export type CommandInfo = {
  id: CommandId;
  label: string;
  group: KeybindingGroup;
  description?: string;
  /** The default on a Mac and elsewhere. */
  defaults: { mac: string; other: string };
  /** Only offered when this flag is on. */
  flag?: Flag;
};

const same = (key: string) => ({ mac: key, other: key });

export const COMMANDS: CommandInfo[] = [
  {
    id: "settings",
    label: "Open Settings",
    group: "General",
    defaults: same("mod+,"),
  },
  {
    id: "quickOpen",
    label: "Go to file",
    group: "General",
    defaults: same("mod+o"),
  },
  {
    id: "goBack",
    label: "Go back",
    group: "General",
    description: "To the file you had open before.",
    // ⌥← moves the caret by a word on a Mac.
    defaults: { mac: "mod+[", other: "alt+arrowleft" },
  },
  {
    id: "save",
    label: "Save file",
    group: "General",
    description:
      "In the desktop app, saves the file to disk. In the browser, makes sure your writing is saved here.",
    defaults: same("mod+s"),
  },
  {
    id: "find",
    label: "Find in document",
    group: "Find",
    defaults: same("mod+f"),
  },
  {
    id: "replace",
    label: "Find and replace",
    group: "Find",
    // ⌘H hides the app on a Mac.
    defaults: { mac: "mod+alt+f", other: "mod+h" },
  },
  {
    id: "replaceAll",
    label: "Replace in all files",
    group: "Find",
    defaults: same("mod+shift+h"),
  },
  {
    id: "link",
    label: "Insert link",
    group: "Writing",
    defaults: same("mod+k"),
  },
  {
    id: "comment",
    label: "Add comment",
    group: "Writing",
    description: "On the selected passage, in the visual editor.",
    defaults: same("mod+alt+m"),
    flag: "comments",
  },
  {
    id: "focusMode",
    label: "Focus mode",
    group: "Writing",
    defaults: same("mod+shift+f"),
  },
  {
    id: "dictation",
    label: "Start or stop dictation",
    group: "Writing",
    defaults: same("mod+shift+d"),
    flag: "dictation",
  },
  {
    id: "dictationHere",
    label: "Dictate from the caret",
    group: "Writing",
    defaults: same("mod+shift+enter"),
    flag: "dictation",
  },
  {
    id: "dictationLanguage",
    label: "Next dictation language",
    group: "Writing",
    defaults: same("mod+shift+l"),
    flag: "dictation",
  },
  // These two only have their keys while dictated words are open, and then
  // go before whatever else has them (ui/dictationScreen.tsx).
  {
    id: "dictationAccept",
    label: "Accept dictated words",
    group: "Writing",
    defaults: same("mod+enter"),
    flag: "dictation",
  },
  {
    id: "dictationDecline",
    label: "Decline dictated words",
    group: "Writing",
    defaults: same("escape"),
    flag: "dictation",
  },
  {
    id: "history",
    label: "Version history",
    group: "Writing",
    defaults: same("mod+alt+shift+h"),
  },
  {
    id: "previousFile",
    label: "Previous file",
    group: "Writing",
    description: "In a Scroll: the start of the file before the one you're in.",
    defaults: same("mod+alt+arrowup"),
  },
  {
    id: "nextFile",
    label: "Next file",
    group: "Writing",
    description: "In a Scroll: the start of the file after the one you're in.",
    defaults: same("mod+alt+arrowdown"),
  },
];

/** Flags that are on, whose commands the writer has turned off in Settings. */
const turnedOff = new Set<Flag>();

/** Whether the command is there to use. One behind a flag that is off, or
 *  turned off in Settings, keeps the keys the writer gave it, but takes none
 *  from the others. */
export const commandOffered = (id: CommandId) => {
  const flag = info(id).flag;
  return !flag || (flagOn(flag) && !turnedOff.has(flag));
};

const COMMAND_IDS = new Set<string>(COMMANDS.map((c) => c.id));
const info = (id: CommandId) => COMMANDS.find((c) => c.id === id)!;

/** Shortcuts that can't be changed: the editor's own, and the way out of
 *  custom CSS that hides things. Each blocks the same keys for commands. */
export type FixedShortcut = {
  label: string;
  group: "General" | "Editor";
  description?: string;
  /** Shown in the list; `keys` are what it takes, if it keeps any from
   *  other shortcuts. */
  display?: { mac: string; other: string };
  keys: string[];
  /** Only on a Mac, or only elsewhere. */
  only?: "mac" | "other";
  /** What it does, for "The editor uses ⌘B for …"; the label otherwise. */
  purpose?: string;
};

export const FIXED_SHORTCUTS: FixedShortcut[] = [
  {
    label: "Turn off custom CSS",
    group: "General",
    description:
      "Fixed, so it always works when a style hides the way back to Settings.",
    keys: ["mod+shift+,"],
    purpose: "turning off custom CSS",
  },
  {
    label: "Move a file or folder up or down",
    group: "General",
    description: "When its row in the file list is focused.",
    display: { mac: "⌥↑ or ⌥↓", other: "Alt+↑ or Alt+↓" },
    // Only on a focused row, so other shortcuts may use these keys too.
    keys: [],
  },
  { label: "Undo", group: "Editor", keys: ["mod+z"] },
  { label: "Redo", group: "Editor", keys: ["mod+shift+z"], only: "mac" },
  {
    label: "Redo",
    group: "Editor",
    keys: ["mod+y", "mod+shift+z"],
    only: "other",
  },
  { label: "Select all", group: "Editor", keys: ["mod+a"] },
  { label: "Copy", group: "Editor", keys: ["mod+c"] },
  { label: "Cut", group: "Editor", keys: ["mod+x"] },
  { label: "Paste", group: "Editor", keys: ["mod+v"] },
  { label: "Bold", group: "Editor", keys: ["mod+b"] },
  { label: "Italic", group: "Editor", keys: ["mod+i"] },
  { label: "Underline", group: "Editor", keys: ["mod+u"] },
  { label: "Strikethrough", group: "Editor", keys: ["mod+shift+s"] },
  { label: "Inline code", group: "Editor", keys: ["mod+e"] },
  {
    label: "Heading 1 to 6",
    group: "Editor",
    display: { mac: "⌘⌥1 – ⌘⌥6", other: "Ctrl+Alt+1 – Ctrl+Alt+6" },
    keys: [1, 2, 3, 4, 5, 6].map((n) => `mod+alt+${n}`),
  },
  { label: "Body text", group: "Editor", keys: ["mod+alt+0"] },
  { label: "Bulleted list", group: "Editor", keys: ["mod+shift+8"] },
  { label: "Numbered list", group: "Editor", keys: ["mod+shift+7"] },
  { label: "Quote", group: "Editor", keys: ["mod+shift+b"] },
  { label: "Code block", group: "Editor", keys: ["mod+alt+c"] },
  {
    label: "Open the link at the caret",
    group: "Editor",
    keys: ["mod+enter"],
    purpose: "opening links",
  },
];

/** Shortcuts outside the editor that a mounted list item also takes. */
const EDITOR_ONLY_KEYS = ["mod+backspace", "mod+delete", "mod+shift+9"];

export function fixedShortcuts(mac: boolean): FixedShortcut[] {
  return FIXED_SHORTCUTS.filter(
    (f) => !f.only || f.only === (mac ? "mac" : "other"),
  );
}

// Keys the browser or the system keeps for itself: a page never sees them.
const BROWSER_RESERVED = [
  "mod+n",
  "mod+shift+n",
  "mod+t",
  "mod+shift+t",
  "mod+w",
  "mod+shift+w",
  "ctrl+tab",
  "ctrl+shift+tab",
  "mod+tab",
  "mod+shift+tab",
];
const MAC_RESERVED = [
  "mod+q",
  "mod+h",
  "mod+alt+h",
  "mod+m",
  "mod+tab",
  "mod+space",
  "ctrl+space",
  "mod+`",
];
const OTHER_RESERVED = ["mod+shift+q", "alt+f4", "alt+tab"];
// With ⌥, and ⇧ or not, these go by words on a Mac.
const MAC_WORD_KEYS = ["arrowleft", "arrowright", "backspace", "delete"];
// The desktop window's own menu: quit, close, hide, minimize.
const DESKTOP_RESERVED_OTHER = ["mod+w"];

const MODIFIERS = ["mod", "ctrl", "meta", "alt", "shift"] as const;
type Modifier = (typeof MODIFIERS)[number];

export type Parsed = { mods: Set<Modifier>; key: string };

const NAMED_KEYS = new Set([
  "enter",
  "tab",
  "space",
  "backspace",
  "delete",
  "escape",
  "home",
  "end",
  "pageup",
  "pagedown",
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
  "insert",
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
]);

/** Splits "mod+shift+f"; null when it isn't a binding. "+" itself is "plus". */
export function parseBinding(binding: string): Parsed | null {
  if (typeof binding !== "string" || binding.length > 40) return null;
  const parts = binding.toLowerCase().split("+");
  const key = parts.pop();
  if (!key) return null;
  const mods = new Set<Modifier>();
  for (const part of parts) {
    if (!MODIFIERS.includes(part as Modifier) || mods.has(part as Modifier))
      return null;
    mods.add(part as Modifier);
  }
  if (!(NAMED_KEYS.has(key) || key === "plus" || [...key].length === 1))
    return null;
  return { mods, key };
}

/** The binding in its one written form: modifiers in a fixed order. */
export function normalizeBinding(binding: string): string | null {
  const parsed = parseBinding(binding);
  if (!parsed) return null;
  return [...MODIFIERS.filter((m) => parsed.mods.has(m)), parsed.key].join("+");
}

// What US keys type, by position, for keys pressed with Shift or Alt.
const CODE_KEYS: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
  Space: "space",
};

type KeyEventLike = Pick<
  KeyboardEvent,
  "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"
>;

/**
 * The key of a key press, the same way for recording and for matching:
 * Latin letters as typed; other letters, and letters Alt changed (⌥F types
 * ƒ on a Mac), by position; punctuation as typed unless Shift or Alt
 * changed it. Null for a modifier on its own.
 */
export function eventKey(event: KeyEventLike): string | null {
  const { key, code } = event;
  if (["Control", "Meta", "Alt", "Shift", "OS", "AltGraph"].includes(key))
    return null;
  if (key === " " || code === "Space") return "space";
  if (key === "+" && !event.shiftKey && !event.altKey) return "plus";
  const lower = key.toLowerCase();
  if (NAMED_KEYS.has(lower)) return lower;
  if (key === "Esc") return "escape";
  if (/^[a-z]$/i.test(key)) return lower;
  const changed = event.shiftKey || event.altKey;
  if ([...key].length === 1 && !/\p{L}/u.test(key) && !changed) return key;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return code.slice(6);
  if (CODE_KEYS[code]) return CODE_KEYS[code];
  if ([...key].length === 1) return lower;
  return null;
}

/** The binding a key press makes; null while only modifiers are down. */
export function bindingFromEvent(
  event: KeyEventLike,
  mac: boolean,
): string | null {
  const key = eventKey(event);
  if (!key) return null;
  const mods: Modifier[] = [];
  // Away from a Mac, the Windows or Super key counts as Ctrl, as it always
  // has in Faden: the system takes most of its own combinations anyway.
  if (mac ? event.metaKey : event.ctrlKey || event.metaKey) mods.push("mod");
  if (mac && event.ctrlKey) mods.push("ctrl");
  if (event.altKey) mods.push("alt");
  if (event.shiftKey) mods.push("shift");
  return [...mods, key].join("+");
}

export function matchesBinding(
  event: KeyEventLike,
  binding: string | null | undefined,
  mac: boolean,
): boolean {
  if (!binding) return false;
  const pressed = bindingFromEvent(event, mac);
  return !!pressed && pressed === normalizeBinding(binding);
}

const MAC_SYMBOLS: Record<Modifier, string> = {
  mod: "⌘",
  ctrl: "⌃",
  meta: "⌘",
  alt: "⌥",
  shift: "⇧",
};
const OTHER_NAMES: Record<Modifier, string> = {
  mod: "Ctrl",
  ctrl: "Ctrl",
  meta: "Meta",
  alt: "Alt",
  shift: "Shift",
};
const KEY_LABELS: Record<string, string> = {
  enter: "Enter",
  tab: "Tab",
  space: "Space",
  backspace: "Backspace",
  delete: "Delete",
  escape: "Esc",
  home: "Home",
  end: "End",
  pageup: "Page Up",
  pagedown: "Page Down",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  insert: "Insert",
  plus: "+",
};

/** "⌘⇧F" on a Mac, "Ctrl+Shift+F" elsewhere; "" for no binding. */
export function formatBinding(
  binding: string | null | undefined,
  mac: boolean,
): string {
  const parsed = binding ? parseBinding(binding) : null;
  if (!parsed) return "";
  const key =
    KEY_LABELS[parsed.key] ??
    (/^f\d+$/.test(parsed.key)
      ? parsed.key.toUpperCase()
      : parsed.key.toUpperCase());
  const mods = MODIFIERS.filter((m) => parsed.mods.has(m)).map((m) =>
    mac ? MAC_SYMBOLS[m] : OTHER_NAMES[m],
  );
  return mac ? [...mods, key].join("") : [...mods, key].join("+");
}

export function defaultBinding(id: CommandId, mac: boolean): string {
  const d = info(id).defaults;
  return mac ? d.mac : d.other;
}

/**
 * The binding of every command. A changed command wins over another
 * command's default on the same keys; that one is left without. A command
 * that isn't offered comes last, and gets only keys nothing else uses.
 */
export function resolveKeybindings(
  overrides: KeybindingOverrides | undefined,
  mac: boolean,
): ResolvedKeybindings {
  const result = {} as ResolvedKeybindings;
  const taken = new Set<string>();
  for (const offered of [true, false]) {
    const commands = COMMANDS.filter((c) => commandOffered(c.id) === offered);
    for (const c of commands) {
      if (!overrides || !(c.id in overrides)) continue;
      const value = overrides[c.id];
      const key = value ? normalizeBinding(value) : null;
      result[c.id] = key && !taken.has(key) ? key : null;
      if (result[c.id]) taken.add(result[c.id]!);
    }
    for (const c of commands) {
      if (c.id in result) continue;
      const key = defaultBinding(c.id, mac);
      result[c.id] = taken.has(key) ? null : key;
      taken.add(key);
    }
  }
  return result;
}

/** Drops unknown commands and unreadable bindings; undefined when empty. */
export function sanitizeKeybindings(
  value: unknown,
): KeybindingOverrides | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const result: KeybindingOverrides = {};
  for (const [id, binding] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (!COMMAND_IDS.has(id)) continue;
    if (binding === null) result[id as CommandId] = null;
    else if (typeof binding === "string") {
      const key = normalizeBinding(binding);
      if (key) result[id as CommandId] = key;
    }
  }
  return Object.keys(result).length ? result : undefined;
}

/** Whether the command's binding differs from its default. */
export function isCustom(
  overrides: KeybindingOverrides | undefined,
  id: CommandId,
  mac: boolean,
): boolean {
  if (!overrides || !(id in overrides)) return false;
  const value = overrides[id];
  return (value ? normalizeBinding(value) : null) !== defaultBinding(id, mac);
}

/** Commands other than `id` that use these keys now. */
export function commandsUsing(
  resolved: ResolvedKeybindings,
  binding: string,
  except?: CommandId,
): CommandId[] {
  const key = normalizeBinding(binding);
  return COMMANDS.filter(
    (c) => c.id !== except && key && resolved[c.id] === key,
  ).map((c) => c.id);
}

/**
 * Gives a command new keys. A command that had them takes this command's
 * old keys instead, so the two swap and no command is left without.
 * (`null` leaves the command without keys; Settings no longer offers it,
 * but a backup may hold it.)
 *
 * Without old keys to swap, the other command is left without, and Settings
 * says so first. It can't say so for a command that isn't offered, so that
 * one gets its own default, or else this command's, if either is free.
 */
export function assignBinding(
  overrides: KeybindingOverrides | undefined,
  id: CommandId,
  binding: string | null,
  mac: boolean,
): KeybindingOverrides | undefined {
  const resolved = resolveKeybindings(overrides, mac);
  const next: KeybindingOverrides = { ...overrides };
  const set = (command: CommandId, key: string | null) => {
    if (key === defaultBinding(command, mac)) delete next[command];
    else next[command] = key;
  };
  const key = binding ? normalizeBinding(binding) : null;
  const moved: CommandId[] = [];
  if (key)
    for (const other of commandsUsing(resolved, key, id))
      if (resolved[id] || commandOffered(other)) set(other, resolved[id]);
      else {
        delete next[other];
        moved.push(other);
      }
  set(id, key);
  for (const other of moved) {
    const now = resolveKeybindings(next, mac);
    const spare = defaultBinding(id, mac);
    if (!now[other] && !commandsUsing(now, spare).length) set(other, spare);
  }
  return sanitizeKeybindings(next);
}

export function resetBinding(
  overrides: KeybindingOverrides | undefined,
  id: CommandId,
  mac: boolean,
): KeybindingOverrides | undefined {
  return assignBinding(overrides, id, defaultBinding(id, mac), mac);
}

export type BindingProblem = { message: string; blocking: boolean };

/**
 * Why these keys can't be (or shouldn't be) a command's shortcut; null when
 * they can. Another command on the same keys isn't a problem here: saving
 * moves them (see `assignBinding`). A command may always have its own
 * default, also where that is otherwise kept.
 */
export function bindingProblem(
  binding: string,
  { mac, desktop }: { mac: boolean; desktop: boolean },
  id?: CommandId,
): BindingProblem | null {
  const parsed = parseBinding(binding);
  const key = normalizeBinding(binding);
  if (!parsed || !key)
    return { message: "Faden can’t read this key.", blocking: true };
  if (id && key === defaultBinding(id, mac)) return null;
  const label = formatBinding(key, mac);
  const fixed = fixedShortcuts(mac).find((f) => f.keys.includes(key));
  if (fixed)
    return {
      message:
        fixed.group === "Editor"
          ? `The editor uses ${label} for ${fixed.purpose ?? fixed.label.toLowerCase()}. Choose another.`
          : `${label} is kept for ${fixed.purpose ?? fixed.label.toLowerCase()}. Choose another.`,
      blocking: true,
    };
  if (EDITOR_ONLY_KEYS.includes(key))
    return {
      message: `The editor uses ${label}. Choose another.`,
      blocking: true,
    };
  const system = mac ? MAC_RESERVED : OTHER_RESERVED;
  if (system.includes(key))
    return {
      message: `${mac ? "macOS" : "The system"} keeps ${label} for itself, so Faden never sees it.`,
      blocking: true,
    };
  if (
    desktop
      ? !mac && DESKTOP_RESERVED_OTHER.includes(key)
      : BROWSER_RESERVED.includes(key)
  )
    return {
      message: desktop
        ? `The window keeps ${label} for itself, so Faden never sees it.`
        : `Your browser keeps ${label} for itself, so Faden never sees it. The desktop app can use it.`,
      blocking: true,
    };
  const command =
    parsed.mods.has("mod") ||
    parsed.mods.has("ctrl") ||
    parsed.mods.has("meta");
  const typing = !NAMED_KEYS.has(parsed.key) || parsed.key === "space";
  const fkey = /^f\d+$/.test(parsed.key);
  const words = mac && MAC_WORD_KEYS.includes(parsed.key);
  // Without ⌘/Ctrl only Alt with a key that doesn't type (Alt+←), or an
  // F key, leaves typing and selecting alone.
  if (!command && !fkey && (typing || words || !parsed.mods.has("alt")))
    return {
      message: `${label} types or moves the caret. Add ${mac ? "⌘" : "Ctrl"} to it.`,
      blocking: true,
    };
  if (parsed.key === "escape" && !command)
    return {
      message: "Esc closes menus and dialogs. Choose another.",
      blocking: true,
    };
  return null;
}

export function commandLabel(id: CommandId): string {
  return info(id).label;
}

// The bindings in use, for the key handlers and every label that shows a
// shortcut. The app sets them from its settings.
let activeMac = mac;
let activeOverrides: KeybindingOverrides | undefined;
let active: ResolvedKeybindings = resolveKeybindings(undefined, mac);
const listeners = new Set<() => void>();

export function setActiveKeybindings(
  overrides: KeybindingOverrides | undefined,
  mac: boolean,
) {
  activeOverrides = overrides;
  const next = resolveKeybindings(overrides, mac);
  if (activeMac === mac && JSON.stringify(next) === JSON.stringify(active))
    return;
  active = next;
  activeMac = mac;
  for (const notify of listeners) notify();
}

/** Offers the commands behind a flag, or puts them away: the writer's own
 *  switch for them in Settings. */
export function offerCommands(flag: Flag, offered: boolean) {
  if (offered) turnedOff.delete(flag);
  else turnedOff.add(flag);
  setActiveKeybindings(activeOverrides, activeMac);
}

export const activeKeybindings = () => active;

export function subscribeKeybindings(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

/** Whether a key press is the command's shortcut now. */
export function isCommand(event: KeyEventLike, id: CommandId): boolean {
  return matchesBinding(event, active[id], activeMac);
}
