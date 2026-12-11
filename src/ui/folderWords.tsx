// The folder words and icons on screen: "folder" unless a part is about a
// Scroll folder, whose rows and dialogs provide the Scroll words (FileTree,
// App.tsx). Each part reads them here.
import { createContext, useContext } from "react";
import {
  Folder,
  FolderPlus,
  Scroll,
  ScrollText,
  type LucideProps,
} from "lucide-react";
import { FOLDER_WORDS, type FolderWords } from "../core/folderWords";

const FolderWordsContext = createContext<FolderWords>(FOLDER_WORDS);

export const FolderWordsProvider = FolderWordsContext.Provider;

/** "folder" or "Scroll", and the like; see core/folderWords.ts. */
export const useFolderWords = () => useContext(FolderWordsContext);

/** A folder's icon: a folder, or a scroll. */
export function FolderIcon(props: LucideProps) {
  return useFolderWords().scrolls ? (
    <ScrollText {...props} />
  ) : (
    <Folder {...props} />
  );
}

/** The icon for making a new folder (or Scroll). */
export function NewFolderIcon(props: LucideProps) {
  return useFolderWords().scrolls ? (
    <Scroll {...props} />
  ) : (
    <FolderPlus {...props} />
  );
}
