// The shortcuts in use, for labels that show them: menus, tooltips, hints.
import { useSyncExternalStore } from "react";
import {
  activeKeybindings,
  formatBinding,
  subscribeKeybindings,
  type CommandId,
  type ResolvedKeybindings,
} from "./keybindings";
import { mac } from "./platform";

export function useKeybindings(): ResolvedKeybindings {
  return useSyncExternalStore(subscribeKeybindings, activeKeybindings);
}

/** "⌘F" or "Ctrl+F" for the command now; "" when it has no shortcut. */
export function useShortcutLabel(id: CommandId): string {
  return formatBinding(useKeybindings()[id], mac);
}

/** "Name (⌘F)", or just the name when the command has no shortcut. */
export function withShortcut(name: string, label: string): string {
  return label ? `${name} (${label})` : name;
}
