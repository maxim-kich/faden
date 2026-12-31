// Adding a device: what each of the two shows (platform/account/adding.ts).
// Loads on demand. Every pairing starts with a press of its own, and closing
// the window ends it.
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Label } from "@/components/ui/label";
import { ADDING_GROUP, spaced } from "../../core/account/typed";
import {
  addAnotherDevice,
  addThisDevice,
  type NewView,
  type OldView,
} from "../../platform/account/adding";
import { checkNow } from "../../platform/account/watch";
import { whoIsHere } from "../../platform/account/who";
import { AccountStep } from "./AccountFrame";
import { openSignInAgain } from "./accounts";
import { DigitsField } from "./DigitsField";
import { focusAccountButton } from "./focus";
import { KeysUnsure } from "./notices";
import { setStanding, useWho } from "./who";
import { UseKey } from "./UseKey";
import { NOT_ADDED, SIX_DIGITS, wrongDigits } from "./words";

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
  const who = useWho();
  return <Side leave={leave} email={who?.email ?? ""} device={who?.device} />;
}

/** Most of these windows come by themselves, or under a button that was just
 *  pressed. */
const Step = (props: ComponentProps<typeof AccountStep>) => (
  <AccountStep readFirst photo={false} {...props} />
);
/** After Yes the server may take longer: then the writer may leave. */
const LONG = 8_000;
/** And so long for whether the keys fit, once they are here. */
const SOON = 3_000;

type Side = { leave: () => void; email: string; device?: string };

/** The side that runs, if one does: one at a time, and none once the window is
 *  gone. */
function useSide<S extends { stop(): void }>() {
  const side = useRef<S | null>(null);
  /** What it says after this isn't listened to. */
  const stop = useRef(() => {
    const last = side.current;
    side.current = null;
    last?.stop();
  }).current;
  useEffect(() => stop, [stop]);
  return [side, stop] as const;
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
function NewDevice({ leave, email, device }: Side) {
  const [side, stop] = useSide<ReturnType<typeof addThisDevice>>();
  const [view, setView] = useState<
    | NewView
    | { is: "start" }
    | { is: "wait" }
    | { is: "unsure" }
    | { is: "fifth" }
    | { is: "key" }
  >({ is: "start" });
  const [digits, setDigits] = useState("");
  const [answered, setAnswered] = useState(false);
  /** The sign-in that it began with. */
  const begun = useRef(device);
  /** Close was pressed while it took long. */
  const leaving = useRef(false);
  const [long, setLong] = useState(false);
  const finishing = view.is === "finishing";
  useEffect(() => {
    setLong(false);
    if (!finishing) return;
    const timer = setTimeout(() => setLong(true), LONG);
    return () => clearTimeout(timer);
  }, [finishing]);
  /** How often it ended without adding this device, one after the other. */
  const failed = useRef(0);
  const withKey = () => setView({ is: "key" });
  const box = (
    <p className="account-digits" translate="no">
      {digits}
    </p>
  );

  function start() {
    stop();
    begun.current = device;
    leaving.current = false;
    setAnswered(false);
    setView({ is: "wait" });
    const mine = addThisDevice((next) => {
      // Not what an earlier one says, nor after the window is gone.
      if (side.current !== mine) return;
      if (next.is === "digits") setDigits(spaced(next.digits, ADDING_GROUP));
      if (next.is === "ended") void ended(next);
      else setView(next);
    });
    side.current = mine;
  }
  /** Not added, unless the keys are here all the same: it ended as they were
   *  being stored, or another tab was first. */
  async function ended(how: NewView & { is: "ended" }) {
    const mine = side.current;
    if (how.why !== "signed-out") {
      const here = await whoIsHere();
      if (side.current !== mine) return;
      const same = here.is === "ok" && here.who?.device === begun.current;
      if (same && here.who?.counts) {
        const stands = await Promise.race([
          checkNow(),
          new Promise<null>((late) => setTimeout(late, SOON, null)),
        ]);
        if (side.current !== mine) return;
        const keys = stands?.is === "ok" ? stands.keys : "ready";
        if (keys === "unsure") return setView({ is: keys });
        if (keys === "ready" || keys === "waiting")
          return setView({ is: "added" });
      }
    }
    if (leaving.current) return leave();
    if (how.why !== "signed-out" && how.why !== "not-kept") failed.current++;
    if (failed.current < 5) return setView(how);
    failed.current = 0;
    setView({ is: "fifth" });
  }

  switch (view.is) {
    case "start":
      return (
        <Step
          title="Add this device"
          close={leave}
          quiet={[USE_KEY, withKey]}
          main={["Add this device", start]}
          // It comes after the code: an Enter that is still held starts nothing.
          unasked
        >
          <p>
            Your writing is locked. A device that already opens it can add this
            one.
          </p>
          <p>No such device at hand? Use your recovery key.</p>
          <p className="account-quiet">
            Signed in as <b>{email}</b>
          </p>
        </Step>
      );
    case "wait":
      return (
        <Step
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
        </Step>
      );
    case "digits":
      return (
        <Step
          title="Type these digits there"
          close={leave}
          quiet={["Cancel", leave]}
        >
          {box}
          <p>
            Type them into Faden on your other device, and nowhere else. Nobody
            will ask you for them.
          </p>
          <p className="account-quiet">
            Signed in as <b>{email}</b>
          </p>
        </Step>
      );
    case "question":
      return (
        <Step
          title="Was this device added?"
          close={leave}
          busy={answered}
          quiet={["No, stop", () => answered || side.current?.stop()]}
          main={[
            "Yes",
            () => {
              setAnswered(true);
              void side.current?.yes();
            },
          ]}
          // An Enter that is still held adds nothing. Yes stands where Cancel
          // was: who just meant that one gets it.
          unasked
          tooSoon={leave}
        >
          {box}
          <p>
            Does your other device say that <Said digits={digits} /> was added?
          </p>
          <p>If it says to wait, wait.</p>
        </Step>
      );
    case "finishing": {
      // Nothing is stored after it, and `ended` says if it was before.
      const giveUp = () => {
        leaving.current = true;
        side.current?.stop();
      };
      return (
        <Step
          title="One moment"
          {...(long && { close: giveUp, quiet: ["Close", giveUp] })}
        >
          <p>This device is being added.</p>
        </Step>
      );
    }
    case "added":
      return (
        <Step
          title="This device is added"
          close={leave}
          main={["OK", leave]}
          unasked
        >
          <p>It can now open your writing.</p>
        </Step>
      );
    case "unsure":
      return <KeysUnsure close={leave} unasked photo={false} />;
    case "key":
      return <UseKey leave={leave} email={email} />;
    case "fifth":
      return (
        <Step
          title="Not added again"
          close={leave}
          quiet={["Start again", start]}
          main={[USE_KEY, withKey]}
          unasked
        >
          <p>
            That was the fifth time. Your recovery key adds this device without
            the other one.
          </p>
          <p>Or try again later.</p>
        </Step>
      );
    case "ended":
      switch (view.why) {
        case "late":
          return (
            <Over
              title="Ten minutes are over"
              leave={leave}
              quiet={[USE_KEY, withKey]}
              again={start}
            >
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
            <Over
              title="Not added"
              leave={leave}
              quiet={[USE_KEY, withKey]}
              again={start}
            >
              {CHANGED}
              {START_BOTH}
            </Over>
          );
        case "not-kept":
          return (
            <Step title="Not added" close={leave} main={["OK", leave]} unasked>
              <p>{NOT_ADDED}</p>
            </Step>
          );
        default:
          return (
            <Over
              title="Not added"
              leave={leave}
              quiet={[USE_KEY, withKey]}
              again={start}
            >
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
  const [side, stop] = useSide<ReturnType<typeof addAnotherDevice>>();
  const field = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<OldView | { is: "wait" } | { is: "unsure" }>(
    { is: "wait" },
  );
  const [digits, setDigits] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** The digits that are being checked, whatever is in the field by now. */
  const checked = useRef("");
  /** Those that were right: the new device may have the keys. */
  const [right, setRight] = useState("");

  function start() {
    stop();
    setDigits("");
    setProblem(null);
    setBusy(false);
    setRight("");
    setView({ is: "wait" });
    const mine = addAnotherDevice((next) => {
      if (side.current !== mine) return;
      if (next.is === "finishing")
        setRight(spaced(checked.current, ADDING_GROUP));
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
    checked.current = digits;
    const wrong = await mine.type(digits);
    if (side.current !== mine) return;
    setBusy(false);
    if (!wrong) return;
    field.current?.select();
    if (wrong.is === "wrong") setProblem(wrongDigits(wrong.left));
    else if (wrong.is === "not-six") setProblem(SIX_DIGITS);
  }

  switch (view.is) {
    case "wait":
      return (
        <Step title="Add a device" close={leave} quiet={["Cancel", leave]}>
          <p>On the new device, sign in to Faden and press Add this device.</p>
          <p>Then come back here.</p>
          <SameAccount email={email} />
        </Step>
      );
    case "ready":
      return (
        <Step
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
        </Step>
      );
    case "finishing":
      return (
        <Step title="Please wait" close={leave} quiet={["Cancel", leave]}>
          <p>
            The digits <Said digits={right} /> are right. The device is being
            added.
          </p>
          <p>Don’t answer on the new device yet.</p>
        </Step>
      );
    case "added":
      return (
        <Step
          title={`${right} was added`}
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
        </Step>
      );
    case "unsure":
      return <KeysUnsure close={leave} unasked photo={false} />;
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
            <Step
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
            </Step>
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
        // Nothing was handed over by then.
        case "altered":
          return (
            <Over title="Not added" leave={leave} again={start}>
              {START_BOTH}
            </Over>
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
const USE_KEY = "Use your recovery key";

/** It ended, and takes another press on both devices. */
const Over = ({
  title,
  leave,
  quiet = ["Close", leave],
  again,
  children,
}: {
  title: string;
  leave: () => void;
  quiet?: [name: string, does: () => void];
  again: () => void;
  children: ReactNode;
}) => (
  <Step
    title={title}
    close={leave}
    quiet={quiet}
    main={["Start again", again]}
    unasked
  >
    {children}
  </Step>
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
  <Step
    title={title}
    close={leave}
    quiet={["Close", leave]}
    main={["Sign in again", () => openSignInAgain(email)]}
    unasked
  >
    {children}
  </Step>
);
