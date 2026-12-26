// What the screen says about a language to dictate in and its download.
import { spokenLanguage } from "../core/spokenText";
import type { DownloadProblem, LanguageState, Voice } from "../platform/voice";

const PROBLEMS: Record<DownloadProblem, string> = {
  network: "The download stopped. Check your connection, then try again.",
  unavailable: "It can’t be downloaded right now. Try again later.",
  damaged: "The download arrived damaged. Try again.",
  full: "There isn’t enough space on this device. Free some, then try again.",
};

/** How far it is on this device; null once it is there. */
export function languageProgress(state: LanguageState | null): string | null {
  switch (state?.state) {
    case "ready":
      return null;
    case "available":
      return `${megabytes(state)} to download`;
    case "downloading":
      return `Downloading ${Math.round(state.progress * 100)}%`;
    case "failed":
      return PROBLEMS[state.why];
    default:
      return "Not available here";
  }
}
export const megabytes = ({ size }: { size: number }) =>
  `${Math.max(1, Math.round(size / 1e6))} MB`;

/** "Français comes with it.", or "" when nothing does. */
export function comesWith(voice: Voice, code: string): string {
  const names = voice.together(code).map((one) => spokenLanguage(one).name);
  if (!names.length) return "";
  const last = names.pop();
  return names.length
    ? `${names.join(", ")} and ${last} come with it.`
    : `${last} comes with it.`;
}
