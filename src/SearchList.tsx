// The search and list in Open a file, Insert link and Move. Loaded on demand
// as one part (onDemand.tsx), so its rows always appear together.
import { useState } from "react";
import { FileText, Link2 } from "lucide-react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { FolderIcon, useFolderWords } from "./ui/folderWords";

/** A file or folder; `id` can be empty (the top level). */
export type SearchListItem = { id: string; name: string; detail: string };

export default function SearchList({
  label,
  placeholder,
  kind,
  items,
  query,
  onQuery,
  onPick,
  chooseFirst = false,
}: {
  label: string;
  placeholder: string;
  /** "web": the web address typed in place of a file's name. */
  kind: "files" | "folders" | "web";
  items: SearchListItem[];
  query: string;
  onQuery(query: string): void;
  onPick(id: string): void;
  /** Enter picks an item only after typing or an arrow key, not the first
   *  one straight away: for a pick that changes something. */
  chooseFirst?: boolean;
}) {
  // Shown only after its dialog opened (it was still loading), the search
  // missed the dialog's own focus, which went to the dialog itself: take it,
  // unless the writer is already in another field there (a link's address).
  const [late] = useState(() => {
    const focused = document.activeElement;
    return (
      !!focused?.closest('[role="dialog"]') &&
      !focused.closest("input, textarea")
    );
  });
  const words = useFolderWords();
  const unchosen = chooseFirst && !query.trim() && items.length > 0;
  return (
    <Command
      shouldFilter={false}
      // Until then, the pointer over a row doesn't choose it either (a
      // click still does).
      disablePointerSelection={unchosen}
      data-unchosen={unchosen || undefined}
    >
      <CommandInput
        aria-label={label}
        placeholder={placeholder}
        autoFocus={late}
        value={query}
        onValueChange={onQuery}
      />
      <CommandList>
        <CommandEmpty>
          No {kind === "folders" ? words.folders : "files"} found.
        </CommandEmpty>
        {/* The list always selects its first item. This hidden one, which
            does nothing, stands before the others until one is chosen. */}
        {unchosen && (
          <CommandItem value="unchosen" className="hidden" data-none />
        )}
        {items.length > 0 && (
          <CommandGroup
            heading={
              kind === "web"
                ? "Web address"
                : kind === "files"
                  ? "Files"
                  : words.Folders
            }
          >
            {items.map(({ id, name, detail }) => (
              <CommandItem
                key={id}
                // Never empty, or the same as the hidden one's.
                value={`item:${id}`}
                onSelect={() => onPick(id)}
              >
                {kind === "web" ? (
                  <Link2 />
                ) : kind === "files" ? (
                  <FileText />
                ) : (
                  <FolderIcon />
                )}
                <span className="min-w-0">
                  <span className="block truncate">{name}</span>
                  <small className="block truncate">{detail}</small>
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  );
}
