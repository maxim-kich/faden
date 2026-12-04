import type { Commit, RestoreCopy, RestoreCopyInfo } from "./historyStorage";
export type DesktopFile = {
  handle: string;
  name: string;
  relativePath: string;
  content: string;
  hash: string;
};
export interface DesktopBridge {
  /** Whether the window opened in dark; see public/first-paint.js. */
  startDark: boolean;
  /** FADEN_FLAGS when the app was started; see flags.ts. */
  flags?: string;
  onBeforeClose(callback: () => void): () => void;
  /** A save is taking too long: whether to close anyway. `unsaved` says if
   *  the writing itself isn't saved yet; `files` are the handles of the files
   *  on disk that aren't, as far as they are known. */
  askToClose(unsaved: boolean, files: (string | undefined)[]): Promise<boolean>;
  confirmClose(): Promise<void>;
  /** The window stays open after all, and so does the app. */
  stayOpen(): Promise<void>;
  /** The saved workspace and the history records it names, read together. */
  readSaved(): Promise<{
    workspace: unknown;
    history: [string, unknown][];
  }>;
  /** Saves the workspace with its new history records; see historyStorage.ts. */
  commitWorkspace(commit: Omit<Commit, "keep">): Promise<void>;
  /** Writes an automatic backup in the data folder (desktop/backups.js);
   *  none in a session that saves the old way, which it says. */
  writeBackup(json: string): Promise<void | "saved the old way">;
  /** The writing in each automatic backup newer than workspace.json (or
   *  each, if there is none), newest first. */
  newerBackups(): Promise<unknown[]>;
  /** Copies of workspaces a restore replaced; see historyStorage.ts. */
  keepRestoreCopy(copy: RestoreCopy): Promise<void>;
  markRestoreCopyKept(id: string): Promise<void>;
  discardRestoreCopy(id: string): Promise<void>;
  pruneRestoreCopies(): Promise<void>;
  listRestoreCopies(): Promise<RestoreCopyInfo[]>;
  readRestoreCopy(id: string): Promise<unknown>;
  pickFiles(): Promise<DesktopFile[]>;
  pickFolder(): Promise<DesktopFile[]>;
  saveFile(
    handle: string,
    content: string,
    hash: string,
  ): Promise<{ hash: string }>;
  saveAs(name: string, content: string): Promise<DesktopFile | null>;
  /** Exports (desktop/export.js): the path saved to, or null if cancelled. */
  exportFile(name: string, data: Uint8Array | string): Promise<string | null>;
  exportPdf(name: string, html: string): Promise<string | null>;
  setFullScreen?(on: boolean): Promise<void>;
  isFullScreen?(): Promise<boolean>;
  onFullScreenChange?(callback: (on: boolean) => void): () => void;
}
declare global {
  interface Window {
    fadenDesktop?: DesktopBridge;
  }
}
export const desktop = window.fadenDesktop;
