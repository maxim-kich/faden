// The account's first recovery key, or a new one: for the first one why, then
// the key, and its last group typed from the copy the writer saved. Loads on demand. The key is only in this window's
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
import type { Notice } from "../../core/account/kept";
import { isLastGroup } from "../../core/account/typed";
import { newRecoveryKey, toldNotice } from "../../platform/account/keys";
import { checkNow } from "../../platform/account/watch";
import { whoIsHere } from "../../platform/account/who";
import { download } from "../../platform/download";
import { printInBrowser } from "../../platform/print";
import { AccountStep, useStillSo } from "./AccountFrame";
import { focusAccountButton } from "./focus";
import { AlreadySetUp, KeysUnsure, NewerKey, NewKeyWorks } from "./notices";
import { lookAgain, saidEnough, setStanding, waitingWasTold } from "./who";
import { KEY_NOT_KEPT, problemWords } from "./words";

type Made = Extract<
  Awaited<ReturnType<typeof newRecoveryKey>>,
  { is: "ok" }
> & { at: Date };
/** The server may take longer: what is saved here is said by then. */
const LONG = 8_000;

/** How long the window waits for a new key before it opens without. */
const SOON = 800;

export default function RecoveryKey({
  renew,
  close,
}: {
  /** Another one for the account's keys, which are here. */
  renew: boolean;
  close: () => void;
}) {
  const ids = useId();
  const [step, setStep] = useState<
    | "opening"
    | "news"
    | "why"
    | "key"
    | "type"
    | "waiting"
    | "works"
    | "refused"
    | "unsure"
    | "over"
  >(renew ? "opening" : "why");
  const [stopping, setStopping] = useState(false);
  const [news, setNews] = useState<Notice | null>(null);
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
  // `news` too: the key that would come next is overtaken by then.
  useStillSo(["news", "refused", "works"].includes(step), leave);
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
    const answer = await newRecoveryKey(renew ? "new" : "first");
    // From another device or tab there are keys by now, or another sign-in: the
    // menu says how things stand. No key was seen here yet.
    const changed = answer.is === "changed";
    const stands = changed ? await checkNow() : null;
    setBusy(false);
    if (!open.current) return;
    if (renew && stands?.is === "ok") {
      // The one made before isn't confirmed yet: no other until then.
      if (stands.keys === "waiting") return waits();
      if (stands.keys === "unsure") return setStep("unsure");
    }
    if (changed || answer.is === "signed-out") return leave();
    if (answer.is !== "ok") return setProblem(problemWords(answer));
    // What the writer wasn't told yet is about a key before this one.
    const who = renew ? await lookAgain() : null;
    if (!open.current) return;
    saidEnough.of = who?.counts;
    setNews(who?.notice ?? null);
    setMade({ ...answer, at: new Date() });
    setStep(who?.notice ? "news" : "key");
  }
  const latest = useRef(make);
  latest.current = make;
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!renew) return;
    const once = setTimeout(() => void latest.current());
    const soon = setTimeout(() => setLate(true), SOON);
    return () => {
      clearTimeout(once);
      clearTimeout(soon);
    };
  }, [renew]);
  /** It is stored here, and the server hasn't confirmed it. */
  function waits() {
    if (!open.current) return;
    waitingWasTold();
    setBusy(false);
    setStep((now) => (now === "type" || now === "opening" ? "waiting" : now));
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
    const slow = setTimeout(async () => {
      const now = await whoIsHere();
      if (now.is === "ok" && now.who?.waiting) waits();
    }, LONG);
    const answer = await key.save();
    clearTimeout(slow);
    if (!open.current) return;
    const now = await lookAgain();
    if (!open.current) return;
    setBusy(false);
    if (["changed", "newer", "damaged"].includes(answer.is))
      return setStep("over");
    if (answer.is !== "ok")
      return setProblem(
        answer.is === "not-kept" ? KEY_NOT_KEPT : problemWords(answer),
      );
    setStanding(answer);
    if (renew && answer.keys === "ready") saidEnough.of = now?.counts;
    if (answer.notice) setStep("refused");
    else if (answer.keys === "ready" && renew) setStep("works");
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
        {renew ? (
          <>
            <p>Your old recovery key stays as it is. Keep it.</p>
            <p>The new key you saved won’t work.</p>
          </>
        ) : (
          <>
            <p>
              Nothing has been sent. Your writing stays on this device, as
              before.
            </p>
            <p>The key you saved won’t work. Next time you get a new one.</p>
          </>
        )}
      </AccountStep>
    );
  if (step === "opening")
    return problem || late ? (
      <AccountStep
        title="Your new recovery key"
        close={leave}
        quiet={["Close", leave]}
        main={["Try again", () => void make()]}
        busy={busy}
      >
        {said}
      </AccountStep>
    ) : null;
  if (step === "news" && news)
    return (
      <NewerKey
        close={() => {
          void toldNotice(news);
          setStep("key");
        }}
      />
    );
  if (step === "why")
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
  if (step === "key" && made)
    return (
      <AccountStep
        title={renew ? "Your new recovery key" : "Your recovery key"}
        close={stop}
        quiet={["Not now", stop]}
        main={["I’ve saved it", () => setStep("type")]}
      >
        <Key {...made} printing={printing} />
        <p>
          {renew
            ? "Keep your old key until Faden says that the new one works."
            : "If you lose this key and your devices, nobody can open your writing."}
        </p>
      </AccountStep>
    );
  if (step === "type" && made)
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
        {renew ? (
          <>
            <p>
              Keep both keys, the new one and the one before, until our server
              has confirmed the new one.
            </p>
            <p>
              Faden tries again by itself and tells you when the new one works.
            </p>
          </>
        ) : (
          <>
            <p>
              Keep the key you saved. It works once our server has confirmed it.
            </p>
            <p>
              Faden tries again by itself and tells you when it works. Until
              then nothing is sent.
            </p>
          </>
        )}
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
  if (step === "works" && made)
    return <NewKeyWorks number={made.number} close={leave} />;
  if (step === "refused") {
    const Refused = renew ? NewerKey : AlreadySetUp;
    return (
      <Refused
        close={() => {
          void toldNotice("refused");
          leave();
        }}
      />
    );
  }
  return <KeysUnsure close={leave} />;
}

/** The key itself, and the ways to keep it. */
function Key({
  code,
  number,
  at,
  printing,
}: Made & {
  printing: RefObject<AbortSignal | undefined>;
}) {
  const shown = useRef<HTMLParagraphElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const sheet: RecoverySheet = {
    code,
    number,
    date: at.toLocaleString(undefined, {
      dateStyle: "long",
      timeStyle: "short",
    }),
    time: at.toTimeString().slice(0, 5).replace(":", "."),
  };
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
      <p className="account-quiet">Key number {number}</p>
      <div className="account-ways">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            download(
              `${sheetName(sheet)}.txt`,
              sheetText(sheet),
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
            void printInBrowser(
              sheetPage(sheet, wordmark),
              sheetName(sheet),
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
