// What the screen says about a language to dictate in and its download.
import { useSyncExternalStore } from "react";
import { spokenLanguage } from "../core/spokenText";
import type { DownloadProblem, LanguageState, Voice } from "../platform/voice";

export const useLanguage = (voice: Voice, code: string) =>
  useSyncExternalStore(voice.subscribe, () => voice.language(code));

const PROBLEMS: Record<DownloadProblem, string> = {
  network: "The download stopped. Check your connection, then try again.",
  unavailable: "It can’t be downloaded right now. Try again later.",
  damaged: "The download arrived damaged. Try again.",
  full: "There isn’t enough space on this device. Free some, then try again.",
};

/** How far it is on this device, and how much space that takes. */
export function languageProgress(
  voice: Voice,
  code: string,
  state: LanguageState | null,
): string {
  if (!state) return "Not available here";
  const size = megabytes(state);
  switch (state.state) {
    case "ready": {
      // One file for all of them, not one each.
      const others = names(voice.together(code));
      return others ? `${size} together with ${others}` : size;
    }
    case "available":
      return `${size} to download`;
    case "downloading":
      return downloading(state);
    case "failed":
      return `${PROBLEMS[state.why]} ${size} to download.`;
  }
}
/** The same of the file, for all its languages at once. */
export function fileProgress(state: LanguageState | null): string {
  if (!state) return "Not available here";
  if (state.state === "ready") return "Already on this device";
  if (state.state === "downloading") return downloading(state);
  return `${megabytes(state)}, one download`;
}
const downloading = (state: LanguageState & { state: "downloading" }) =>
  `Downloading ${Math.round(state.progress * 100)}% of ${megabytes(state)}`;
export const megabytes = ({ size }: { size: number }) =>
  `${Math.max(1, Math.round(size / 1e6))} MB`;

/** "Français", or "Українська and Русский". */
function names(codes: string[]) {
  const all = codes.map((code) => spokenLanguage(code).name);
  const last = all.pop() ?? "";
  return all.length ? `${all.join(", ")} and ${last}` : last;
}
/** "Français comes with it.", or "" when nothing does. */
export function comesWith(voice: Voice, code: string): string {
  const others = voice.together(code);
  if (!others.length) return "";
  return `${names(others)} ${others.length > 1 ? "come" : "comes"} with it.`;
}
