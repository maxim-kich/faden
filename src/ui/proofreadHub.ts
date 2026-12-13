// What of AI proofreading is there from the start: a way to load the rest
// (proofreadScreen.tsx, with the engine) on first use, and to follow it once
// it is there. The buttons and the file panel's mark use only this, so a
// writer who never proofreads never downloads the rest.
import { useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/react";
import type { SourceHandle } from "../SourceEditor";
import type { WritingDoc } from "../types";
import { aiOn, subscribeAiOn } from "../platform/aiSwitch";

type Screen = typeof import("./proofreadScreen");

/** The engine's words (REFUSAL_TEXT.offline), for before it is loaded. */
export const OFFLINE = "Proofreading needs an internet connection.";

/** The open document's editor, as the proofreading screen reaches it. */
export type ProofreadView = { docId: string } & (
  { kind: "visual"; editor: Editor } | { kind: "source"; source: SourceHandle }
);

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
  /** Keeps the document's text now as a version in its History. */
  keepVersion(docId: string): void;
  /** Opens the open document's History. */
  openHistory(): void;
  /** Switches the open file to the Markdown source view. */
  openSource(): void;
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
  // Suggestions kept from before a reload come back at start
  // (proofreadScreen.tsx, restoreKept); with none kept, nothing more loads.
  // The check is a small part of its own, outside the first load.
  void import("../platform/proofreadStore")
    .then(({ anyKept }) => anyKept())
    .then(
      (some) => some && prefetchProofreading(),
      () => {},
    );
}

/** Loading the rest failed (offline before it was kept for offline use,
 *  say); the next try may work. */
let failed = false;
/** What the bar button says while loading fails. */
/** A proofread button's hover text: a word or two for its state. The
 *  whole reason it can't start is read out with the button. */
export const buttonTitle = (reason: string | null, failed = false) =>
  !reason
    ? failed
      ? "Try again"
      : "Proofread"
    : reason === OFFLINE
      ? "Offline"
      : reason.includes("progress")
        ? "Proofreading"
        : reason.includes("waiting for your decision")
          ? "Suggestions waiting"
          : reason.includes("nothing here to proofread")
            ? "Nothing to proofread"
            : "AI proofread";

export const LOAD_FAILED =
  "Proofreading couldn’t be loaded. Check your internet connection and try again.";

/** Loads the proofreading screen and its engine, once. */
export function loadProofreading(): Promise<Screen> {
  loading ??= import("./proofreadScreen").then(
    (part) => {
      screen = part;
      failed = false;
      part.onChange(changed);
      if (host) part.connect(host);
      changed();
      return part;
    },
    (error: unknown) => {
      loading = null;
      failed = true;
      changed();
      throw error;
    },
  );
  return loading;
}

/** Whether the last try to load the rest failed. */
export const loadFailed = () => failed;
/** Whether proofreading follows each edit of the file's text now
 *  (proofreadScreen's `followsTyping`); never before it is loaded. */
export const proofreadFollows = (docId: string) =>
  !!screen?.followsTyping(docId);

/** In the new look, whether proofreading's panel shows (its notes and
 *  review, where version history lies). A proofread started shows it;
 *  version history, find and the comments list put it away, and it puts
 *  them away (App.tsx). Its button in the views card toggles it. */
let panelShown = false;
export function showProofreadPanel(on: boolean) {
  if (panelShown === on) return;
  panelShown = on;
  changed();
}
/** Whether proofreading's panel shows, redrawn as it changes. */
export const useProofreadPanelShown = () =>
  useSyncExternalStore(subscribe, () => panelShown);

/** Starts a proofread of the selection or the whole open page. A failed
 *  load is said by the button (loadFailed), never thrown away. */
export const startProofreading = (whole: boolean, docId?: string) => {
  showProofreadPanel(true);
  startLoaded(whole, docId);
};
const startLoaded = (whole: boolean, docId?: string) =>
  void loadProofreading().then(
    (screen) => screen.startProofread({ whole, docId }),
    () => {},
  );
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

/** Whether AI proofreading is on (Settings → AI's switch); off, no
 *  proofread button shows. Suggestions already waiting still show. */
export const useAiOn = () => useSyncExternalStore(subscribeAiOn, aiOn);
