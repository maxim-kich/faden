// Adding a device: what each of the two shows (platform/account/adding.ts).
// Loads on demand. Every pairing starts with a press of its own, and closing
// the window ends it.
import { useEffect, useId, useRef, useState, type ComponentProps } from "react";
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
import { FAILED, NOT_KEPT, wrongDigits } from "./words";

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
  const email = who?.email ?? "";
  return (
    <Side
      leave={leave}
      email={email}
      device={who?.device}
      signInFirst={who?.signedOut ? () => openSignInAgain(email) : undefined}
    />
  );
}

/** Most of these windows come by themselves, or under a button that was just
 *  pressed. */
const Step = (props: ComponentProps<typeof AccountStep>) => (
  <AccountStep readFirst photo={false} {...props} />
);
/** The server may take longer with the keys: then the writer may leave. */
const LONG = 8_000;
/** And so long for whether the keys fit, once they are here. */
const SOON = 3_000;

type Side = {
  leave: () => void;
  email: string;
  device?: string;
  /** What starting again takes where this device was signed out. */
  signInFirst?: () => void;
};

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
/** This device gets the keys. */
function NewDevice({ leave, email, device, signInFirst }: Side) {
  const [side, stop] = useSide<ReturnType<typeof addThisDevice>>();
  const [view, setView] = useState<
    | NewView
    | { is: "start" }
    | { is: "wait" }
    | { is: "unsure" }
    | { is: "key" }
  >({ is: "start" });
  const [digits, setDigits] = useState("");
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
  const withKey = () => setView({ is: "key" });

  function start() {
    stop();
    begun.current = device;
    leaving.current = false;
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
    setView(how);
  }

  const again = signInFirst ?? start;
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
        <Step title="One moment" close={leave} quiet={["Cancel", leave]}>
          <p>Six digits will appear here.</p>
        </Step>
      );
    case "digits":
      return (
        <Step
          title="Type these on your other device"
          close={leave}
          quiet={["Cancel", leave]}
        >
          <p className="account-digits" translate="no">
            {digits}
          </p>
          <p>
            Open Faden there. In the account menu, choose Account, then Show
            devices, then Add a device.
          </p>
          <p>
            Type them only into Faden on your other device. Don’t tell them to
            anybody.
          </p>
          <SameAccount email={email} />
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
    case "ended":
      if (view.why === "not-kept")
        return (
          <Step title="Not added" close={leave} main={["OK", leave]} unasked>
            <p>{NOT_KEPT}</p>
          </Step>
        );
      return (
        <Step
          title="Not added"
          close={leave}
          quiet={[USE_KEY, withKey]}
          main={["Start again", again]}
          unasked
        >
          <p>Start again on both devices.</p>
          {MAYBE_ANOTHER.has(view.why) && (
            <p>
              If your other device says it was added, somebody else may have
              used the digits. Sign out the device you don’t know there.
            </p>
          )}
        </Step>
      );
  }
}
/** How it ends here if somebody else saw the digits and was quicker. Not where
 *  this browser failed, or the account has other keys by now. */
const MAYBE_ANOTHER = new Set<(NewView & { is: "ended" })["why"]>([
  "gone",
  "late",
  "wrong-digits",
  "changed",
  "out-of-order",
  "signed-out",
]);

/** This device has the keys, and hands them to another one. */
function OldDevice({ leave, email, signInFirst }: Side) {
  const ids = useId();
  const [side, stop] = useSide<ReturnType<typeof addAnotherDevice>>();
  const field = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<OldView | { is: "wait" } | { is: "unsure" }>(
    { is: "wait" },
  );
  const [digits, setDigits] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  function start() {
    stop();
    setDigits("");
    setProblem(null);
    setView({ is: "wait" });
    const mine = addAnotherDevice((next) => {
      if (side.current !== mine) return;
      if (next.is === "ready" && next.left) setProblem(wrongDigits(next.left));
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

  function type() {
    if (!side.current) return;
    setProblem(null);
    if (side.current.type(digits)) return;
    setProblem(wrongDigits());
    field.current?.select();
  }

  // Wrong digits stand in the field again, ready to be typed over.
  const isWrong = !!problem && view.is === "ready";
  useEffect(() => {
    if (isWrong) field.current?.select();
  }, [isWrong]);

  const again = signInFirst ?? start;
  switch (view.is) {
    case "wait":
    case "ready":
      return (
        <Step
          title="Add a device"
          close={leave}
          quiet={["Cancel", leave]}
          main={["Add", type]}
          first={field}
        >
          <p>On the new device, sign in to Faden and press Add this device.</p>
          <p id={`${ids}-where`}>
            Six digits are then on its screen, and only there. They never come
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
              {view.is === "ready" && (
                <>
                  The new device calls itself{" "}
                  <bdi className="account-device">{view.name}</bdi>
                  <br />
                </>
              )}
              Account: <b>{email}</b>
            </p>
          )}
        </Step>
      );
    case "checking":
    case "finishing":
      return (
        <Step title="One moment" close={leave} quiet={["Cancel", leave]}>
          <p>The digits are being checked.</p>
        </Step>
      );
    case "added":
      return (
        <Step
          title="The new device is added"
          close={leave}
          main={["Done", leave]}
          unasked
        >
          <p>It can now open your writing.</p>
          <p className="account-quiet">
            Account: <b>{email}</b>
          </p>
        </Step>
      );
    case "unsure":
      return <KeysUnsure close={leave} unasked photo={false} />;
    case "ended":
      if (view.why === "not-ready")
        return (
          <Step
            title="Not possible yet"
            close={leave}
            main={["OK", leave]}
            unasked
          >
            <p>{FAILED}</p>
          </Step>
        );
      // What came of it here isn't always what came of it there.
      return (
        <Step
          title="Look at the new device"
          close={leave}
          quiet={["Close", leave]}
          main={["Start again", again]}
          unasked
        >
          <p>
            Go by what it says. If it wasn’t added, start again on both devices.
          </p>
        </Step>
      );
  }
}
const USE_KEY = "Use your recovery key";
