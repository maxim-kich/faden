// Adding a device: what each of the two shows (platform/account/adding.ts).
// Loads on demand. Every pairing starts with a press of its own, and closing
// the window ends it.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { ADDING_GROUP, spaced } from "../../core/account/typed";
import {
  addAnotherDevice,
  addThisDevice,
  type NewView,
  type OldView,
} from "../../platform/account/adding";
import { checkNow } from "../../platform/account/watch";
import { AccountStep } from "./AccountFrame";
import { openSignInAgain } from "./accounts";
import { DigitsField } from "./DigitsField";
import { focusAccountButton } from "./focus";
import { KeysUnsure } from "./notices";
import { setStanding, useWho } from "./who";
import { SIX_DIGITS, wrongDigits } from "./words";

export default function Adding({
  side,
  close,
}: {
  side: "add-this" | "add-another";
  close: () => void;
}) {
  const opener = useRef(document.activeElement);
  const leave = () => {
    close();
    focusAccountButton(opener.current);
  };
  const Side = side === "add-this" ? NewDevice : OldDevice;
  return <Side leave={leave} email={useWho()?.email ?? ""} />;
}

type Side = { leave: () => void; email: string };

/** The side that runs, if one does: one at a time, and none once the window is
 *  gone. */
function useSide<S extends { stop(): void }>() {
  const side = useRef<S | null>(null);
  useEffect(
    () => () => {
      const last = side.current;
      side.current = null;
      last?.stop();
    },
    [],
  );
  return side;
}
const SameAccount = ({ email }: { email: string }) => (
  <p className="account-quiet">
    Both devices must be online and signed in as <b>{email}</b>.
  </p>
);
const Said = ({ digits }: { digits: string }) => (
  <b className="account-said">{digits}</b>
);
const START_BOTH = <p>Start again on both devices.</p>;
const CHANGED = <p>Your sign-in or your keys changed in the meantime.</p>;

/** This device gets the keys. */
function NewDevice({ leave, email }: Side) {
  const side = useSide<ReturnType<typeof addThisDevice>>();
  const [view, setView] = useState<
    NewView | { is: "start" } | { is: "wait" } | { is: "unsure" }
  >({ is: "start" });
  const [digits, setDigits] = useState("");
  const [answered, setAnswered] = useState(false);

  function start() {
    side.current?.stop();
    setAnswered(false);
    setView({ is: "wait" });
    let finishing = false;
    const mine = addThisDevice((next) => {
      // Not what an earlier one says, nor after the window is gone.
      if (side.current !== mine) return;
      if (next.is === "digits") setDigits(spaced(next.digits, ADDING_GROUP));
      if (next.is === "finishing") finishing = true;
      if (next.is === "ended" && finishing) void afterAll(next);
      else setView(next);
    });
    side.current = mine;
  }
  /** It ended as the key was being stored: perhaps it was. */
  async function afterAll(ended: NewView) {
    const mine = side.current;
    const stands = await checkNow();
    if (side.current !== mine) return;
    const keys = stands.is === "ok" && stands.keys;
    if (keys === "unsure") setView({ is: keys });
    else if (keys === "ready" || keys === "waiting") setView({ is: "added" });
    else setView(ended);
  }

  switch (view.is) {
    case "start":
      return (
        <AccountStep
          title="Add this device"
          close={leave}
          main={["Add this device", start]}
        >
          <p>
            Your writing is locked. A device that already opens it can add this
            one.
          </p>
          <p className="account-quiet">
            Signed in as <b>{email}</b>
          </p>
        </AccountStep>
      );
    case "wait":
      return (
        <AccountStep
          title="Go to your other device"
          close={leave}
          quiet={["Cancel", leave]}
        >
          <p>
            Open Faden there. In the account menu, choose Devices, then Add a
            device.
          </p>
          <p>Six digits will then appear here.</p>
          <SameAccount email={email} />
        </AccountStep>
      );
    case "digits":
      return (
        <AccountStep
          title="Type these digits there"
          close={leave}
          quiet={["Cancel", leave]}
        >
          <p className="account-digits" translate="no">
            {digits}
          </p>
          <p>
            Type them into Faden on your other device, and nowhere else. Nobody
            will ask you for them.
          </p>
          <p className="account-quiet">
            Signed in as <b>{email}</b>
          </p>
        </AccountStep>
      );
    case "question":
      return (
        <AccountStep
          title={`Was ${digits} added?`}
          close={leave}
          busy={answered}
          answers={[
            ["No, stop", () => side.current?.stop()],
            [
              "Yes",
              () => {
                setAnswered(true);
                void side.current?.yes();
              },
            ],
          ]}
        >
          <p>
            Does your other device say that <Said digits={digits} /> was added?
          </p>
          <p>If it says to wait, wait.</p>
        </AccountStep>
      );
    case "finishing":
      return (
        <AccountStep title="One moment">
          <p>This device is being added.</p>
        </AccountStep>
      );
    case "added":
      return (
        <AccountStep
          title="This device is added"
          close={leave}
          main={["OK", leave]}
          unasked
        >
          <p>It can now open your writing.</p>
        </AccountStep>
      );
    case "unsure":
      return <KeysUnsure close={leave} unasked />;
    case "ended":
      switch (view.why) {
        case "late":
          return (
            <Over title="Ten minutes are over" leave={leave} again={start}>
              <p>This device wasn’t added, and the digits no longer work.</p>
              {START_BOTH}
            </Over>
          );
        case "signed-out":
          return (
            <SignedOut title="Not added" leave={leave} email={email}>
              <p>This device was signed out, so it wasn’t added.</p>
              <p>Sign in again, then start again on both devices.</p>
            </SignedOut>
          );
        case "changed":
        case "overtaken":
          return (
            <Over title="Not added" leave={leave} again={start}>
              {CHANGED}
              {START_BOTH}
            </Over>
          );
        case "not-kept":
          return (
            <AccountStep
              title="Not added"
              close={leave}
              main={["OK", leave]}
              unasked
            >
              <p>
                This browser can’t keep your keys, so this device wasn’t added.
                It may be a private window.
              </p>
            </AccountStep>
          );
        default:
          return (
            <Over title="Not added" leave={leave} again={start}>
              <p>
                Start again on both devices: here, and on the other one with Add
                a device.
              </p>
              <p>
                If the other one still says “added”, that was for the old
                digits.
              </p>
            </Over>
          );
      }
  }
}

/** This device has the keys, and hands them to another one. */
function OldDevice({ leave, email }: Side) {
  const ids = useId();
  const side = useSide<ReturnType<typeof addAnotherDevice>>();
  const field = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<OldView | { is: "wait" } | { is: "unsure" }>(
    { is: "wait" },
  );
  const [digits, setDigits] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** The digits were right: the new device may have the keys. */
  const [right, setRight] = useState(false);

  function start() {
    side.current?.stop();
    setDigits("");
    setProblem(null);
    setBusy(false);
    setRight(false);
    setView({ is: "wait" });
    const mine = addAnotherDevice((next) => {
      if (side.current !== mine) return;
      if (next.is === "finishing") setRight(true);
      if (next.is === "ended" && next.why === "not-ready") void notReady(next);
      else setView(next);
    });
    side.current = mine;
  }
  async function notReady(ended: OldView) {
    const mine = side.current;
    const stands = await checkNow();
    if (side.current !== mine) return;
    setStanding(stands);
    const keys = stands.is === "ok" && stands.keys;
    // Without keys it can't add any: the account button says what helps.
    if (keys === "first" || keys === "needed") leave();
    else setView(keys === "unsure" ? { is: keys } : ended);
  }
  // The press of "Add a device" opened this window.
  const latest = useRef(start);
  latest.current = start;
  useEffect(() => {
    const once = setTimeout(() => latest.current());
    return () => clearTimeout(once);
  }, []);

  async function type() {
    if (!side.current) return;
    setProblem(null);
    setBusy(true);
    const mine = side.current;
    const wrong = await mine.type(digits);
    if (side.current !== mine) return;
    setBusy(false);
    if (!wrong) return;
    field.current?.select();
    if (wrong.is === "wrong") setProblem(wrongDigits(wrong.left));
    else if (wrong.is === "not-six") setProblem(SIX_DIGITS);
  }

  const shown = spaced(digits, ADDING_GROUP);
  switch (view.is) {
    case "wait":
      return (
        <AccountStep
          title="Add a device"
          close={leave}
          quiet={["Cancel", leave]}
        >
          <p>On the new device, sign in to Faden and press Add this device.</p>
          <p>Then come back here.</p>
          <SameAccount email={email} />
        </AccountStep>
      );
    case "ready":
      return (
        <AccountStep
          title="Type the six digits"
          close={leave}
          quiet={["Cancel", leave]}
          main={["Add", () => void type()]}
          busy={busy}
          first={field}
        >
          <p id={`${ids}-where`}>
            They are on the new device’s screen, and only there. They never come
            by email or message.
          </p>
          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-digits`}>Six digits</Label>
            <DigitsField
              ref={field}
              group={ADDING_GROUP}
              id={`${ids}-digits`}
              className="account-six"
              autoComplete="off"
              digits={digits}
              onDigits={setDigits}
              aria-invalid={!!problem}
              aria-describedby={`${problem ? `${ids}-problem ` : ""}${ids}-where`}
            />
            {problem && (
              <p id={`${ids}-problem`} className="panel-error" role="alert">
                {problem}
              </p>
            )}
          </div>
          {!problem && (
            <p className="account-quiet">
              The new device calls itself{" "}
              <bdi className="account-device">{view.name}</bdi>
              <br />
              Account: <b>{email}</b>
            </p>
          )}
        </AccountStep>
      );
    case "finishing":
      return (
        <AccountStep
          title="Please wait"
          close={leave}
          quiet={["Cancel", leave]}
        >
          <p>
            The digits <Said digits={shown} /> are right. The device is being
            added.
          </p>
          <p>Don’t answer on the new device yet.</p>
        </AccountStep>
      );
    case "added":
      return (
        <AccountStep
          title={`${shown} was added`}
          close={leave}
          main={["Done", leave]}
          unasked
        >
          <p>
            The new device asks about these digits. If they are the same there,
            answer Yes.
          </p>
          <p className="account-quiet">
            Account: <b>{email}</b>
          </p>
        </AccountStep>
      );
    case "unsure":
      return <KeysUnsure close={leave} unasked />;
    case "ended":
      switch (view.why) {
        case "wrong-digits":
          return (
            <Over title="Not added" leave={leave} again={start}>
              <p>The digits were wrong three times.</p>
              <p>To try again, start again on both devices.</p>
            </Over>
          );
        case "not-ready":
          return (
            <AccountStep
              title="Not possible yet"
              close={leave}
              main={["OK", leave]}
              unasked
            >
              <p>
                Our server hasn’t confirmed this device’s keys yet. Until then
                it can’t add another one.
              </p>
              <p>Faden tries again by itself.</p>
            </AccountStep>
          );
        case "signed-out":
          return (
            <SignedOut title={LOOK} leave={leave} email={email}>
              <p>
                This device was signed out, so it can’t add another one now.
              </p>
              <p>
                If the new device wasn’t added, sign in again, then start again
                on both devices.
              </p>
            </SignedOut>
          );
        case "changed":
        case "overtaken":
          return (
            <Over title={LOOK} leave={leave} again={start}>
              {CHANGED}
              <p>If it wasn’t added, start again on both devices.</p>
            </Over>
          );
        case "late":
          if (!right)
            return (
              <Over title="Ten minutes are over" leave={leave} again={start}>
                <p>No device was added.</p>
                {START_BOTH}
              </Over>
            );
      }
      return (
        <Over title={LOOK} leave={leave} again={start}>
          <p>It has stopped, or it is already added. Go by what it says.</p>
          <p>If it wasn’t added, start again on both devices.</p>
        </Over>
      );
  }
}
const LOOK = "Look at the new device";

/** It ended, and takes another press on both devices. */
const Over = ({
  title,
  leave,
  again,
  children,
}: {
  title: string;
  leave: () => void;
  again: () => void;
  children: ReactNode;
}) => (
  <AccountStep
    title={title}
    close={leave}
    quiet={["Close", leave]}
    main={["Start again", again]}
    unasked
  >
    {children}
  </AccountStep>
);
const SignedOut = ({
  title,
  leave,
  email,
  children,
}: {
  title: string;
  leave: () => void;
  email: string;
  children: ReactNode;
}) => (
  <AccountStep
    title={title}
    close={leave}
    quiet={["Close", leave]}
    main={["Sign in again", () => openSignInAgain(email)]}
    unasked
  >
    {children}
  </AccountStep>
);
