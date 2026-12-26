// Dictation straight into the page.
//
// There are two carets: the *voice*, where spoken words land, drawn as bars
// that move with the loudness, and the writer's own. They travel together,
// and the bars stand for both, until the writer moves the caret away: then
// speech goes on at its place and never touches the caret.
//
// Unsettled words are only drawn at the voice (dictationMark.ts). They
// become text when they settle, or the moment something needs them there:
// the writer reaching into them, a key, the file closing (`take`). From then
// on they are ordinary writing, saved and undone like any other.
//
// The words since the last accept are *open* (dictationPlugin.ts): that is
// kept beside the text, never in it, so nothing is lost however it ends.
import { closeHistory } from "@tiptap/pm/history";
import {
  Selection,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { Slice } from "@tiptap/pm/model";
import { DecorationSet, type EditorView } from "@tiptap/pm/view";
import { betweenWords, joinSpoken } from "../core/spokenText";
import type { Range } from "../core/openWords";
import {
  dictationSettings,
  subscribeDictationSettings,
} from "../platform/dictationSettings";
import { theVoice, type Listening, type VoiceError } from "../platform/voice";
import {
  changeDictation,
  dictationState,
  handleDictation,
  type DictationChange,
  type DictationState,
} from "./dictationPlugin";
import { drawLoudness, drawSilence, voiceMark } from "./dictationMark";
import {
  keepVoiceInView,
  panelPlace,
  voiceInView,
  type PanelPlace,
} from "./dictationPlace";
import { readVisibleCaret } from "./visibleCaret";

/** After a key at the voice, new words leave the caret where it is for this
 *  long: the writer may be in the middle of a word. Longer after a deletion
 *  or a click, which begin a correction. */
const HOLD_TYPED = 1500;
const HOLD_FIX = 4000;
/** How long settled words take to darken (dictation.css). */
const SETTLE_MS = 750;
/** The last words may take this long once stopped. */
const LAST_WORDS = 5000;

export type DictationView = {
  listening: boolean;
  /** Stopped; the last words are still coming. */
  ending: boolean;
  /** There are words to accept or decline. */
  open: boolean;
  language: string;
  /** A language the writer chose, or began in, that isn't on this device:
   *  its download is offered. */
  wanted: string | null;
  error: Exclude<VoiceError, "no-language"> | null;
  place: PanelPlace | null;
};
let shown: DictationView = {
  listening: false,
  ending: false,
  open: false,
  language: dictationSettings().language,
  wanted: null,
  error: null,
  place: null,
};
const listeners = new Set<() => void>();
export const dictationView = () => shown;
export function subscribeDictation(notify: () => void) {
  listeners.add(notify);
  return () => void listeners.delete(notify);
}
function show(change: Partial<DictationView>) {
  const next = { ...shown, ...change };
  if (JSON.stringify(next) === JSON.stringify(shown)) return;
  shown = next;
  listeners.forEach((notify) => notify());
}

/** On a touch screen the keyboard comes up only if it was: speaking needs
 *  none. */
export const focusText = (view: EditorView) => {
  if (!view.hasFocus() && !matchMedia("(pointer: coarse)").matches)
    view.focus();
};

/** The selected words without the spaces around them. */
function selectedWords({ selection, doc }: EditorState): Range | null {
  let { from, to } = selection;
  const space = (pos: number) =>
    /^\s?$/.test(doc.textBetween(pos, pos + 1, "\n"));
  while (from < to && space(from)) from++;
  while (to > from && space(to - 1)) to--;
  return from < to ? { from, to } : null;
}

/** The nearest place for words to land: in a line of text, between words. */
function landing(state: EditorState, pos: number): number {
  const $at = Selection.near(state.doc.resolve(pos), -1).$head;
  if (!$at.parent.isTextblock) return $at.pos;
  const text = $at.parent.textBetween(0, $at.parent.content.size, "", "\n");
  return $at.start() + betweenWords(text, $at.parentOffset);
}

type Origin = Pick<EditorState, "doc" | "selection"> & {
  open: DictationState["open"];
};

/** Dictation in one editor, from its start until nothing listens and no
 *  words are open. */
class Dictation {
  private mark = voiceMark();
  private session: Listening | null = null;
  /** Settled words waiting for the writer's hand to lift: a drag, an input
   *  method composing. */
  private queue: string[] = [];
  private interim = "";
  /** The caret goes with the voice, unless held for a moment. */
  private follow = true;
  private heldUntil = 0;
  private holdTimer = 0;
  private endTimer = 0;
  private freshTimer = 0;
  private frame = 0;
  /** Dictation is changing the editor itself. */
  private own = false;
  private pressed = false;
  /** The press under way is at the voice: the caret goes back to it. */
  private atVoice = false;
  private inView = true;
  private ended = false;
  /** The writer keeps the words: it ends once the last of them are in. */
  private accepting = false;
  /** How it was as dictation started, until the writer moves the caret. */
  private origin: Origin | null = null;
  private undone = new AbortController();

  constructor(readonly view: EditorView) {
    handleDictation(view, this);
    const { signal } = this.undone;
    view.dom.addEventListener("pointerdown", (event) => this.press(event), {
      signal,
    });
    view.dom.addEventListener(
      "compositionend",
      () => setTimeout(() => this.drain()),
      { signal },
    );
    const look = () => this.look();
    view.dom
      .closest(".document-scroll")
      ?.addEventListener("scroll", look, { signal });
    const sizes = new ResizeObserver(look);
    sizes.observe(view.dom);
    window.addEventListener("resize", look, { signal });
    signal.addEventListener("abort", () => sizes.disconnect());
  }

  private get state() {
    return dictationState(this.view.state);
  }
  private get live() {
    return !!this.session;
  }
  /** The caret is at the voice. */
  private get here() {
    const { selection } = this.view.state;
    return selection.empty && selection.head === this.state.point;
  }
  private get held() {
    return performance.now() < this.heldUntil;
  }
  /** The caret and the voice are one. */
  private get together() {
    return this.live && this.follow && !this.held && this.here;
  }
  private get busy() {
    return this.pressed || this.view.composing;
  }
  get pending() {
    return !!this.interim || !!this.queue.length;
  }

  private dispatch(tr: Transaction, change: DictationChange = {}) {
    this.own = true;
    try {
      this.view.dispatch(changeDictation(tr, change));
    } finally {
      this.own = false;
    }
  }

  /** Takes the voice to the caret. Selected words are what the next ones
   *  replace. `goOn`: at the open words, the next ones are open with them;
   *  otherwise those are accepted. */
  private aim(goOn: boolean): Range | null {
    const { state } = this.view;
    const { open } = this.state;
    const over = selectedWords(state);
    const at = over?.to ?? landing(state, state.selection.head);
    const adds = goOn && open && !over && at >= open.from && at <= open.to;
    this.follow = true;
    this.heldUntil = 0;
    this.dispatch(
      state.tr.setSelection(
        TextSelection.create(state.doc, over?.from ?? at, at),
      ),
      {
        mark: this.mark.element,
        point: at,
        replace: over,
        open: adds ? open : null,
        closing: false,
      },
    );
    return over;
  }

  start(origin: Origin) {
    this.origin = origin;
    const { doc } = this.view.state;
    const over = this.aim(true);
    let session: Listening | null = null;
    const mine = () => !!session && this.session === session;
    session = this.session = theVoice()!.listen(
      shown.language,
      {
        onInterim: (words) => {
          if (!mine()) return;
          this.interim = words;
          this.refresh();
        },
        onFinal: (words) => {
          if (!mine()) return;
          this.interim = "";
          if (words) this.queue.push(words);
          this.drain();
          this.refresh();
        },
        onLevel: (level) => {
          if (mine() && !shown.ending) drawLoudness(level);
        },
        onEnd: (error) => {
          if (!mine()) return;
          this.end();
          if (error === "no-language") show({ wanted: shown.language });
          else if (error) show({ error });
        },
      },
      over ? doc.textBetween(over.from, over.to, " ") : "",
    );
    show({ listening: true, ending: false, wanted: null, error: null });
    this.inView = true;
    this.refresh();
  }

  /** Stops listening; the last words still land, and the open ones wait. */
  stop() {
    if (!this.live || shown.ending) return;
    show({ listening: false, ending: true });
    drawSilence();
    this.refresh();
    // Words are never left hanging on a voice that doesn't end.
    this.endTimer = window.setTimeout(() => this.cut(), LAST_WORDS);
    this.session!.stop();
  }

  /** Stops now, with every word heard so far kept. */
  cut() {
    const { session } = this;
    if (!session) return;
    this.end();
    session.cancel();
  }

  /** Stops as if it had never started: the caret, the selection and the
   *  words that were open are back. False once there is something to keep. */
  abandon(): boolean {
    const { origin, session } = this;
    const { state } = this.view;
    if (!session || !origin || this.pending || state.doc !== origin.doc)
      return false;
    this.dispatch(state.tr.setSelection(origin.selection), {
      open: origin.open,
    });
    this.end();
    session.cancel();
    return true;
  }

  private end() {
    this.pressed = false;
    this.take();
    this.session = null;
    clearTimeout(this.endTimer);
    clearTimeout(this.holdTimer);
    drawSilence();
    this.view.dom.parentElement?.classList.remove(
      "dictating",
      "with-voice",
      "with-words",
    );
    show({ listening: false, ending: false });
    this.dispatch(this.view.state.tr, { mark: null, replace: null });
    if (this.accepting) this.accepted();
    else if (this.state.open) this.refresh();
    else this.dispose();
  }

  /** Nothing listens and no words are open: gone. */
  private dispose() {
    if (this.ended) return;
    this.ended = true;
    cancelAnimationFrame(this.frame);
    clearTimeout(this.freshTimer);
    this.undone.abort();
    this.mark.remove();
    handleDictation(this.view, null);
    if (current === this) current = null;
    show({ open: false, wanted: null, place: null });
  }

  /** Stops now; the words are the writer's. */
  finish() {
    if (this.view.isDestroyed) {
      this.session?.cancel();
      return this.dispose();
    }
    this.cut();
    if (this.ended) return;
    this.dispatch(this.view.state.tr, {
      open: null,
      fresh: DecorationSet.empty,
    });
    this.dispose();
  }

  /** Stops, and keeps the words as the voice hears them in the end: in
   *  mid-speech the newest may still be wrong. The caret goes behind them at
   *  once, and what the writer types meanwhile comes after them. */
  accept() {
    if (this.accepting) return;
    if (this.live) {
      this.accepting = true;
      this.follow = true;
      this.heldUntil = 0;
      const { state } = this.view;
      const { point, replace } = this.state;
      this.dispatch(
        state.tr.setSelection(TextSelection.create(state.doc, point)),
        { replace, closing: true },
      );
      this.stop();
    } else this.accepted();
    focusText(this.view);
  }

  private accepted() {
    const { open, point } = this.state;
    const { doc, selection, tr } = this.view.state;
    // Unless the writer has gone on already.
    if (open && (!this.accepting || selection.head === point))
      this.dispatch(tr.setSelection(TextSelection.create(doc, open.to)));
    this.finish();
  }

  /** Stops now and takes the open words out; what they replaced is back,
   *  selected as it was. One step to undo. */
  decline() {
    this.accepting = false;
    this.cut();
    const { open } = this.state;
    if (!open) return;
    const { state } = this.view;
    const { doc, selection } = state;
    const space = (pos: number) =>
      doc.textBetween(pos, Math.min(pos + 1, doc.content.size)) === " ";
    const from = open.from - (open.lead && space(open.from - 1) ? 1 : 0);
    const to = open.to + (open.trail && space(open.to) ? 1 : 0);
    const inside = selection.from >= from && selection.to <= to;
    const tr = closeHistory(state.tr).replace(
      from,
      to,
      open.replaced ?? Slice.empty,
    );
    if (inside) {
      const end = tr.mapping.map(to);
      tr.setSelection(
        TextSelection.between(
          tr.doc.resolve(open.replaced ? from : end),
          tr.doc.resolve(end),
        ),
      );
    }
    this.dispatch(tr, { open: null });
    this.dispatch(closeHistory(this.view.state.tr));
    this.dispose();
    if (inside) focusText(this.view);
  }

  setLanguage(language: string) {
    if (!shown.ending) this.session?.setLanguage(language);
  }

  /** How `words` join the text at the voice. */
  private joined(words: string) {
    const { doc } = this.view.state;
    const { point, replace } = this.state;
    const $from = doc.resolve(replace?.from ?? point);
    const $to = doc.resolve(point);
    const before = $from.parent.textBetween(0, $from.parentOffset, "", "\n");
    const { parent, parentOffset } = $to;
    const after = parent.textBetween(
      parentOffset,
      Math.min(parentOffset + 1, parent.content.size),
      "",
      "\n",
    );
    const replaced = replace
      ? doc.textBetween(replace.from, replace.to, " ")
      : undefined;
    const place = { before, after, language: shown.language, replaced };
    return { ...joinSpoken(words, place), before, after };
  }

  /** Puts words into the text at the voice, as one step to undo. `carry`
   *  takes the caret along to their end. */
  private insert(words: string, carry: boolean) {
    const { state } = this.view;
    const { point, replace, open } = this.state;
    const { lead, text, trail } = this.joined(words);
    const at = replace?.from ?? point;
    const tr = closeHistory(state.tr);
    if (!carry) tr.setStoredMarks(null);
    tr.insertText(lead + text + trail, at, point);
    const end = tr.mapping.map(point) - trail.length;
    const from = end - text.length;
    if (carry) tr.setSelection(TextSelection.create(tr.doc, end));
    else if (state.selection instanceof TextSelection) {
      // A caret right at the voice stays before the new words, and a
      // selection doesn't grow into them.
      const { empty, anchor, head } = state.selection;
      const kept = (pos: number) =>
        tr.mapping.map(pos, empty || pos !== state.selection.from ? -1 : 1);
      tr.setSelection(TextSelection.create(tr.doc, kept(anchor), kept(head)));
    }
    const goesOn = open && !replace && point >= open.from && point <= open.to;
    this.dispatch(tr, {
      point: end,
      replace: null,
      settled: { from, to: end },
      open: goesOn
        ? {
            ...open,
            to: point === open.to ? end : tr.mapping.map(open.to),
            trail: open.trail || !!trail,
          }
        : {
            from,
            to: end,
            replaced: replace && state.doc.slice(replace.from, replace.to),
            lead: !!lead,
            trail: !!trail,
          },
    });
    // What the writer types next is a step of its own.
    this.dispatch(closeHistory(this.view.state.tr));
    clearTimeout(this.freshTimer);
    this.freshTimer = window.setTimeout(() => {
      if (!this.view.isDestroyed)
        this.dispatch(this.view.state.tr, { fresh: DecorationSet.empty });
    }, SETTLE_MS);
  }

  /** Settled words go into the text once the writer's hand is free. */
  private drain() {
    if (this.busy || this.ended || !this.queue.length) return;
    const phrases = this.queue;
    this.queue = [];
    this.join();
    for (const words of phrases) this.insert(words, this.together);
    this.refresh();
  }

  /** Every word heard so far becomes text as it stands; the voice won't
   *  change it any more. */
  take(carry = this.together) {
    if (!this.pending) return;
    const words = [...this.queue, this.interim].filter(Boolean).join(" ");
    if (this.interim) this.session?.settle();
    this.queue = [];
    this.interim = "";
    this.insert(words, carry);
    this.refresh();
  }

  /** The caret stayed behind while the writer put something right at the
   *  voice: now that they speak on, it goes along again. */
  private join() {
    if (!this.follow || this.held || this.busy || this.here) return;
    const { state } = this.view;
    const { point, replace } = this.state;
    this.dispatch(
      state.tr.setSelection(TextSelection.create(state.doc, point)),
      { replace },
    );
  }
  private hold(ms: number) {
    this.heldUntil = performance.now() + ms;
    clearTimeout(this.holdTimer);
    this.holdTimer = window.setTimeout(() => this.refresh(), ms + 10);
  }

  /** The voice goes on at the caret, or over the selected words; what was
   *  said before is the writer's. */
  goOnHere() {
    this.origin = null;
    // At the voice already: the caret goes along with it again.
    if (this.here) this.heldUntil = 0;
    else {
      this.take(false);
      this.aim(false);
    }
    focusText(this.view);
    this.refresh();
  }

  /** The writer put the caret somewhere. */
  private placed() {
    this.origin = null;
    this.follow = this.here;
    if (this.here) this.hold(HOLD_FIX);
    this.refresh();
  }

  private press(event: PointerEvent) {
    if (!this.live || event.button) return;
    const { clientX: left, clientY: top, target } = event;
    // On unsettled words: they are text by the time the caret gets there.
    if (this.mark.words.contains(target as Node)) this.take(false);
    this.pressed = true;
    // The empty space behind the last word is the voice's own place.
    const bars = this.mark.bars.getBoundingClientRect();
    this.atVoice =
      this.view.posAtCoords({ left, top })?.pos === this.state.point &&
      (top > bars.bottom + 12 ||
        (left >= bars.left - 6 && top > bars.top - 12));
    const up = () => {
      ends.abort();
      // The browser has placed the caret, and the editor has read it.
      setTimeout(() => {
        this.pressed = false;
        if (this.ended || !this.live) return;
        this.placed();
        if (this.here && this.atVoice) this.heldUntil = 0;
        this.drain();
        this.refresh();
      });
    };
    const ends = new AbortController();
    const { signal } = ends;
    window.addEventListener("pointerup", up, { signal });
    window.addEventListener("pointercancel", up, { signal });
  }

  keydown(event: KeyboardEvent) {
    const { key, code, ctrlKey, metaKey, shiftKey } = event;
    const command = ctrlKey || metaKey;
    const enter = key === "Enter" && !command && !shiftKey;
    if (this.live && this.here && this.pending && !this.view.composing)
      readVisibleCaret(this.view);
    if (this.live && this.here && this.pending) {
      // Keys that write at the voice, or go back into its words. With the
      // caret held before them, only those that go on into them.
      const into = ["ArrowRight", "Delete", "Enter"].includes(key);
      const back = ["Backspace", "ArrowLeft", "Home"].includes(key);
      const types =
        ["Tab", "Process", "Dead", "Unidentified"].includes(key) ||
        [...key].length === 1;
      // Undo and paste, by position too for other alphabets.
      const edits = /^[zv]$/i.test(key) || /^Key[ZV]$/.test(code);
      // Writing on after accepting: that comes behind the last words.
      const behind =
        this.accepting && !command && (enter || [...key].length === 1);
      if (behind) return;
      if (into || (this.together && (back || (command ? edits : types))))
        this.take();
    }
    // A new line accepts what stands before it, and the voice goes on there.
    const { open } = this.state;
    const { from, to } = this.view.state.selection;
    if (enter && open && from >= open.from && to <= open.to)
      this.dispatch(this.view.state.tr, { open: null });
  }

  /** After every change of the editor that dictation didn't make. */
  changed(before: EditorState) {
    if (this.own || this.ended) return;
    const { state } = this.view;
    if (!this.live) {
      if (this.state.open) this.refresh();
      else this.dispose();
      return;
    }
    if (state.doc !== before.doc) {
      // A new line is there to be spoken into.
      const line = !state.doc.resolve(this.state.point).parentOffset;
      if (this.follow && !(this.here && line))
        this.hold(
          state.doc.content.size < before.doc.content.size
            ? HOLD_FIX
            : HOLD_TYPED,
        );
    } else if (!state.selection.eq(before.selection) && !this.pressed)
      return this.placed();
    this.refresh();
  }

  /** Draws what isn't text yet, and what follows from where the voice and
   *  the caret are. */
  refresh() {
    if (this.ended || this.view.isDestroyed) return;
    if (this.live) {
      if (this.pending) this.join();
      const settled = this.queue.join(" ");
      const all = [settled, this.interim].filter(Boolean).join(" ");
      const { open } = this.state;
      this.mark.draw({
        ...this.joined(all),
        settled: settled ? settled.split(" ").length : 0,
        first: !open,
      });
      const root = this.view.dom.parentElement!.classList;
      root.add("dictating");
      root.toggle("with-voice", this.together);
      // Drawn words stand in for the ones they replace.
      root.toggle("with-words", !!all);
      this.mark.element.toggleAttribute("data-ending", shown.ending);
      // The page goes along with the voice, unless the writer has scrolled
      // it out of view or is busy elsewhere.
      if (this.follow && this.inView) keepVoiceInView(this.view, this.mark);
    }
    show({ open: !!this.state.open || this.pending });
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.look());
  }

  /** Where everything is, once it is on the page. */
  look() {
    if (this.ended || this.view.isDestroyed) return;
    const mark = this.live ? this.mark : null;
    this.inView = voiceInView(this.view, mark);
    show({ place: panelPlace(this.view, mark, panel) });
  }
}

let current: Dictation | null = null;
/** The panel, to place it by its size. */
let panel: HTMLElement | null = null;
export function dictationPanel(element: HTMLElement | null) {
  panel = element;
  if (element) current?.look();
}

const ready = (language: string) =>
  theVoice()?.language(language)?.state === "ready";

export function startDictating(view: EditorView) {
  if (!ready(shown.language))
    return show({ wanted: shown.language, error: null });
  if (current && current.view !== view) current.finish();
  current?.cut();
  const { selection, doc } = view.state;
  const { open } = dictationState(view.state);
  // A file only just opened: at its end, not before its first word.
  if (!view.hasFocus() && selection.eq(Selection.atStart(doc)))
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(doc)));
  focusText(view);
  current ??= new Dictation(view);
  current.start({ doc, selection, open });
}
export const stopDictating = () => current?.stop();
/** Stops without a trace, if nothing was heard or changed yet. */
export const abandonDictation = () => !!current?.abandon();
export function toggleDictation(view: EditorView) {
  if (shown.listening) stopDictating();
  else startDictating(view);
}
/** The next words land at the caret, or replace the selected ones. Starts
 *  dictation if it isn't on. */
export function dictateHere(view: EditorView) {
  // Right after a click the editor may not know of the caret's new place.
  if (view.hasFocus()) readVisibleCaret(view);
  if (shown.listening && current?.view === view) current.goOnHere();
  else startDictating(view);
}
/** Speaks on at the end of the open words. */
export function goOnDictating() {
  if (!current || shown.listening) return;
  const { view } = current;
  current.cut();
  const { open } = dictationState(view.state);
  if (open)
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, open.to)),
    );
  startDictating(view);
}
/** Whether it listens or words are open. */
export const dictationActive = () => !!current;
export const acceptDictated = () => current?.accept();
export const declineDictated = () => current?.decline();
/** Stops at once and leaves the words as they are, before the text goes. */
export const finishDictating = () => current?.finish();
/** The words heard so far become text, before something reads it. */
export const keepWords = () => current?.take();
export const wordsPending = () => !!current?.pending;
export const dismissDictationError = () => show({ error: null });
function goOnIn(language: string) {
  if (language === shown.language) return;
  // The words so far settle in the language they were spoken in.
  current?.setLanguage(language);
  show({ language });
}
/** Goes on in this language, or offers its download. */
export function setDictationLanguage(language: string) {
  if (ready(language)) goOnIn(language);
  show({ wanted: ready(language) ? null : language });
}
/** Starts in this language, now that it is there. */
export function dictateIn(view: EditorView, language: string) {
  goOnIn(language);
  startDictating(view);
}
export const dismissWanted = () => show({ wanted: null });
// A new default in Settings is what dictation goes on in, and a language
// taken off the list isn't used any more.
let usual = shown.language;
subscribeDictationSettings(() => {
  const { language, languages } = dictationSettings();
  if (language !== usual || !languages.includes(shown.language))
    goOnIn(language);
  usual = language;
});
export function nextDictationLanguage() {
  const { languages } = dictationSettings();
  const at = languages.indexOf(shown.language);
  const others = [...languages.slice(at + 1), ...languages.slice(0, at)];
  // One to download is offered only if there is no other.
  const next = others.find(ready) ?? others[0];
  if (next) setDictationLanguage(next);
}
