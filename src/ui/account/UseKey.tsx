// Opening the writing on this device with the recovery key, when no other
// device is at hand. Loads with Adding.tsx. The key is only in this window's
// memory, and never sent.
import { useEffect, useId, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { keysIn, missingOfKey } from "../../core/account/typed";
import {
  onlyKeyOf,
  openWithRecoveryKey,
  toldNotice,
} from "../../platform/account/keys";
import { AccountStep, Quiet, useStillSo } from "./AccountFrame";
import { openRecoveryKey } from "./accounts";
import { DeleteAccount } from "./DeleteAccount";
import { KeysUnsure, NewerKey, OwnNewerKey } from "./notices";
import { lookAgain, saidEnough, setStanding, useWho } from "./who";
import { keyWords } from "./words";

export function UseKey({ leave, email }: { leave: () => void; email: string }) {
  const ids = useId();
  const field = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<
    | "type"
    | "opened"
    | "cannot-open"
    | "newer-key"
    | "own-newer"
    | "unsure"
    | "no-key"
    | "neither"
  >("type");
  const [typed, setTyped] = useState("");
  const device = useWho()?.device;
  const [here] = useState(device);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** It is known that the key that was typed counts: only then it is to be
   *  kept. */
  const [counts, setCounts] = useState(false);
  const [number, setNumber] = useState(0);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);
  const added = () => {
    setCounts(false);
    setStep("opened");
  };
  useStillSo(["opened", "newer-key", "own-newer"].includes(step), added);

  async function use() {
    setProblem(null);
    setBusy(true);
    const answer = await openWithRecoveryKey(typed);
    const who = await lookAgain();
    if (!open.current) return;
    setBusy(false);
    switch (answer.is) {
      case "ok":
        break;
      case "cannot-open":
        return setStep("cannot-open");
      // The account button says what helps.
      case "signed-out":
      case "changed":
        return leave();
      default:
        setProblem(keyWords(answer, missingOfKey(typed)));
        return field.current?.focus();
    }
    setStanding(answer);
    // The server has no keys of this account: its first ones are made here.
    if (answer.keys === "first") openRecoveryKey();
    else if (answer.keys === "needed") leave();
    else if (answer.keys === "unsure") setStep("unsure");
    else if (answer.keys !== "ready" || answer.newer) added();
    else if (answer.own) {
      // It needn't be said once more that it works.
      saidEnough.of = who?.counts;
      setNumber(answer.own);
      setStep("own-newer");
    } else if (answer.notice === "replaced") setStep("newer-key");
    else {
      setCounts(!answer.notice);
      setStep("opened");
    }
  }

  switch (step) {
    case "type":
      return (
        <AccountStep
          title="Use your recovery key"
          close={leave}
          quiet={["Cancel", leave]}
          main={["Open my writing", () => void use()]}
          busy={busy}
          first={field}
          plain
        >
          <p id={`${ids}-what`}>Type or paste the seven groups you saved.</p>
          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-key`}>Recovery key</Label>
            <Input
              ref={field}
              id={`${ids}-key`}
              className="account-whole-key"
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              translate="no"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              onPaste={(event) => {
                // Perhaps the whole file, or with quotes around it.
                const text = event.clipboardData.getData("text");
                const maybe = keysIn(text);
                if (!maybe.length) return;
                event.preventDefault();
                void onlyKeyOf(maybe).then((key) => setTyped(key ?? text));
              }}
              aria-invalid={!!problem}
              aria-describedby={`${problem ? `${ids}-problem ` : ""}${ids}-what`}
            />
            {problem && (
              <p id={`${ids}-problem`} className="panel-error" role="alert">
                {problem}
              </p>
            )}
          </div>
          <p>
            <Quiet onClick={() => busy || setStep("no-key")}>
              I don’t have my key
            </Quiet>
          </p>
        </AccountStep>
      );
    case "opened":
      return (
        <AccountStep
          title="This device is added"
          close={leave}
          main={["OK", leave]}
          plain
        >
          <p>It can now open your writing.</p>
          {counts && <p>Your recovery key stays the same. Keep it.</p>}
        </AccountStep>
      );
    case "cannot-open":
      return (
        <AccountStep
          title="This key doesn’t open it"
          close={leave}
          quiet={["Cancel", leave]}
          main={["Try again", () => setStep("type")]}
          plain
        >
          <p>
            It may be an older key or one from another account. If you have
            several, try each of them.
          </p>
          <p>The copy on our server may also be damaged.</p>
          <p className="account-quiet">
            Signed in as <b>{email}</b>
          </p>
        </AccountStep>
      );
    case "no-key":
      return (
        <AccountStep
          title="Without your key"
          close={leave}
          quiet={["I have neither", () => setStep("neither")]}
          main={["Back", () => setStep("type")]}
          plain
        >
          <p>
            Look for another device that still opens your writing, even an old
            one. It can add this one.
          </p>
          <p>
            If you have neither, nobody can open the copy on our server. We
            can’t either.
          </p>
        </AccountStep>
      );
    case "neither":
      return <DeleteAccount here={here} lost leave={leave} />;
    case "newer-key":
      return (
        <NewerKey
          close={() => {
            void toldNotice("replaced");
            added();
          }}
        />
      );
    case "own-newer":
      return <OwnNewerKey number={number} close={added} plain />;
    case "unsure":
      return <KeysUnsure close={leave} />;
  }
}
