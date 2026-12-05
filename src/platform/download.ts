// Downloads made by the browser, as a link the page clicks.
import { noteBackup } from "../storage/storageStatus";
/** Downloads a backup and remembers when, for Settings → Storage and backup. */
export function downloadBackup(json: string) {
  download("faden-workspace.json", json, "application/json");
  noteBackup();
}
export function download(
  name: string,
  content: string,
  type = "text/markdown",
) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
