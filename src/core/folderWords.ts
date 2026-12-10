// The words a writer reads for a folder: "folder", or "Scroll" when the
// writer opens folders as Scrolls (Settings → Appearance → Layout, while the
// `scrolls` flag is on). Only the words change: storage, code names and CSS
// classes keep "folder". No React, no screen, no platform: core messages
// take these words as an argument, and the screen gets them from
// src/ui/folderWords.tsx.

export type FolderWords = {
  /** Whether these are the Scroll words. */
  scrolls: boolean;
  /** Inside a sentence: "folder" or "Scroll". */
  folder: string;
  /** Starting a sentence or a label: "Folder" or "Scroll". */
  Folder: string;
  /** Inside a sentence: "folders" or "Scrolls". */
  folders: string;
  /** Starting a sentence or a label: "Folders" or "Scrolls". */
  Folders: string;
};

export const FOLDER_WORDS: FolderWords = {
  scrolls: false,
  folder: "folder",
  Folder: "Folder",
  folders: "folders",
  Folders: "Folders",
};

// A Scroll is a name for a thing in Faden, so it keeps its capital.
export const SCROLL_WORDS: FolderWords = {
  scrolls: true,
  folder: "Scroll",
  Folder: "Scroll",
  folders: "Scrolls",
  Folders: "Scrolls",
};

export const folderWords = (scrolls: boolean): FolderWords =>
  scrolls ? SCROLL_WORDS : FOLDER_WORDS;
