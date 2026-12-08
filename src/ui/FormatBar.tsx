import { useRef, type ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import {
  Bold,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  Redo2,
  Undo2,
} from "lucide-react";
import type { SourceFormat, SourceHandle } from "../SourceEditor";
import { PhoneTextStyle } from "../PhoneTextStyle";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Tool } from "./Tool";

/** The formatting bar above the writing. Whether it shows at all is decided
    by the caller. */
export function FormatBar({
  phone,
  usingSource,
  sourceOnlyReason,
  preloadSource,
  toggleSource,
  textLevel,
  setTextLevel,
  ready,
  editor,
  source,
  format,
  linkTitle,
  openLinkDialog,
  proofread,
}: {
  phone: boolean;
  usingSource: boolean;
  /** Why the open file can only be edited as Markdown source, if it can. */
  sourceOnlyReason: string | undefined;
  preloadSource: () => void;
  /** Switches between the visual editor and the Markdown source. */
  toggleSource: () => void;
  textLevel: number;
  setTextLevel: (level: number) => void;
  ready: boolean;
  editor: Editor | null;
  source: SourceHandle | null;
  format: {
    bold: boolean;
    italic: boolean;
    bulletList: boolean;
    link: string | null;
    canUndo: boolean;
    canRedo: boolean;
  } | null;
  /** The link button's tooltip, with its keys. */
  linkTitle: string;
  openLinkDialog: () => void;
  /** The AI proofread button, after Undo and Redo. */
  proofread?: ReactNode;
}) {
  const stylePicked = useRef(false);
  return (
    <div
      className="formatbar"
      aria-label="Formatting"
      // On phones a tap on the bar leaves the focus in the writing, so
      // the keyboard stays up and the selection stays put.
      onMouseDown={(event) => phone && event.preventDefault()}
    >
      <Tool
        title={usingSource ? "Visual editor" : "Edit Markdown source"}
        active={usingSource}
        disabled={!!sourceOnlyReason}
        onPointerEnter={preloadSource}
        onFocus={preloadSource}
        onClick={toggleSource}
      >
        Md
      </Tool>
      <Separator
        orientation="vertical"
        className="mx-1 w-px shrink-0 data-[orientation=vertical]:h-4"
      />
      {phone ? (
        <PhoneTextStyle
          level={textLevel}
          disabled={!ready}
          onPick={setTextLevel}
        />
      ) : (
        <Select
          disabled={!ready}
          onOpenChange={(open) => {
            if (open) stylePicked.current = false;
          }}
          value={String(textLevel)}
          onValueChange={(value) => {
            stylePicked.current = true;
            const level = Number(value);
            // Apply after the popup releases its focus trap so typing can
            // resume in either editor rather than in a dismissed menu.
            requestAnimationFrame(() => setTextLevel(level));
          }}
        >
          <SelectTrigger
            aria-label="Text style"
            className="h-8 w-[112px] gap-1 border-0 bg-transparent px-2 text-xs shadow-none max-[759px]:w-[100px]"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            side="top"
            onCloseAutoFocus={(event) => {
              if (stylePicked.current) event.preventDefault();
            }}
          >
            <SelectItem value="0">Normal text</SelectItem>
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <SelectItem key={n} value={String(n)}>
                Heading {n}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {[
        {
          name: "Bold",
          icon: Bold,
          format: "bold",
          run: () => editor?.chain().focus().toggleBold().run(),
        },
        {
          name: "Italic",
          icon: Italic,
          format: "italic",
          run: () => editor?.chain().focus().toggleItalic().run(),
        },
        {
          name: "Bullet list",
          icon: List,
          format: "bulletList",
          run: () => editor?.chain().focus().toggleBulletList().run(),
        },
        {
          name: "Numbered list",
          icon: ListOrdered,
          format: "orderedList",
          run: () => editor?.chain().focus().toggleOrderedList().run(),
        },
        {
          name: "Quote",
          icon: Quote,
          format: "blockquote",
          run: () => editor?.chain().focus().toggleBlockquote().run(),
        },
      ].map(({ name, icon: Icon, format: kind, run }) => (
        <Tool
          key={name}
          title={name}
          disabled={!ready}
          active={
            !usingSource && !!format?.[kind as "bold" | "italic" | "bulletList"]
          }
          onClick={() =>
            usingSource ? source?.format(kind as SourceFormat) : run()
          }
        >
          <Icon size={16} />
        </Tool>
      ))}
      <Tool
        title={linkTitle}
        active={!usingSource && !!format?.link}
        disabled={!ready}
        onClick={openLinkDialog}
      >
        <Link2 size={16} />
      </Tool>
      <Separator
        orientation="vertical"
        className="history-control mx-1 w-px shrink-0 data-[orientation=vertical]:h-4"
      />
      <Tool
        title="Undo"
        className="history-control"
        disabled={
          !ready || (usingSource ? !source?.canUndo() : !format?.canUndo)
        }
        onClick={() =>
          usingSource ? source?.undo() : editor?.chain().focus().undo().run()
        }
      >
        <Undo2 size={16} />
      </Tool>
      <Tool
        title="Redo"
        className="history-control"
        disabled={
          !ready || (usingSource ? !source?.canRedo() : !format?.canRedo)
        }
        onClick={() =>
          usingSource ? source?.redo() : editor?.chain().focus().redo().run()
        }
      >
        <Redo2 size={16} />
      </Tool>
      <Separator
        orientation="vertical"
        className="history-control mx-1 w-px shrink-0 data-[orientation=vertical]:h-4"
      />
      {proofread}
    </div>
  );
}
