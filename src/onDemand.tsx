// Parts a writer doesn't need to start typing, kept out of the initial load.
// They are small, so each loads by itself once the page is idle: opened by a
// shortcut a moment later, they still appear at once.
import { type ComponentProps, type ComponentType } from "react";
import { lazyPart } from "./lazyPart";

function part<C extends ComponentType<any>>(load: () => Promise<C>) {
  return lazyPart<ComponentProps<C>>(async () => ({ default: await load() }), {
    idle: true,
    fallback: null,
  });
}

// The version history panel, and the version shown in the writing area.
const history = () => import("./HistoryPanel");
export const HistoryPanel = part(async () => (await history()).default);
export const VersionPreview = part(
  async () => (await history()).VersionPreview,
);

// The search and list in Open a file, Insert link and Move.
export const SearchList = part(
  async () => (await import("./SearchList")).default,
);

// The panels the word count and writing statistics open.
const goals = () => import("./GoalsPanels");
export const DocumentPanel = part(async () => (await goals()).DocumentPanel);
export const StatsPanel = part(async () => (await goals()).StatsPanel);
