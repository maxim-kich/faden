// The account's first recovery key: why, the key, and its last group typed from
// the copy the writer saved. Loads on demand. The key is only in this window's
// memory: nothing is stored or sent before the last step.
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import wordmark from "../../../brand/logo/fdn-wordmark.svg?raw";
import {
  sheetName,
  sheetPage,
  sheetText,
  type RecoverySheet,
} from "../../core/account/recoverySheet";
import { isLastGroup } from "../../core/account/typed";
import { newRecoveryKey, toldNotice } from "../../platform/account/keys";
import { checkNow } from "../../platform/account/watch";
import { whoIsHere } from "../../platform/account/who";
import { download } from "../../platform/download";
import { printInBrowser } from "../../platform/print";
import { AccountStep } from "./AccountFrame";
import { focusAccountButton } from "./focus";
import { AlreadySetUp, KeysUnsure } from "./notices";
import { setStanding, waitingWasTold } from "./who";
import { KEY_NOT_KEPT, problemWords } from "./words";

type Made = Extract<Awaited<ReturnType<typeof newRecoveryKey>>, { is: "ok" }>;
/** The server may take longer: what is saved here is said by then. */
const LONG = 8_000;

export default function RecoveryKey({ close }: { close: () => void }) {
  const ids = useId();
  const [step, setStep] = useState<
    "why" | "key" | "type" | "waiting" | "refused" | "unsure" | "over"
  >("why");
  const [stopping, setStopping] = useState(false);
  const [made, setMade] = useState<Made | null>(null);
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const opener = useRef(document.activeElement);
  const open = useRef(true);
  /** What was printed goes with the window. */
  const printing = useRef<AbortSignal>(undefined);
  useEffect(() => {
    open.current = true;
    const closed = new AbortController();
    printing.current = closed.signal;
    return () => {
      open.current = false;
      closed.abort();
    };
  }, []);

  const leave = () => {
    close();
    focusAccountButton(opener.current);
  };
  /** The key was shown, and may be saved somewhere: it won't work. */
  const stop = () => !busy && setStopping(true);
  const said = problem && (
    <p id={`${ids}-problem`} className="panel-error" role="alert">
      {problem}
    </p>
  );

  async function make() {
    setProblem(null);
    setBusy(true);
    const answer = await newRecoveryKey("first");
    // From another device or tab there are keys by now, or another sign-in: the
    // menu says how things stand. No key was seen here yet.
    const changed = answer.is === "changed";
    if (changed) await checkNow();
    setBusy(false);
    if (!open.current) return;
    if (changed) return leave();
    if (answer.is !== "ok") return setProblem(problemWords(answer));
    setMade(answer);
    setStep("key");
  }
  async function finish(key: Made) {
    if (!isLastGroup(typed, key.code)) {
      field.current?.select();
      return setProblem(
        "That isn’t the last group. Look at the copy you saved.",
      );
    }
    setProblem(null);
    setBusy(true);
    const late = setTimeout(async () => {
      const now = await whoIsHere();
      if (now.is === "ok" && now.who?.waiting) waits();
    }, LONG);
    const waits = () => {
      if (!open.current) return;
      waitingWasTold();
      setBusy(false);
      setStep((now) => (now === "type" ? "waiting" : now));
    };
    const answer = await key.save();
    clearTimeout(late);
    if (!open.current) return;
    setBusy(false);
    if (["changed", "newer", "damaged"].includes(answer.is))
      return setStep("over");
    if (answer.is !== "ok")
      return setProblem(
        answer.is === "not-kept" ? KEY_NOT_KEPT : problemWords(answer),
      );
    setStanding(answer);
    if (answer.notice) setStep("refused");
    else if (answer.keys === "ready") leave();
    else if (answer.keys === "unsure") setStep("unsure");
    else waits();
  }

  if (stopping)
    return (
      <AccountStep
        title="Stop here?"
        close={leave}
        quiet={["Stop", leave]}
        main={["Go on", () => setStopping(false)]}
      >
        <p>
          Nothing has been sent. Your writing stays on this device, as before.
        </p>
        <p>The key you saved won’t work. Next time you get a new one.</p>
      </AccountStep>
    );
  if (step === "why" || !made)
    return (
      <AccountStep
        title="Locked before it leaves"
        close={leave}
        quiet={["Not now", leave]}
        main={["Show my key", () => void make()]}
        busy={busy}
      >
        <p>
          Your writing is locked on this device before it is sent. We can’t read
          it, and we can’t unlock it for you.
        </p>
        <p>
          So you get a recovery key. It opens your writing if you lose your
          devices.
        </p>
        <p className="account-quiet">
          Is your writing on another device? Start there.
        </p>
        {said}
      </AccountStep>
    );
  if (step === "key")
    return (
      <AccountStep
        title="Your recovery key"
        close={stop}
        quiet={["Not now", stop]}
        main={["I’ve saved it", () => setStep("type")]}
      >
        <Key {...made} printing={printing} />
        <p>
          If you lose this key and your devices, nobody can open your writing.
        </p>
      </AccountStep>
    );
  if (step === "type")
    return (
      <AccountStep
        title="Type the last group"
        close={stop}
        quiet={[
          "Show the key again",
          () => {
            if (busy) return;
            setProblem(null);
            setTyped("");
            setStep("key");
          },
        ]}
        main={["Finish", () => void finish(made)]}
        busy={busy}
        first={field}
      >
        <p id={`${ids}-where`}>
          The last four characters, from the copy you saved.
        </p>
        <div className="grid gap-1.5">
          <Label htmlFor={`${ids}-group`}>Last group</Label>
          <Input
            ref={field}
            id={`${ids}-group`}
            className="account-group"
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            translate="no"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            aria-invalid={!!problem}
            aria-describedby={`${problem ? `${ids}-problem ` : ""}${ids}-where`}
          />
          {said}
        </div>
      </AccountStep>
    );
  if (step === "waiting")
    return (
      <AccountStep
        title="Saved here, not confirmed yet"
        close={leave}
        main={["OK", leave]}
      >
        <p>
          Keep the key you saved. It works once our server has confirmed it.
        </p>
        <p>
          Faden tries again by itself and tells you when it works. Until then
          nothing is sent.
        </p>
      </AccountStep>
    );
  if (step === "over")
    return (
      <AccountStep
        title="This key doesn’t work"
        close={leave}
        main={["OK", leave]}
      >
        <p>
          Something changed in another window while you were here. Don’t keep
          this key. If you saved one there, keep that one.
        </p>
      </AccountStep>
    );
  if (step === "refused")
    return (
      <AlreadySetUp
        close={() => {
          void toldNotice("refused");
          leave();
        }}
      />
    );
  return <KeysUnsure close={leave} />;
}

/** The key itself, and the ways to keep it. */
function Key({
  code,
  number,
  printing,
}: {
  code: string;
  number: number;
  printing: RefObject<AbortSignal | undefined>;
}) {
  const shown = useRef<HTMLParagraphElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const sheet = (): RecoverySheet => ({
    code,
    number,
    date: new Date().toLocaleDateString(undefined, {
      day: "numeric",
      month: "long",
      year: "numeric",
    }),
  });
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      // The browser refuses: marked, to be copied by hand.
      getSelection()?.selectAllChildren(shown.current!);
    }
  }
  return (
    <>
      <p
        ref={shown}
        className="account-key"
        role="group"
        aria-label="Recovery key"
        translate="no"
      >
        {code.split("-").map((group, i) => (
          <span key={i}>{group} </span>
        ))}
      </p>
      <div className="account-ways">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            const file = sheet();
            download(
              `${sheetName(file)}.txt`,
              sheetText(file),
              "text/plain;charset=utf-8",
            );
          }}
        >
          Download
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            const page = sheet();
            void printInBrowser(
              sheetPage(page, wordmark),
              sheetName(page),
              printing.current,
            );
          }}
        >
          Print
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void copy()}
        >
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </Button>
      </div>
    </>
  );
}
