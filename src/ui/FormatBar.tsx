import { useRef, type ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import { Bold, Italic, Link2, Quote, Redo2, Undo2 } from "lucide-react";
import type { SourceHandle } from "../SourceEditor";
import { PhoneTextStyle } from "../PhoneTextStyle";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { flagOn } from "../flags";
import { Tool } from "./Tool";
import { ListButton } from "./ListButton";
import type { ListKind } from "../core/lists";

/** A text style's full name, as the open list and assistive technology say it. */
const styleName = (level: number) =>
  level ? `Heading ${level}` : "Normal text";
/** Its short label, as the closed picker shows it. */
const styleShort = (level: number) => (level ? `H${level}` : "Aa");

/** The new look draws Bold and Italic as serif letters, outside phones. */
const letterIcon = (letter: "B" | "I") =>
  function Letter(_: { size?: number }) {
    return (
      <span className={`format-letter format-letter-${letter}`} aria-hidden>
        {letter}
      </span>
    );
  };
const BoldLetter = letterIcon("B");
const ItalicLetter = letterIcon("I");

/** The formatting bar above the writing. Whether it shows at all is decided
    by the caller. */
export function FormatBar({
  phone,
  usingSource,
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
  textLevel: number;
  setTextLevel: (level: number) => void;
  ready: boolean;
  editor: Editor | null;
  source: SourceHandle | null;
  format: {
    bold: boolean;
    italic: boolean;
    list: ListKind | null;
    blockquote: boolean;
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
  const letters = flagOn("stone") && !phone;
  const markTool = ({
    name,
    icon: Icon,
    format: kind,
    run,
  }: {
    name: string;
    icon: typeof Bold | typeof BoldLetter;
    format: "bold" | "italic" | "blockquote";
    run: () => void;
  }) => (
    <Tool
      key={name}
      title={name}
      disabled={!ready}
      active={!usingSource && !!format?.[kind]}
      onClick={() => (usingSource ? source?.format(kind) : run())}
    >
      <Icon size={16} />
    </Tool>
  );
  return (
    <div
      className="formatbar"
      aria-label="Formatting"
      // On phones a tap on the bar leaves the focus in the writing, so
      // the keyboard stays up and the selection stays put.
      onMouseDown={(event) => phone && event.preventDefault()}
    >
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
            aria-label={`Text style: ${styleName(textLevel)}`}
            className="h-8 w-auto gap-1 border-0 bg-transparent px-2 text-xs shadow-none"
          >
            <SelectValue>
              <span className="style-label">{styleShort(textLevel)}</span>
            </SelectValue>
          </SelectTrigger>
          <SelectContent
            className="formatbar-menu"
            side="top"
            onCloseAutoFocus={(event) => {
              if (stylePicked.current) event.preventDefault();
            }}
          >
            {[0, 1, 2, 3, 4, 5, 6].map((n) => (
              <SelectItem key={n} value={String(n)}>
                {styleName(n)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {[
        {
          name: "Bold",
          icon: letters ? BoldLetter : Bold,
          format: "bold" as const,
          run: () => editor?.chain().focus().toggleBold().run(),
        },
        {
          name: "Italic",
          icon: letters ? ItalicLetter : Italic,
          format: "italic" as const,
          run: () => editor?.chain().focus().toggleItalic().run(),
        },
      ].map(markTool)}
      <ListButton
        phone={phone}
        disabled={!ready}
        current={usingSource ? null : (format?.list ?? null)}
        // The source keeps no list state: it reads the selected lines.
        isAlready={(list) => usingSource && !!source?.isList(list)}
        apply={(list) =>
          usingSource
            ? source?.format(list)
            : list === "orderedList"
              ? editor?.chain().focus().toggleOrderedList().run()
              : editor?.chain().focus().toggleBulletList().run()
        }
        focusWriting={() =>
          usingSource ? source?.focus() : editor?.commands.focus()
        }
      />
      {markTool({
        name: "Quote",
        icon: Quote,
        format: "blockquote",
        run: () => editor?.chain().focus().toggleBlockquote().run(),
      })}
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
      {/* Only before the proofread button: none at the end when it isn't
          shown (a Scroll, or AI proofreading off). */}
      <Separator
        orientation="vertical"
        className="history-control mx-1 w-px shrink-0 last:hidden data-[orientation=vertical]:h-4"
      />
      {proofread}
    </div>
  );
}
