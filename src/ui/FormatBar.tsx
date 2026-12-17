import { useEffect, useRef, useState, type ReactNode } from "react";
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
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { formatBinding } from "../keybindings";
import { mac } from "../platform";
import { Tool } from "./Tool";
import { ListButton } from "./ListButton";
import type { ListKind } from "../core/lists";

/** A text style's full name, as the open list and assistive technology say it. */
const styleName = (level: number) =>
  level ? `Heading ${level}` : "Normal text";
/** Its short label, as the closed picker shows it. */
const styleShort = (level: number) => (level ? `H${level}` : "Aa");

/** Bold and Italic are drawn as serif letters, outside phones. */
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

/** How long the formatting bar stays after the mouse last moved. */
const REST_MS = 3000;

/** With a mouse, the bar fades out once the mouse has rested for a few
    seconds, and comes back as soon as it moves. It stays while the pointer
    is over it or the focus is in it (writingFocus.css). Entering focus
    mode puts it away at once. Touch screens keep it in view. */
function useResting(focus: boolean) {
  const [resting, setResting] = useState(false);
  useEffect(() => {
    if (!matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    let timer = 0;
    const rest = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => setResting(true), REST_MS);
    };
    const wake = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      // Not the moves a browser makes up as the page scrolls under a
      // mouse that is still.
      if (event.type === "pointermove" && !event.movementX && !event.movementY)
        return;
      setResting(false);
      rest();
    };
    if (focus) setResting(true);
    else rest();
    window.addEventListener("pointermove", wake, { passive: true });
    window.addEventListener("pointerdown", wake, { passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("pointerdown", wake);
      setResting(false);
    };
  }, [focus]);
  return resting;
}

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
  history = true,
  focus = false,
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
  /** Whether Undo and Redo sit here; away from a phone they are in the header. */
  history?: boolean;
  /** Focus mode: the bar is out of sight until the mouse moves. */
  focus?: boolean;
}) {
  const resting = useResting(focus);
  const stylePicked = useRef(false);
  const letters = !phone;
  // The text style list is named in a tooltip, like the bar's
  // other buttons; it stays closed while the list is open.
  const [styleOpen, setStyleOpen] = useState(false);
  const [styleTip, setStyleTip] = useState(false);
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
  const styleTrigger = (
    <SelectTrigger
      aria-label={`Text style: ${styleName(textLevel)}`}
      className="h-8 w-auto gap-1 border-0 bg-transparent px-2 text-xs shadow-none"
    >
      <SelectValue>
        <span className="style-label">{styleShort(textLevel)}</span>
      </SelectValue>
    </SelectTrigger>
  );
  return (
    <div
      className="formatbar"
      aria-label="Formatting"
      data-resting={resting || undefined}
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
            setStyleOpen(open);
            setStyleTip(false);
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
          {letters ? (
            <Tooltip
              open={styleTip && !styleOpen}
              onOpenChange={(open) => setStyleTip(open && !styleOpen)}
            >
              {/* Its data-slot stays the list's, which the bar's styles use. */}
              <TooltipTrigger asChild data-slot="select-trigger">
                {styleTrigger}
              </TooltipTrigger>
              <TooltipContent>Text style</TooltipContent>
            </Tooltip>
          ) : (
            styleTrigger
          )}
          <SelectContent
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
      {/* A line divides the text style from the inline formatting. */}
      {letters && (
        <Separator
          orientation="vertical"
          className="mx-1 w-px shrink-0 data-[orientation=vertical]:h-4"
        />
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
      {history && (
        <Separator
          orientation="vertical"
          className="history-control mx-1 w-px shrink-0 data-[orientation=vertical]:h-4"
        />
      )}
      {history && (
        <HistoryTools
          ready={ready}
          usingSource={usingSource}
          editor={editor}
          source={source}
          format={format}
          className="history-control"
        />
      )}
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

/** Undo and Redo, in the formatting bar or the header.
    With `keys`, their tooltips show their shortcuts. */
export function HistoryTools({
  ready,
  usingSource,
  editor,
  source,
  format,
  keys,
  size = 16,
  className,
}: {
  ready: boolean;
  usingSource: boolean;
  editor: Editor | null;
  source: SourceHandle | null;
  format: { canUndo: boolean; canRedo: boolean } | null;
  keys?: boolean;
  size?: number;
  className?: string;
}) {
  const titled = (name: string, binding: string) =>
    keys ? `${name} (${formatBinding(binding, mac)})` : name;
  return (
    <>
      <Tool
        title={titled("Undo", "mod+z")}
        label="Undo"
        className={className}
        disabled={
          !ready || (usingSource ? !source?.canUndo() : !format?.canUndo)
        }
        onClick={() =>
          usingSource ? source?.undo() : editor?.chain().focus().undo().run()
        }
      >
        <Undo2 size={size} />
      </Tool>
      <Tool
        title={titled("Redo", mac ? "mod+shift+z" : "mod+y")}
        label="Redo"
        className={className}
        disabled={
          !ready || (usingSource ? !source?.canRedo() : !format?.canRedo)
        }
        onClick={() =>
          usingSource ? source?.redo() : editor?.chain().focus().redo().run()
        }
      >
        <Redo2 size={size} />
      </Tool>
    </>
  );
}
