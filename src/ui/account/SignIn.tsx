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
import { EMAIL_MAX, emailProblem } from "../../core/waitlistForm";
import {
  askForCode,
  enterCode,
  forgetCode,
} from "../../platform/account/account";
import { onKeptChange } from "../../platform/account/store";
import { checkNow } from "../../platform/account/watch";
import { whoIsHere } from "../../platform/account/who";
import { openForget, openRecoveryKey } from "./accounts";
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
import { lookAgain, setStanding } from "./who";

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
  /** The code that is awaited, as this window shows it: another tab may have
   *  asked for another since, also for another address. */
  const [sent, setSent] = useState({ attempt: "", email: "" });
  const [digits, setDigits] = useState("");
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const caret = useRef<number | null>(null);
  const opener = useRef(document.activeElement);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);

  const leave = useCallback(() => {
    close();
    focusAccountButton(opener.current);
  }, [close]);

  /** Goes to where things stand for `address`, or for any without one: a code
   *  may be awaited since before the page was closed, and another tab may have
   *  been first. */
  const follow = async (address: string) => {
    const now = await whoIsHere();
    if (now.is === "ok" && now.who && !now.who.signedOut) {
      // The account button shows it by the time it gets the focus.
      await lookAgain();
      return leave();
    }
    const awaited = now.is === "ok" ? now.awaited : null;
    setProblem(null);
    setOver(false);
    if (!awaited || (address && !sameAddress(address, awaited.email))) {
      if (address) setEmail(address);
      return setStep("address");
    }
    setSent(awaited);
    setEmail(awaited.email);
    setDigits("");
    setStep("code");
  };
  /** The same address was sent another code: that one counts now. What was
   *  typed stays, it may be it. */
  const newer = (awaited: typeof sent) => {
    setSent(awaited);
    if (over) setProblem(null);
    setOver(false);
  };
  /** Another tab, or a late answer to a window that was closed. What this
   *  window does itself, it follows itself. */
  const changed = async () => {
    if (busy) return;
    const now = await whoIsHere();
    if (now.is !== "ok") return;
    const signedIn = now.who && !now.who.signedOut;
    const { awaited } = now;
    const other = step === "code" && awaited?.attempt !== sent.attempt;
    if (!signedIn && other && awaited && sameAddress(sent.email, awaited.email))
      newer(awaited);
    else if (signedIn || other)
      await follow(step === "code" ? sent.email : email);
  };
  const latest = useRef({ follow, changed });
  latest.current = { follow, changed };
  useEffect(() => {
    void latest.current.follow(given);
    return onKeptChange(() => void latest.current.changed());
  }, [given]);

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
    if (answer.is === "ok" || answer.is === "changed") await follow(address);
    else if (answer.is === "wait") setProblem(NO_MORE_CODES);
    else if (answer.is === "damaged") openForget(address);
    // The server takes fewer addresses than the check here.
    else if (answer.is === "bad-request") setProblem(emailProblem("-"));
    else setProblem(problemWords(answer));
  }
  async function enter() {
    if (busy) return;
    if (!isWholeCode(digits)) return setProblem(EIGHT_DIGITS);
    const answer: { is: "ok" } | Problem = await run(async () => {
      const first = await enterCode(digits, undefined, sent.attempt);
      if (first.is !== "changed") return first;
      // Nothing was sent. Perhaps this tab wasn't told of a newer code.
      const now = await whoIsHere();
      const awaited = now.is === "ok" ? now.awaited : null;
      if (!awaited || !sameAddress(sent.email, awaited.email)) return first;
      newer(awaited);
      return enterCode(digits, undefined, awaited.attempt);
    });
    if (answer.is === "changed") return follow(sent.email);
    if (answer.is === "ok") {
      // An account without keys gets its first ones now. If the server takes
      // its time, the menu offers it later.
      setBusy(true);
      const stands = await Promise.race([
        checkNow(),
        new Promise<null>((late) => setTimeout(late, 3000, null)),
      ]);
      await lookAgain();
      if (!open.current) return;
      if (stands?.is === "ok") setStanding(stands);
      if (stands?.is === "ok" && stands.keys === "first") openRecoveryKey();
      else leave();
      return;
    }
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
    const answer = await run(() => forgetCode(sent.attempt));
    // Still kept: it would be back the next time the window opens.
    if (answer.is !== "ok" && answer.is !== "changed")
      return setProblem(problemWords(answer));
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
      submit={() => void (over ? sendCode(sent.email) : enter())}
      first={field}
      buttons={buttons(over ? "Send a new code" : "Sign in")}
    >
      {!over && (
        <p id={`${ids}-sent`}>
          If <b>{sent.email}</b> has an account or an invitation, a code is on
          its way. It works for 10&nbsp;minutes.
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
          <Quiet onClick={() => void sendCode(sent.email)}>
            Send a new code
          </Quiet>
        )}
        <Quiet onClick={() => void otherAddress()}>Use another address</Quiet>
      </p>
    </AccountFrame>
  );
}
