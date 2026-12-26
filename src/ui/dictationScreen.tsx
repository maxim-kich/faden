// What shows of dictation around the text: the microphone, and the panel
// above the open words. All of it is behind the "dictation" flag and loads
// only when that is on and there is something to listen with (flagged.ts).
// What listens, and where words go, is dictation.ts.
import {
  useEffect,
  useId,
  useRef,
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
import { SPOKEN_LANGUAGES } from "../core/spokenText";
import {
  dictationSettings,
  subscribeDictationSettings,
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
} from "./dictation";
import { BARS, voiceBars } from "./dictationMark";
import { Tool } from "./Tool";
import "./dictation.css";

export { DictationPlugin } from "./dictationPlugin";
export { finishDictating, keepWords, wordsPending } from "./dictation";

/** Let go of sooner than this, a press is a tap. */
const TAP = 400;

const PROBLEMS: Record<VoiceError, string> = {
  blocked:
    "Faden may not use the microphone. Allow it for Faden, then start again.",
  "no-microphone": "No microphone was found. Connect one, then start again.",
  other: "Dictation stopped. Start it again to go on.",
};

const useDictation = () =>
  useSyncExternalStore(subscribeDictation, dictationView);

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

/** The microphone button, on a small card of its own. `at` is where the
 *  card stands (dictation.css): beside the formatting bar, or alone where
 *  the bar would be. */
export function DictationMicrophone({
  editor,
  at,
  resting,
}: {
  editor: Editor | null;
  at: "bar" | "alone";
  resting?: boolean;
}) {
  const { listening, open, error } = useDictation();
  const keys = useShortcutLabel("dictation");
  /** The press under way: when it began, if it started dictation. */
  const press = useRef<number | "stops" | null>(null);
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
    if (began === null) return;
    const { start } = dictationSettings();
    const long = began === "stops" || performance.now() - began >= TAP;
    if (began === "stops" || start === "hold" || (start === "both" && long))
      stopDictating();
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
              title={withShortcut(
                listening ? "Stop dictation" : "Dictate",
                keys,
              )}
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
          side="top"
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
  const { languages } = useSyncExternalStore(
    subscribeDictationSettings,
    dictationSettings,
  );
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
        {SPOKEN_LANGUAGES.filter(
          ({ code }) => languages.includes(code) || code === language,
        ).map(({ code, short, name }) => (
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

/** Dictation's shortcuts. Before every other handler: with words open,
 *  accept and decline go before what else has their keys. */
function pressed(event: KeyboardEvent, view: EditorView) {
  if (event.isComposing) return;
  const target = event.target as Element;
  const inText = view.dom.contains(target);
  // Typing somewhere else, or a dialog over the page.
  if (!inText && target.closest?.(`${FIELD}, ${DIALOG}`)) return;
  const writing =
    inText ||
    target === document.body ||
    !!target.closest?.(".formatbar, .dictation-mic, .dictation-panel");
  const closes = writing && dictationActive() && !document.querySelector(LAYER);
  if (closes && isCommand(event, "dictationAccept")) acceptDictated();
  else if (closes && isCommand(event, "dictationDecline")) declineDictated();
  else if (isCommand(event, "dictation")) {
    if (!event.repeat) toggleDictation(view);
  } else if (isCommand(event, "dictationLanguage")) nextDictationLanguage();
  else return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

/** What lies on the sheet, in step with the text as it scrolls. Dictation
 *  ends as it goes. */
export function DictationLayer({ editor }: { editor: Editor }) {
  const { listening, open, language, ending, place } = useDictation();
  const layer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const { view } = editor;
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
      finishDictating();
    };
  }, [editor]);
  const main = layer.current?.closest(".main");
  const panel = <DictationPanel />;
  const name = SPOKEN_LANGUAGES.find(({ code }) => code === language)?.name;
  return (
    <div ref={layer} className="dictation-layer">
      {(listening || ending || open) &&
        (place?.edge && main ? createPortal(panel, main) : panel)}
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
