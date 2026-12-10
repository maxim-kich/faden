import { flagOn } from "../flags";
import type { Settings } from "../types";

/**
 * Whether clicking a folder's name opens it as a Scroll: the writer's
 * switch in Settings → Appearance, while the flag `scrolls` is on.
 */
export const scrollsOn = (settings: Settings | undefined): boolean =>
  flagOn("scrolls") && !!settings?.scrolls;
