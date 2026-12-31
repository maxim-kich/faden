// The plain windows about devices: the list, signing one out, and forgetting
// the account on this one. Loads on demand.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { Device, Problem } from "../../core/account/answers";
import { inOrder, lastSeen } from "../../core/account/devices";
import {
  listDevices,
  signOut,
  signOutDevice,
} from "../../platform/account/account";
import { openSignInAgain } from "./accounts";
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
  | { is: "opening" | "list" | "untold" | "forget" }
  | {
      is: "this";
      text: ReactNode;
      /** Better not now: the main button waits. */
      wait: boolean;
    }
  | { is: "other"; device: Device };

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
  const opener = useRef(document.activeElement);
  const cancel = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState<View>({
    is: start === "forget" ? "forget" : "opening",
  });
  const [devices, setDevices] = useState<Device[] | null>(null);
  /** Why there is no list. */
  const [noList, setNoList] = useState<Problem | null>(null);
  const [gone, setGone] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  const who = useWho();
  const standing = useStanding();

  const leave = () => {
    close();
    focusAccountButton(opener.current);
  };
  /** What it says stays as it was when the writer was asked. */
  const askThis = (all: Device[] | null) => {
    const text =
      who?.waiting === "new"
        ? NEW_KEY_WAITS
        : who?.waiting === "first"
          ? FIRST_KEY_WAITS
          : // There is no key to come back with, and nothing to come back to.
            standing?.is === "ok" && standing.keys === "first"
            ? KEEPS
            : all?.length === 1
              ? LAST
              : USUAL;
    setProblem(null);
    setView({ is: "this", text, wait: who?.waiting === "first" });
  };
  const opening = useRef(start !== "forget");
  /** Opens with the list, or without it, and only once. */
  const show = (all: Device[] | null) => {
    if (!opening.current) return;
    opening.current = false;
    if (start === "sign-out") askThis(all);
    else setView({ is: "list" });
  };
  const latest = useRef({ show, leave });
  latest.current = { show, leave };
  useEffect(() => {
    if (start === "forget") return;
    let waits = true;
    const late = setTimeout(() => latest.current.show(null), SOON);
    void listDevices().then((found) => {
      if (!waits) return;
      if (over(found)) return latest.current.leave();
      const all = found.is === "ok" ? inOrder(found.devices) : null;
      setDevices(all);
      setNoList(found.is === "ok" ? null : found);
      latest.current.show(all);
    });
    return () => {
      waits = false;
      clearTimeout(late);
    };
  }, [start, turn]);

  /** One answer at a time, and none is taken back under way. */
  async function run(does: () => Promise<string | null>) {
    setProblem(null);
    setBusy(true);
    const wrong = await does();
    setBusy(false);
    setProblem(wrong);
  }
  const back = () => {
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
    plain: true,
    close: back,
    quiet: ["Cancel", back] as [string, () => void],
    quietRef: cancel,
    // A key that is still pressed answers nothing.
    first: cancel,
    busy,
  };

  switch (view.is) {
    case "opening":
      return null;
    case "forget":
      return (
        <AccountStep
          {...question}
          title="Forget on this device?"
          main={[
            "Forget",
            () =>
              void run(async () => {
                const answer = await signOut();
                if (answer.is !== "ok")
                  return problemWords({ is: "not-available" });
                if (email === undefined) leave();
                else openSignInAgain(email);
                return null;
              }),
          ]}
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
          {COME_BACK}
          {said}
        </AccountStep>
      );
    case "this": {
      const out = () =>
        void run(async () => {
          const answer = await signOut();
          if (answer.is !== "ok") return NOT_SIGNED_OUT;
          if (answer.told) leave();
          else setView({ is: "untold" });
          return null;
        });
      return (
        <AccountStep
          {...question}
          title="Sign out this device?"
          {...(view.wait
            ? {
                quiet: ["Sign out anyway", out],
                quietRef: undefined,
                main: ["Wait", back],
                first: undefined,
              }
            : { main: ["Sign out", out] })}
        >
          {view.text}
          {said}
        </AccountStep>
      );
    }
    case "untold":
      return (
        <AccountStep
          plain
          title="Signed out here"
          close={leave}
          main={["OK", leave]}
        >
          <p>Your writing is still on this device.</p>
          <p>
            Our server couldn’t be reached, so this device stays in your list.
            You can sign it out there from another one.
          </p>
        </AccountStep>
      );
    case "other": {
      const { id, name } = view.device;
      return (
        <AccountStep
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
                const answer = await signOutDevice(id);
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
          <p>
            Once signed out, it can’t get or send your writing. What is already
            on it stays there, for anyone who can unlock it.
          </p>
          <p>
            Lost or stolen? Change your email password first. Whoever reads your
            email can sign in again.
          </p>
          {said}
        </AccountStep>
      );
    }
    case "list":
      if (noList)
        return (
          <AccountStep
            plain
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
          </AccountStep>
        );
      return (
        <AccountStep
          plain
          title="Your devices"
          close={leave}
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
                    if (device.this) askThis(devices);
                    else setView({ is: "other", device });
                  }}
                >
                  Sign out
                </Button>
              </li>
            ))}
          </ul>
        </AccountStep>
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
const USUAL = (
  <>
    {KEEPS}
    {COME_BACK}
  </>
);
const LAST = (
  <>
    {KEEPS}
    <p>
      No other device is signed in. To come back, you need your recovery key.
    </p>
  </>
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
