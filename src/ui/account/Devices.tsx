// The plain windows about devices: the list, signing one out, and forgetting
// the account on this one. Loads on demand.
import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import type { Device, Problem } from "../../core/account/answers";
import { inOrder, lastSeen } from "../../core/account/devices";
import {
  listDevices,
  signOut,
  signOutDevice,
} from "../../platform/account/account";
import { openAddAnotherDevice, openSignInAgain } from "./accounts";
import { AccountStep } from "./AccountFrame";
import { focusAccountButton } from "./focus";
import { useStanding, useWho } from "./who";
import { NOT_SIGNED_OUT, problemWords } from "./words";

/** There is no such list any more: the account button says why. */
const over = ({ is }: { is: string }) =>
  is === "signed-out" || is === "changed";
/** How long a window waits for the list before it opens without. */
const SOON = 800;

type View =
  /** Nothing to see until the list has come, or takes its time. */
  | { is: "opening" | "list" | "this" | "untold" | "forget" }
  | { is: "other"; device: Device };

/** The questions come where something was just pressed, in the list too. */
const Step = (props: ComponentProps<typeof AccountStep>) => (
  <AccountStep readFirst plain {...props} />
);

export default function Devices({
  start,
  damaged,
  email,
  close,
}: {
  /** The list, or one of the questions by itself. */
  start: "devices" | "sign-out" | "forget";
  /** With `forget`: the sign-in can't be read, and `email` was typed to sign
   *  in again with. */
  damaged?: boolean;
  email?: string;
  close: () => void;
}) {
  const now = { who: useWho(), standing: useStanding() };
  const opener = useRef(document.activeElement);
  const cancel = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState<View>({
    is: start === "forget" ? "forget" : "opening",
  });
  const [devices, setDevices] = useState<Device[] | null>(null);
  /** Why there is no list. */
  const [noList, setNoList] = useState<Problem | null>(null);
  const [gone, setGone] = useState("");
  /** What was here at the press that is under way: the words and the buttons
   *  stay as they were read, though the sign-in goes first. */
  const [pressed, setPressed] = useState<typeof now | null>(null);
  const busy = !!pressed;
  const [problem, setProblem] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  const { who, standing } = pressed ?? now;

  const open = useRef(true);
  const leave = () => {
    open.current = false;
    close();
    focusAccountButton(opener.current);
  };
  /** Another tab is in the way of signing out: it goes on by itself. */
  const [waits, setWaits] = useState(false);

  /** All of it is about one sign-in: the window goes with it. */
  const here = now.who && `${now.who.device} ${now.who.signedOut}`;
  const first = useRef(here);
  const changed = first.current !== undefined && here !== first.current;
  const ended = view.is === "untold";
  useEffect(() => {
    if (first.current === undefined) first.current = here;
    if (changed && !busy && !ended) latest.current.leave();
  }, [here, changed, busy, ended]);
  /** What it takes to come back, as things stand now. */
  const keys = standing?.is === "ok" && standing.keys;
  const unsure = keys === "unsure";
  const comeBack = unsure
    ? dontFit("Your writing stays on this device.")
    : who?.waiting === "new"
      ? NEW_KEY_WAITS
      : who?.waiting === "first"
        ? FIRST_KEY_WAITS
        : COME_BACK;
  const opening = useRef(start !== "forget");
  /** Opens with the list, or without it, and only once. */
  const show = () => {
    if (!opening.current) return;
    opening.current = false;
    setView({ is: start === "sign-out" ? "this" : "list" });
  };
  const latest = useRef({ show, leave });
  latest.current = { show, leave };
  useEffect(() => {
    if (start === "forget") return;
    let waits = true;
    const late = setTimeout(() => latest.current.show(), SOON);
    void listDevices().then((found) => {
      if (!waits) return;
      if (over(found)) return latest.current.leave();
      const all = found.is === "ok" ? inOrder(found.devices) : null;
      setDevices(all);
      setNoList(found.is === "ok" ? null : found);
      latest.current.show();
    });
    return () => {
      waits = false;
      clearTimeout(late);
    };
  }, [start, turn]);

  /** One answer at a time, and none is taken back under way. */
  async function run(does: () => Promise<string | null>) {
    if (busy) return;
    setProblem(null);
    setPressed(now);
    const wrong = await does();
    setPressed(null);
    setProblem(wrong);
  }
  const back = () => {
    if (waits) return leave();
    if (busy) return;
    setProblem(null);
    if (start === "devices") setView({ is: "list" });
    else leave();
  };
  const said = problem && (
    <p className="panel-error" role="alert">
      {problem}
    </p>
  );
  const question = {
    close: back,
    quiet: ["Cancel", back] as [string, () => void],
    quietRef: cancel,
    // A key that is still pressed answers nothing.
    first: cancel,
    busy,
  };
  /** Buttons for what is better not done now. */
  const better = (
    not: [string, () => void],
    anyway: [string, () => void],
  ): Partial<typeof question> & { main: [string, () => void] } => ({
    quiet: anyway,
    quietRef: undefined,
    main: not,
    first: undefined,
  });
  const out = () => signOut(who?.device || undefined, () => setWaits(true));

  switch (view.is) {
    case "opening":
      return null;
    case "forget": {
      const forget = () =>
        void run(async () => {
          const answer = await out();
          if (!open.current) return null;
          if (answer.is === "changed") leave();
          else if (answer.is !== "ok")
            return problemWords({ is: "not-available" });
          else if (email === undefined) leave();
          else openSignInAgain(email);
          return null;
        });
      return (
        <Step
          {...question}
          title="Forget on this device?"
          {...(unsure
            ? better(["Cancel", back], ["Forget anyway", forget])
            : { main: ["Forget", forget] })}
        >
          {damaged && (
            <p>
              Your sign-in on this device can’t be read. Forget it here, then
              sign in again.
            </p>
          )}
          <p>
            This removes the account and its keys from this device. Your writing
            stays here.
          </p>
          {unsure ? dontFit() : comeBack}
          {said}
        </Step>
      );
    }
    case "this": {
      const signOutHere = () =>
        void run(async () => {
          const answer = await out();
          if (!open.current) return null;
          if (answer.is === "changed") leave();
          else if (answer.is !== "ok") return NOT_SIGNED_OUT;
          else if (answer.told) leave();
          else setView({ is: "untold" });
          return null;
        });
      const anyway: [string, () => void] = ["Sign out anyway", signOutHere];
      return (
        <Step
          {...question}
          title="Sign out this device?"
          {...(unsure
            ? better(["Cancel", back], anyway)
            : who?.waiting === "first"
              ? better(["Wait", back], anyway)
              : { main: ["Sign out", signOutHere] })}
        >
          {!unsure && who?.waiting !== "new" && KEEPS}
          {comeBack !== COME_BACK
            ? comeBack
            : // There is no key to come back with, and nothing to come back to.
              keys !== "first" && (devices?.length === 1 ? LAST : COME_BACK)}
          {said}
        </Step>
      );
    }
    case "untold":
      return (
        <Step title="Signed out here" close={leave} main={["OK", leave]}>
          <p>Your writing is still on this device.</p>
          <p>
            Our server couldn’t be reached, so this device stays in your list.
            You can sign it out there from another one.
          </p>
        </Step>
      );
    case "other": {
      const { id, name } = view.device;
      return (
        <Step
          {...question}
          title={
            <>
              Sign out <bdi>{name}</bdi>?
            </>
          }
          main={[
            "Sign out",
            () =>
              void run(async () => {
                const answer = await signOutDevice(id, who?.device);
                if (over(answer)) {
                  leave();
                  return null;
                }
                if (answer.is !== "ok") return problemWords(answer);
                setDevices((all) => all && all.filter((d) => d.id !== id));
                setGone(name);
                setView({ is: "list" });
                return null;
              }),
          ]}
        >
          {devices?.some((d) => d.id !== id && d.name === name) && (
            <p className="account-quiet">{lastSeen(view.device)}</p>
          )}
          <p>
            Once signed out, it can’t get or send your writing. What is already
            on it stays there, for anyone who can unlock it.
          </p>
          <p>
            Lost or stolen? Change your email password first. Whoever reads your
            email can sign in again.
          </p>
          {said}
        </Step>
      );
    }
    case "list":
      if (noList)
        return (
          <Step
            title="Your devices"
            close={leave}
            quiet={["Close", leave]}
            main={["Try again", () => setTurn((n) => n + 1)]}
          >
            <p>
              {noList.is === "no-answer"
                ? "The list can’t be shown while you’re offline."
                : problemWords(noList)}
            </p>
          </Step>
        );
      return (
        <Step
          title="Your devices"
          close={leave}
          quiet={
            // Without the keys it can't.
            standing?.is === "ok" && ["first", "needed"].includes(standing.keys)
              ? undefined
              : ["Add a device", openAddAnotherDevice]
          }
          main={["Done", leave]}
        >
          {gone && (
            <p role="status">
              <bdi>{gone}</bdi> is signed out.
            </p>
          )}
          <ul className="account-devices" aria-busy={!devices}>
            {devices?.map((device) => (
              <li key={device.id}>
                <span>
                  <bdi>{device.name}</bdi>
                  <small>{lastSeen(device)}</small>
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Sign out ${device.name}`}
                  onClick={() => {
                    setGone("");
                    setProblem(null);
                    if (device.this) setView({ is: "this" });
                    else setView({ is: "other", device });
                  }}
                >
                  Sign out
                </Button>
              </li>
            ))}
          </ul>
        </Step>
      );
  }
}

const KEEPS = (
  <p>
    Once signed out, this device keeps your writing but no longer sends changes.
  </p>
);
const COME_BACK = (
  <p>To come back, you need your recovery key or another of your devices.</p>
);
const LAST = (
  <p>No other device is signed in. To come back, you need your recovery key.</p>
);
const NEW_KEY_WAITS = (
  <>
    <p>
      Your new recovery key isn’t confirmed yet. Keep both keys, the new one and
      the one before.
    </p>
    <p>To come back, you need one of them or another of your devices.</p>
  </>
);
const FIRST_KEY_WAITS = (
  <p>Your recovery key isn’t confirmed yet. Keep it, but it may not work.</p>
);
/** `stays`: where the window doesn't say so before. */
const dontFit = (stays?: string) => (
  <>
    <p>
      The keys here and on our server don’t fit together. This device may be the
      only one that can open what is on our server.
    </p>
    <p>If you go on, that may be lost. {stays}</p>
  </>
);
