// Settings → AI: the writer's own OpenRouter key, the model, and whether the
// AI's edits wait for the writer. All of it is kept on this device only
// (src/platform/ai.ts), never in the writing's settings, so it is saved here
// at once and not through the dialog's draft.
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Eye, EyeOff } from "lucide-react";
import {
  AiError,
  DEFAULT_AI_MODEL,
  aiErrorText,
  type AiEdits,
} from "../core/ai";
import {
  AiSaveError,
  aiProvider,
  aiState,
  saveAiKey,
  saveAiSettings,
  subscribeAi,
} from "../platform/ai";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

const EDITS: { value: AiEdits; label: string; help: string }[] = [
  {
    value: "approve",
    label: "Approve",
    help: "Each edit is shown in the text, and you accept or reject it.",
  },
  {
    value: "auto",
    label: "Auto",
    help: "The AI makes its edits in your text straight away.",
  },
];

type Check =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "ok"; creditLeft: number | null }
  | { state: "failed"; message: string };

const dollars = (amount: number) =>
  new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
  }).format(amount);

export function AiSettingsSection() {
  const { key, settings, unsaved } = useSyncExternalStore(subscribeAi, aiState);
  const id = useId();
  const [shown, setShown] = useState(false);
  // The key field is left to itself, and its text is set through `.value`:
  // React would also write the key into the field's value attribute, where
  // a page-wide CSS selector can see it. It always shows the key in use:
  // what the writer types here is that key already (give or take spaces
  // around it), so only a change from another tab writes to it.
  const keyField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const field = keyField.current;
    if (field && field.value.trim() !== (key ?? "")) field.value = key ?? "";
  }, [key]);
  const [check, setCheck] = useState<Check>({ state: "idle" });
  const checking = useRef<AbortController | null>(null);
  // The model as typed: empty while the writer types a new one.
  const [model, setModel] = useState(settings.model);
  const modelField = useRef<HTMLInputElement>(null);
  // The model in use shows, also when another tab changed it. What the
  // writer typed stays as typed when it is that model (spaces around it
  // aside), and a field emptied here stays empty while the writer types.
  useEffect(() => {
    setModel((typed) =>
      typed.trim() === settings.model ||
      (typed.trim() === "" &&
        settings.model === DEFAULT_AI_MODEL &&
        document.activeElement === modelField.current)
        ? typed
        : settings.model,
    );
  }, [settings.model]);

  const stopCheck = () => {
    checking.current?.abort();
    checking.current = null;
  };
  useEffect(() => stopCheck, []);

  // A refused save is shown from `unsaved`, for as long as it is true.
  const saving = (save: () => void) => {
    try {
      save();
    } catch (e) {
      if (!(e instanceof AiSaveError)) throw e;
    }
  };
  const saveSettings = (change: Parameters<typeof saveAiSettings>[0]) =>
    saving(() => saveAiSettings(change));
  // What was found about a key, here or in another tab, is about that key.
  useEffect(() => {
    stopCheck();
    setCheck({ state: "idle" });
  }, [key]);
  const setKey = (value: string | null) => saving(() => saveAiKey(value));

  const checkKey = async () => {
    stopCheck();
    const controller = new AbortController();
    checking.current = controller;
    setCheck({ state: "checking" });
    try {
      const { creditLeft } = await aiProvider().checkKey(controller.signal);
      if (checking.current === controller)
        setCheck({ state: "ok", creditLeft });
    } catch (e) {
      if (checking.current !== controller) return;
      setCheck({
        state: "failed",
        message: e instanceof AiError ? e.message : aiErrorText("other"),
      });
    } finally {
      if (checking.current === controller) checking.current = null;
    }
  };

  return (
    <div className="grid grid-cols-1 gap-8">
      <SettingsSection
        title="AI proofreading"
        description="Finds typos, spelling mistakes, slips in punctuation and formatting. It doesn’t rewrite your text."
      >
        <SettingsRow
          title="Provider: OpenRouter"
          description={
            <>
              When you start a proofread, the text goes from this device
              straight to OpenRouter, which passes it to the model you choose
              below. You pay OpenRouter for what you use, with your own key.
              Your text isn’t sent until you start a proofread.
            </>
          }
        />
        <SettingsRow
          title="OpenRouter key"
          htmlFor={`${id}-key`}
          stack
          description={
            <>
              Kept on this device only. It isn’t part of your backups or
              exports. Make a key at{" "}
              <a
                href="https://openrouter.ai/settings/keys"
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-2"
              >
                openrouter.ai
              </a>
              .
            </>
          }
          control={
            <div className="grid gap-2">
              <div className="flex gap-2">
                <Input
                  id={`${id}-key`}
                  type={shown ? "text" : "password"}
                  ref={keyField}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder="sk-or-…"
                  autoComplete="off"
                  // Not a password to offer to save: for the browser's own
                  // and common password managers.
                  data-1p-ignore=""
                  data-lpignore="true"
                  data-bwignore=""
                  spellCheck={false}
                  className="font-mono"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label={shown ? "Hide key" : "Show key"}
                  aria-pressed={shown}
                  onClick={() => setShown(!shown)}
                >
                  {shown ? <EyeOff /> : <Eye />}
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!key || check.state === "checking"}
                  onClick={checkKey}
                >
                  Check key
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!key}
                  onClick={() => setKey(null)}
                >
                  Remove key
                </Button>
                <span
                  role="status"
                  data-key-check={check.state}
                  className={
                    check.state === "failed"
                      ? "text-xs text-destructive"
                      : "text-xs text-muted-foreground"
                  }
                >
                  {check.state === "checking"
                    ? "Checking…"
                    : check.state === "ok"
                      ? `The key works.${
                          check.creditLeft === null
                            ? ""
                            : ` It can spend ${dollars(check.creditLeft)} more.`
                        }`
                      : check.state === "failed"
                        ? check.message
                        : ""}
                </span>
              </div>
            </div>
          }
        />
        <SettingsRow
          title="Model"
          htmlFor={`${id}-model`}
          stack
          description={
            <>
              An OpenRouter model id. Small, fast models suit proofreading.
              Empty means the default, <code>{DEFAULT_AI_MODEL}</code>.
            </>
          }
          control={
            <Input
              id={`${id}-model`}
              ref={modelField}
              value={model}
              onChange={(e) => {
                setModel(e.target.value);
                saveSettings({ model: e.target.value });
              }}
              onBlur={() => setModel(aiState().settings.model)}
              placeholder={DEFAULT_AI_MODEL}
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
            />
          }
        />
        <fieldset className="grid gap-2 px-4 py-3.5">
          <legend className="float-left mb-1 text-sm font-medium text-foreground">
            Edits
          </legend>
          {EDITS.map((choice) => (
            <label
              key={choice.value}
              className="clear-left flex items-start gap-2.5 text-sm"
            >
              <input
                type="radio"
                name={`${id}-edits`}
                value={choice.value}
                checked={settings.edits === choice.value}
                onChange={() => saveSettings({ edits: choice.value })}
                className="mt-0.5 size-4 accent-primary"
              />
              <span className="grid gap-0.5">
                <span className="font-medium text-foreground">
                  {choice.label}
                </span>
                <span className="text-xs text-muted-foreground">
                  {choice.help}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      </SettingsSection>
      {unsaved.key && (
        <p role="alert" className="px-1 text-sm text-destructive">
          The key isn’t saved. {unsaved.key}
        </p>
      )}
      {unsaved.settings && (
        <p role="alert" className="px-1 text-sm text-destructive">
          The model and edits aren’t saved. {unsaved.settings}
        </p>
      )}
    </div>
  );
}
