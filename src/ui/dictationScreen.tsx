// What shows of dictation around the text: the microphone, and the panel
// above the open words. All of it is behind the "dictation" flag and loads
// only when that is on and there is something to listen with (flagged.ts).
// What listens, and where words go, is dictation.ts.
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/react";
import type { EditorView } from "@tiptap/pm/view";
import { Check, Mic, MicOff, X } from "lucide-react";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { spokenLanguage } from "../core/spokenText";
import {
  dictationSettings,
  subscribeDictationSettings,
  VOICE_KEYS,
  type MicrophonePlace,
} from "../platform/dictationSettings";
import type { VoiceError } from "../platform/voice";
import { isCommand } from "../keybindings";
import { useShortcutLabel, withShortcut } from "../useKeybindings";
import {
  acceptDictated,
  declineDictated,
  dictationActive,
  dictationPanel,
  dictationView,
  dismissDictationError,
  finishDictating,
  goOnDictating,
  nextDictationLanguage,
  setDictationLanguage,
  startDictating,
  stopDictating,
  subscribeDictation,
  toggleDictation,
  dictateHere,
} from "./dictation";
import { followVoiceKey, letGo, type Press } from "./dictationKey";
import { BARS, voiceBars } from "./dictationMark";
import { addDictation } from "./dictationPlugin";
import { Tool } from "./Tool";
import "./dictation.css";

export { finishDictating, keepWords, wordsPending } from "./dictation";

const PROBLEMS: Record<VoiceError, string> = {
  blocked:
    "Faden may not use the microphone. Allow it for Faden, then start again.",
  "no-microphone": "No microphone was found. Connect one, then start again.",
  other: "Dictation stopped. Start it again to go on.",
};

const useDictation = () =>
  useSyncExternalStore(subscribeDictation, dictationView);
const useDictationSettings = () =>
  useSyncExternalStore(subscribeDictationSettings, dictationSettings);

// The margin has room for it from here on (style.css: --pad).
const roomy = matchMedia("(min-width: 900px)");
function subscribeRoomy(notify: () => void) {
  roomy.addEventListener("change", notify);
  return () => roomy.removeEventListener("change", notify);
}
/** Where the writer wants the microphone; with the formatting bar where a
 *  narrow window has no margin. */
function useMicrophonePlace(): MicrophonePlace {
  const { place } = useDictationSettings();
  const room = useSyncExternalStore(subscribeRoomy, () => roomy.matches);
  return place === "line" && !room ? "bar" : place;
}

/** The microphone, with a red dot at its corner: blinking while it listens,
 *  hollow while words wait to be accepted or declined. */
function Microphone({ dot }: { dot?: "listening" | "waiting" }) {
  const cut = useId();
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      overflow="visible"
      aria-hidden
    >
      {/* Room around the dot, on any background. */}
      <mask id={cut} maskUnits="userSpaceOnUse" width="24" height="24">
        <rect width="24" height="24" fill="#fff" stroke="none" />
        <circle cx="22" cy="2" r="8" fill="#000" stroke="none" />
      </mask>
      <g mask={dot && `url(#${cut})`}>
        <rect x="9" y="2" width="6" height="13" rx="3" />
        <path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3" />
      </g>
      {dot && (
        <circle
          className={`dictation-dot is-${dot}`}
          cx="22"
          cy="2"
          r={dot === "listening" ? 5.5 : 4}
        />
      )}
    </svg>
  );
}

type MicrophoneProps = {
  editor: Editor | null;
  /** Where its card stands (dictation.css): beside the formatting bar, or
   *  alone where the bar would be; under the views card, or at the edge
   *  where that would be; in the margin at the line. */
  at: "bar" | "alone" | "card" | "edge" | "line";
  resting?: boolean;
};
const PLACE_OF: Record<MicrophoneProps["at"], MicrophonePlace> = {
  bar: "bar",
  alone: "bar",
  card: "right",
  edge: "right",
  line: "line",
};

/** The microphone button, if this is where the writer wants it. */
export function DictationMicrophone(props: MicrophoneProps) {
  return useMicrophonePlace() === PLACE_OF[props.at] ? (
    <MicrophoneButton {...props} />
  ) : null;
}

/** What the microphone's tooltip says, listening or not. */
function useMicrophoneTitle(listening: boolean) {
  const { start, key } = useDictationSettings();
  const shortcut = useShortcutLabel("dictation");
  const alone = VOICE_KEYS.find(({ code }) => code === key)?.label;
  if (listening) return withShortcut("Stop dictation", alone ?? shortcut);
  // The shortcut can't be held.
  if (start === "hold") return withShortcut("Hold to dictate", alone ?? "");
  return withShortcut("Dictate", alone ?? shortcut);
}

/** The microphone button, on a small card of its own. */
function MicrophoneButton({ editor, at, resting }: MicrophoneProps) {
  const { listening, open, error } = useDictation();
  const title = useMicrophoneTitle(listening);
  const side = at === "card" || at === "edge" ? "left" : "top";
  const press = useRef<Press | null>(null);
  const down = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button || !editor) return;
    // Let go of anywhere, it is still this press.
    event.currentTarget.setPointerCapture(event.pointerId);
    press.current = listening ? "stops" : performance.now();
    if (!listening) startDictating(editor.view);
  };
  const up = () => {
    const began = press.current;
    press.current = null;
    if (began !== null) letGo(began);
  };
  return (
    <div
      className="dictation-mic"
      data-at={at}
      data-listening={listening || undefined}
      data-resting={resting || undefined}
    >
      <Popover
        open={!!error}
        onOpenChange={(open) => !open && dismissDictationError()}
      >
        <PopoverAnchor asChild>
          <span className="flex">
            <Tool
              title={title}
              tipSide={side}
              // The same on and off: that it is on is said as "pressed".
              label="Dictate"
              active={listening}
              disabled={!editor}
              // The caret stays in the text, and a phone's keyboard as it is.
              onMouseDown={(event) => event.preventDefault()}
              onContextMenu={(event) => event.preventDefault()}
              onPointerDown={down}
              onPointerUp={up}
              onPointerCancel={up}
              // Another window took the pointer: its way up won't be heard.
              onLostPointerCapture={up}
              // A pointer's click is told above; this is the keyboard's.
              onClick={(event) => {
                if (event.detail === 0 && editor) toggleDictation(editor.view);
              }}
            >
              {error ? (
                <MicOff size={16} />
              ) : (
                <Microphone
                  dot={listening ? "listening" : open ? "waiting" : undefined}
                />
              )}
            </Tool>
          </span>
        </PopoverAnchor>
        <PopoverContent
          side={side}
          sideOffset={12}
          role="alert"
          className="dictation-problem"
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          {error && PROBLEMS[error]}
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** The bars at the voice once more, in the panel. */
function Loudness() {
  const bars = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = bars.current!;
    voiceBars.add(element);
    return () => void voiceBars.delete(element);
  }, []);
  return (
    <span ref={bars} className="voice-bars" aria-hidden>
      {Array.from({ length: BARS }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  );
}

/** Above the open words: whether it listens, the languages, and what
 *  becomes of the words. */
function DictationPanel() {
  const { listening, ending, language, open, place } = useDictation();
  const { languages } = useDictationSettings();
  const acceptKeys = useShortcutLabel("dictationAccept");
  const declineKeys = useShortcutLabel("dictationDecline");
  return (
    <div
      ref={dictationPanel}
      className="dictation-panel"
      role="group"
      aria-label="Dictation"
      data-edge={place?.edge ?? undefined}
      data-yields={place?.yields || undefined}
      style={
        place ? { left: place.left, top: place.top } : { visibility: "hidden" }
      }
      // The caret stays in the text.
      onMouseDown={(event) => event.preventDefault()}
    >
      <Tool
        title={listening ? "Stop" : "Go on dictating"}
        disabled={ending}
        onClick={listening ? stopDictating : goOnDictating}
      >
        {listening || ending ? <Loudness /> : <Mic size={15} />}
      </Tool>
      <span className="dictation-languages" role="group" aria-label="Language">
        {languages.map(spokenLanguage).map(({ code, short, name }) => (
          <button
            key={code}
            type="button"
            title={name}
            aria-label={name}
            aria-pressed={code === language}
            onClick={() => setDictationLanguage(code)}
          >
            {short}
          </button>
        ))}
      </span>
      <span className="dictation-verdict">
        <Tool
          title={withShortcut("Decline", declineKeys)}
          label="Decline"
          onClick={declineDictated}
        >
          <X size={16} />
        </Tool>
        <Tool
          className="is-accept"
          title={withShortcut("Accept", acceptKeys)}
          label="Accept"
          disabled={!open}
          onClick={acceptDictated}
        >
          <Check size={16} />
        </Tool>
      </span>
    </div>
  );
}

const DIALOG = '[data-slot="dialog-content"], [data-slot="sheet-content"]';
/** What closes with Esc before dictation does. */
const LAYER = ["dialog", "sheet", "select", "dropdown-menu", "popover"]
  .map((name) => `[data-state="open"][data-slot="${name}-content"]`)
  .join();
const FIELD =
  "input, textarea, select, .cm-editor, [contenteditable]:not([contenteditable=false])";

/** Whether a key pressed at `target` may be dictation's: not while the
 *  writer types somewhere else, or a dialog is over the page. */
const forText = (target: Element, view: EditorView) =>
  view.dom.contains(target) || !target.closest?.(`${FIELD}, ${DIALOG}`);

/** Dictation's shortcuts. Before every other handler: with words open,
 *  accept and decline go before what else has their keys. */
function pressed(event: KeyboardEvent, view: EditorView) {
  if (event.isComposing) return;
  const target = event.target as Element;
  if (!forText(target, view)) return;
  const writing =
    view.dom.contains(target) ||
    target === document.body ||
    !!target.closest?.(".formatbar, .dictation-mic, .dictation-panel");
  const closes = writing && dictationActive() && !document.querySelector(LAYER);
  if (closes && isCommand(event, "dictationAccept")) acceptDictated();
  else if (closes && isCommand(event, "dictationDecline")) declineDictated();
  else if (isCommand(event, "dictation")) {
    if (!event.repeat) toggleDictation(view);
  } else if (isCommand(event, "dictationHere")) {
    if (!event.repeat) dictateHere(view);
  } else if (isCommand(event, "dictationLanguage")) nextDictationLanguage();
  else return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

/** Where the text is on its sheet, whatever moves them both just now. */
function onSheet(text: HTMLElement) {
  let left = 0;
  let top = 0;
  for (
    let el: Element | null = text;
    el instanceof HTMLElement && el.localName !== "article";
    el = el.offsetParent
  ) {
    left += el.offsetLeft;
    top += el.offsetTop;
  }
  return { left, top };
}

/** The microphone in the margin, level with the caret's line, or with the
 *  voice while it listens. */
function LineMicrophone({
  editor,
  resting,
}: {
  editor: Editor;
  resting?: boolean;
}) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const measure = useCallback(() => {
    if (editor.isDestroyed) return;
    const { view } = editor;
    const line =
      view.dom.querySelector(".dictation-mark")?.getBoundingClientRect() ??
      view.coordsAtPos(view.state.selection.head);
    const text = onSheet(view.dom);
    const middle = (line.top + line.bottom) / 2;
    const left = Math.max(2, text.left - 42);
    const top = Math.round(
      text.top + middle - view.dom.getBoundingClientRect().top - 15,
    );
    setAt((old) =>
      old?.left === left && old.top === top ? old : { left, top },
    );
  }, [editor]);
  // As the page draws anew, too: focus mode moves the text on its sheet.
  useEffect(measure);
  useEffect(() => {
    let frame = 0;
    const look = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const sizes = new ResizeObserver(look);
    sizes.observe(editor.view.dom);
    editor.on("transaction", look);
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      editor.off("transaction", look);
    };
  }, [editor, measure]);
  return (
    <div className="dictation-line" style={at ?? { visibility: "hidden" }}>
      <DictationMicrophone editor={editor} at="line" resting={resting} />
    </div>
  );
}

/** What lies on the sheet, in step with the text as it scrolls. Dictation
 *  ends as it goes. */
export function DictationLayer({
  editor,
  resting,
}: {
  editor: Editor;
  /** Focus mode has put everything around the text away. */
  resting?: boolean;
}) {
  const inMargin = useMicrophonePlace() === "line";
  const { listening, open, language, ending, place } = useDictation();
  const layer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const { view } = editor;
    const removePlugin = addDictation(editor);
    // Before the shortcuts: with the key held, no other key is one of them.
    const leaveKey = followVoiceKey(view, (target) => forText(target, view));
    const keydown = (event: KeyboardEvent) => pressed(event, view);
    // It doesn't listen while the writer is in a dialog or types elsewhere;
    // the words wait.
    const focused = (event: FocusEvent) => {
      const target = event.target as Element;
      if (!view.dom.contains(target) && target.closest(`${FIELD}, ${DIALOG}`))
        stopDictating();
    };
    window.addEventListener("keydown", keydown, true);
    document.addEventListener("focusin", focused);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      document.removeEventListener("focusin", focused);
      leaveKey();
      finishDictating();
      removePlugin();
    };
  }, [editor]);
  const main = layer.current?.closest(".main");
  const panel = <DictationPanel />;
  const { name } = spokenLanguage(language);
  return (
    <div ref={layer} className="dictation-layer">
      {(listening || ending || open) &&
        (place?.edge && main ? createPortal(panel, main) : panel)}
      {inMargin && <LineMicrophone editor={editor} resting={resting} />}
      {/* The words themselves aren't read out as they come. */}
      <span className="sr-only" role="status">
        {listening
          ? `Listening, ${name}`
          : open && !ending
            ? "Not listening. Words to accept or decline."
            : ""}
      </span>
    </div>
  );
}
