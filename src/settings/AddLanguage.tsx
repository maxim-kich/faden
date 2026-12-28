// The menu that adds a language to dictation's list. Languages that share a
// file stand together, under what that one download costs; each is still
// added alone.
import { Fragment, useId, useState, type Ref } from "react";
import { Plus } from "lucide-react";
import { spokenLanguage } from "../core/spokenText";
import { changeDictationSettings } from "../platform/dictationSettings";
import type { Voice } from "../platform/voice";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { fileProgress, useLanguage } from "../ui/languageWords";

type Props = { voice: Voice; languages: string[] };

export function AddLanguage({
  ref,
  ...props
}: Props & { ref?: Ref<HTMLButtonElement> }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={ref} type="button" variant="outline" size="sm">
          <Plus />
          Add language
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))]"
      >
        <Groups {...props} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The languages not in the list yet, by the file they are in: those on this
 *  device first. */
function groupsToAdd({ voice, languages }: Props): string[][] {
  const groups = voice
    .files()
    .map((file) => file.filter((code) => !languages.includes(code)))
    .filter((group) => group.length);
  const here = ([code]: string[]) => voice.language(code)?.state === "ready";
  return [...groups.filter(here), ...groups.filter((group) => !here(group))];
}

function Groups(props: Props) {
  // As the menu opened: nothing moves under the pointer when a download ends.
  const [groups] = useState(() => groupsToAdd(props));
  return groups.map((group, i) => (
    <Fragment key={group[0]}>
      {i > 0 && <DropdownMenuSeparator />}
      <Group {...props} group={group} />
    </Fragment>
  ));
}

function Group({ voice, languages, group }: Props & { group: string[] }) {
  const label = useId();
  const state = useLanguage(voice, group[0]);
  return (
    <DropdownMenuGroup aria-labelledby={label}>
      <DropdownMenuLabel
        id={label}
        className="text-xs font-normal text-muted-foreground"
      >
        {fileProgress(state)}
      </DropdownMenuLabel>
      {group.map((code) => (
        <DropdownMenuItem
          key={code}
          lang={code}
          onSelect={() => {
            changeDictationSettings({ languages: [...languages, code] });
            if (state?.state !== "ready") voice.download(code);
          }}
        >
          {spokenLanguage(code).name}
        </DropdownMenuItem>
      ))}
    </DropdownMenuGroup>
  );
}
