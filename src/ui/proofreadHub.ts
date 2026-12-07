// What of AI proofreading is there from the start: a way to load the rest
// (proofreadScreen.tsx, with the engine) on first use, and to follow it once
// it is there. The buttons and the file panel's mark use only this, so a
// writer who never proofreads never downloads the rest.
import { useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/react";
import type { SourceHandle } from "../SourceEditor";
import type { WritingDoc } from "../types";

type Screen = typeof import("./proofreadScreen");

/** Who receives the text. The only provider so far (src/platform/ai.ts). */
export const PROVIDER = "OpenRouter";
/** The engine's words (REFUSAL_TEXT.offline), for before it is loaded. */
export const OFFLINE = "Proofreading needs an internet connection.";

/** The open document's editor, as the proofreading screen reaches it. */
export type ProofreadView =
  { kind: "visual"; editor: Editor } | { kind: "source"; source: SourceHandle };

/** What the app gives proofreading: its documents and the open editor. */
export type ProofreadHost = {
  /** Every document now. */
  docs(): readonly WritingDoc[];
  /** Calls `changed` on every change of the documents, however it comes. */
  subscribeDocs(changed: () => void): () => void;
  openId(): string | null;
  /** The open document's editor, once it is ready. */
  view(): ProofreadView | null;
  /** Sets a closed document's Markdown to `after`, as an edit of the
   *  writer's, if it is still `before`. False when it isn't. */
  applyClosed(docId: string, before: string, after: string): boolean;
  openAiSettings(): void;
};

let screen: Screen | null = null;
let loading: Promise<Screen> | null = null;
let host: ProofreadHost | null = null;
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The app, once: the screen reaches the documents through it. */
export function setProofreadHost(next: ProofreadHost) {
  host = next;
  screen?.connect(next);
}

/** Loads the proofreading screen and its engine, once. */
export function loadProofreading(): Promise<Screen> {
  loading ??= import("./proofreadScreen").then(
    (part) => {
      screen = part;
      part.onChange(changed);
      if (host) part.connect(host);
      changed();
      return part;
    },
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

/** Starts a proofread of the selection or the whole open page. */
export const startProofreading = (whole: boolean) =>
  void loadProofreading().then((screen) => screen.startProofread({ whole }));
/** Fetches the rest before the click, so the proofread starts at once. */
export const prefetchProofreading = () =>
  void loadProofreading().catch(() => {});

/** The proofreading screen once loaded, else null; the caller redraws on
 *  every change of a proofread. */
export function useProofreading(): Screen | null {
  useSyncExternalStore(subscribe, () => version);
  return screen;
}

/** The proofreading screen once loaded, else null; changes only once. */
export function useProofreadingLoaded(): Screen | null {
  return useSyncExternalStore(subscribe, () => screen);
}

const online = () =>
  typeof navigator === "undefined" ? true : navigator.onLine;
function subscribeOnline(notify: () => void) {
  addEventListener("online", notify);
  addEventListener("offline", notify);
  return () => {
    removeEventListener("online", notify);
    removeEventListener("offline", notify);
  };
}
/** Whether the browser says it is online. */
export const useOnline = () => useSyncExternalStore(subscribeOnline, online);
