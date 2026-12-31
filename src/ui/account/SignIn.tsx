// Signing in: the address, then the code from the email. Loads on demand.
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Problem } from "../../core/account/answers";
import {
  caretAfter,
  codeDigits,
  isWholeCode,
  linkedAddress,
  sameAddress,
  spacedCode,
} from "../../core/account/typed";
import { EMAIL_MAX, emailProblem } from "../../core/waitlist";
import {
  askForCode,
  enterCode,
  forgetCode,
  whoIsHere,
} from "../../platform/account/account";
import { onKeptChange } from "../../platform/account/store";
import { preloadAccountMenu } from "../AccountButton";
import { PRIVACY_NOTICE } from "../WindowPhoto";
import { AccountFrame, Quiet } from "./AccountFrame";
import { focusAccountButton } from "./focus";
import {
  CODE_OVER,
  EIGHT_DIGITS,
  NO_MORE_CODES,
  problemWords,
  wrongCode,
} from "./words";
import { lookAgain } from "./who";

export default function SignIn({
  link,
  email: before,
  close,
}: {
  /** What an invitation's link brought: only ever fills in the field. */
  link?: string;
  /** The address of the sign-in that is over. */
  email?: string;
  close: () => void;
}) {
  const ids = useId();
  const field = useRef<HTMLInputElement>(null);
  const [given] = useState(() =>
    link === undefined ? (before ?? "") : linkedAddress(link),
  );
  /** None until it is known whether a code is awaited already. */
  const [step, setStep] = useState<"address" | "code" | null>(null);
  const [email, setEmail] = useState(given);
  const [sentTo, setSentTo] = useState("");
  const [digits, setDigits] = useState("");
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const caret = useRef<number | null>(null);
  const opener = useRef(document.activeElement);

  const leave = useCallback(() => {
    close();
    focusAccountButton(opener.current);
  }, [close]);
  /** Done, or somebody signed in here already. */
  const signedIn = useCallback(async () => {
    // The account button shows it by the time it gets the focus.
    await Promise.all([lookAgain(), preloadAccountMenu()]);
    leave();
  }, [leave]);

  const awaitCode = (address: string) => {
    setSentTo(address);
    setEmail(address);
    setDigits("");
    setOver(false);
    setProblem(null);
    setStep("code");
  };
  /** Goes to where things stand: a code may be awaited since before the page
   *  was closed, and another tab may have been first. */
  const start = useCallback(async () => {
    const now = await whoIsHere();
    if (now.is === "ok" && now.who && !now.who.signedOut) return signedIn();
    const awaited = now.is === "ok" ? now.awaited : null;
    if (awaited && (!given || sameAddress(given, awaited))) awaitCode(awaited);
    else setStep("address");
  }, [given, signedIn]);
  useEffect(() => {
    void start();
    void preloadAccountMenu();
  }, [start]);
  useEffect(
    () =>
      onKeptChange(async () => {
        const now = await whoIsHere();
        if (now.is === "ok" && now.who && !now.who.signedOut) void signedIn();
      }),
    [signedIn],
  );

  useEffect(() => {
    if (step && !busy) field.current?.focus();
  }, [step, busy]);
  useEffect(() => {
    if (step === "address") field.current?.select();
  }, [step]);
  useLayoutEffect(() => {
    if (caret.current !== null)
      field.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [digits]);

  /** Runs one request at a time. */
  async function run<T>(ask: () => Promise<T>) {
    setProblem(null);
    setBusy(true);
    try {
      return await ask();
    } finally {
      setBusy(false);
    }
  }
  async function sendCode(address: string) {
    if (busy) return;
    const wrong = emailProblem(address);
    if (wrong) return setProblem(wrong);
    const answer = await run(() => askForCode(address));
    if (answer.is === "ok") awaitCode(address);
    else if (answer.is === "changed") await start();
    else if (answer.is === "wait") setProblem(NO_MORE_CODES);
    // The server takes fewer addresses than the check here.
    else if (answer.is === "bad-request") setProblem(emailProblem("-"));
    else setProblem(problemWords(answer));
  }
  async function enter() {
    if (busy) return;
    if (!isWholeCode(digits)) return setProblem(EIGHT_DIGITS);
    const answer: { is: "ok" } | Problem = await run(() => enterCode(digits));
    if (answer.is === "ok") return signedIn();
    if (answer.is === "changed") return start();
    if (
      answer.is === "code-over" ||
      (answer.is === "wrong-code" && answer.left === 0)
    ) {
      setOver(true);
      return setProblem(CODE_OVER);
    }
    setProblem(
      answer.is === "wrong-code" && answer.left
        ? wrongCode(answer.left)
        : problemWords(answer),
    );
  }
  async function otherAddress() {
    if (busy) return;
    await run(forgetCode);
    setStep("address");
  }

  if (!step) return null;
  const said = problem && (
    <p id={`${ids}-problem`} className="panel-error" role="alert">
      {problem}
    </p>
  );
  const describedBy = [problem && `${ids}-problem`, !over && `${ids}-sent`]
    .filter(Boolean)
    .join(" ");
  const buttons = (name: string) => (
    <>
      <Button type="button" variant="ghost" size="sm" onClick={leave}>
        Cancel
      </Button>
      <Button type="submit" size="sm" disabled={busy}>
        {name}
      </Button>
    </>
  );
  if (step === "address")
    return (
      <AccountFrame
        title="Sign in"
        close={leave}
        submit={() => void sendCode(email.trim())}
        first={field}
        buttons={buttons("Send code")}
      >
        <div className="grid gap-1.5">
          <Label htmlFor={`${ids}-email`}>Email</Label>
          <Input
            key="email"
            ref={field}
            id={`${ids}-email`}
            type="email"
            autoComplete="email"
            maxLength={EMAIL_MAX}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            aria-invalid={!!problem}
            aria-describedby={problem ? `${ids}-problem` : undefined}
          />
        </div>
        {said}
        <a
          className="waitlist-link"
          href={PRIVACY_NOTICE}
          target="_blank"
          rel="noopener noreferrer"
        >
          Privacy notice
        </a>
      </AccountFrame>
    );
  return (
    <AccountFrame
      title="Check your email"
      close={leave}
      submit={() => void (over ? sendCode(sentTo) : enter())}
      first={field}
      buttons={buttons(over ? "Send a new code" : "Sign in")}
    >
      {!over && (
        <p id={`${ids}-sent`}>
          If <b>{sentTo}</b> has an account or an invitation, a code is on its
          way. It works for 10&nbsp;minutes.
        </p>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor={`${ids}-code`}>Code</Label>
        <Input
          key="code"
          ref={field}
          id={`${ids}-code`}
          className="account-code"
          inputMode="numeric"
          autoComplete="one-time-code"
          spellCheck={false}
          value={spacedCode(digits)}
          onChange={({ target }) => {
            const upTo = target.value.slice(0, target.selectionStart ?? 99);
            caret.current = caretAfter(codeDigits(upTo).length);
            setDigits(codeDigits(target.value));
          }}
          aria-invalid={!!problem}
          aria-describedby={describedBy || undefined}
        />
      </div>
      {said}
      <p className="account-links">
        {!over && (
          <Quiet onClick={() => void sendCode(sentTo)}>Send a new code</Quiet>
        )}
        <Quiet onClick={() => void otherAddress()}>Use another address</Quiet>
      </p>
    </AccountFrame>
  );
}
