// Opening the writing on this device with the recovery key, when no other
// device is at hand. Loads with Adding.tsx. The key is only in this window's
// memory, and never sent.
import { useEffect, useId, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { missingOfKey } from "../../core/account/typed";
import { openWithRecoveryKey, toldNotice } from "../../platform/account/keys";
import { AccountStep } from "./AccountFrame";
import { openRecoveryKey } from "./accounts";
import { KeysUnsure, NewerKey } from "./notices";
import { setStanding } from "./who";
import { keyWords } from "./words";

export function UseKey({ leave, email }: { leave: () => void; email: string }) {
  const ids = useId();
  const field = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<
    "type" | "opened" | "cannot-open" | "newer-key" | "unsure"
  >("type");
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);

  async function use() {
    setProblem(null);
    setBusy(true);
    const answer = await openWithRecoveryKey(typed);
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
    else setStep(answer.notice ? "newer-key" : "opened");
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
              aria-invalid={!!problem}
              aria-describedby={`${problem ? `${ids}-problem ` : ""}${ids}-what`}
            />
            {problem && (
              <p id={`${ids}-problem`} className="panel-error" role="alert">
                {problem}
              </p>
            )}
          </div>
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
          <p>Your recovery key stays the same. Keep it.</p>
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
            several, the one with the highest number is the newest.
          </p>
          <p>The copy on our server may also be damaged.</p>
          <p className="account-quiet">
            Signed in as <b>{email}</b>
          </p>
        </AccountStep>
      );
    case "newer-key":
      return (
        <NewerKey
          close={() => {
            void toldNotice("replaced");
            leave();
          }}
        />
      );
    case "unsure":
      return <KeysUnsure close={leave} />;
  }
}
