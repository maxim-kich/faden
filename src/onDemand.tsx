// Parts a writer doesn't need to start typing, kept out of the initial load.
// They are small, so each loads by itself once the page is idle: opened by a
// shortcut a moment later, they still appear at once.
import { type ComponentType } from "react";
import { lazyPart } from "./lazyPart";

function part<C extends ComponentType<any>>(
  load: () => Promise<C>,
  name?: string,
) {
  return lazyPart<C>(async () => ({ default: await load() }), {
    idle: true,
    name,
  });
}

// The version history panel, and the version shown in the writing area.
const history = () => import("./HistoryPanel");
export const HistoryPanel = part(
  async () => (await history()).default,
  "Version history",
);
export const VersionPreview = part(
  async () => (await history()).VersionPreview,
);

// The Scroll's rail, and its step to the file before or after.
const rail = () => import("./ui/ScrollRail");
export const ScrollRail = part(async () => (await rail()).default);
type Step = typeof import("./ui/ScrollRail").stepScroll;
export const stepScroll = (...to: Parameters<Step>) =>
  void rail().then(
    (m) => m.stepScroll(...to),
    () => {},
  );

// The search and list in Open a file, Insert link and Move.
export const SearchList = part(
  async () => (await import("./SearchList")).default,
  "The file list",
);

// The panels the word count and writing statistics open.
const goals = () => import("./GoalsPanels");
export const DocumentPanel = part(
  async () => (await goals()).DocumentPanel,
  "The word count",
);
export const StatsPanel = part(
  async () => (await goals()).StatsPanel,
  "Writing statistics",
);
