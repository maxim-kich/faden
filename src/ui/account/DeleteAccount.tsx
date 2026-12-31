// Deleting the account: the question, and what became of it. From Settings, or
// once both the recovery key and the devices are lost (UseKey.tsx). Loads on
// demand.
import { useRef, useState } from "react";
import { deleteAccount } from "../../platform/account/account";
import { forgetNotes } from "../../platform/sync/notes";
import { AccountStep, Quiet } from "./AccountFrame";
import { saveBackup } from "./accounts";
import { focusAccountButton } from "./focus";
import { countAsSignedOut, useWho } from "./who";
import { problemWords } from "./words";

/** The window by itself. */
export default function DeleteWindow({ close }: { close: () => void }) {
  const opener = useRef(document.activeElement);
  const leave = () => {
    close();
    focusAccountButton(opener.current);
  };
  const who = useWho();
  // Another tab may sign in as somebody else.
  const [here] = useState(who?.device);
  return <DeleteAccount here={here} leave={leave} />;
}

export function DeleteAccount({
  here = "",
  lost,
  leave,
}: {
  /** The sign-in whose account the window is about, and no other. */
  here?: string;
  /** Nothing opens the copy on the server any more: without the photo. */
  lost?: boolean;
  leave: () => void;
}) {
  const [step, setStep] = useState<
    "ask" | "no-answer" | "deleted" | "not-removed"
  >("ask");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  /** Takes the account and its keys from this device, once it is deleted. */
  const remove = useRef<() => Promise<boolean>>(undefined);

  /** One answer at a time, and none is taken back under way. */
  async function run(does: () => Promise<void>) {
    setProblem(null);
    setBusy(true);
    await does();
    setBusy(false);
  }
  const back = () => busy || leave();

  async function ask() {
    if (!navigator.onLine) return setProblem(problemWords({ is: "no-answer" }));
    const answer = await deleteAccount(forgetNotes, here);
    switch (answer.is) {
      case "ok":
        return setStep("deleted");
      case "not-removed":
        remove.current = answer.remove;
        countAsSignedOut();
        return setStep("not-removed");
      // Also what our server says when something failed on the way.
      case "no-answer":
      case "not-available":
        return setStep("no-answer");
      case "signed-out":
        // It knows of no deletion: also after a try without an answer the
        // account is still there.
        setStep("ask");
        return setProblem("This device was signed out. Sign in again first.");
      case "changed":
        return leave();
      case "newer":
      case "damaged":
        return setProblem(problemWords(answer));
      default:
        return setProblem(problemWords({ is: "not-available" }));
    }
  }
  const again = async () => {
    if (await remove.current?.()) setStep("deleted");
  };

  // Each comes where something was just pressed.
  const its = { plain: lost, close: back, busy, readFirst: true };
  const said = problem && (
    <p className="panel-error" role="alert">
      {problem}
    </p>
  );
  switch (step) {
    case "ask":
      return (
        <AccountStep
          {...its}
          title="Delete your account?"
          quiet={["Cancel", back]}
          quietRef={cancel}
          // A key that is still pressed deletes nothing.
          first={cancel}
          main={["Delete account", () => void run(ask)]}
          danger
        >
          <p>
            {lost
              ? "Without a key, the locked copy on our server is of no use. You can delete it together with your account. This can’t be undone."
              : "Your account and the locked copy on our server are deleted. This can’t be undone."}
          </p>
          {lost && <p>What isn’t on any of your devices is lost.</p>}
          <p>
            The writing on your devices stays. To have an account again, you
            need a new invitation.
          </p>
          <p className="account-quiet">
            Backups of our database keep your email address for up to 30 days.
          </p>
          {said || (
            <p>
              <Quiet onClick={saveBackup}>Save a backup first</Quiet>
            </p>
          )}
        </AccountStep>
      );
    case "no-answer":
      return (
        <AccountStep
          {...its}
          title="No answer"
          quiet={["Close", back]}
          main={["Try again", () => void run(ask)]}
        >
          <p>
            Our server didn’t answer. Your account may be deleted, or it may
            still be there.
          </p>
          <p>
            If it is deleted, an email confirms it. If none comes in a few
            minutes, try again.
          </p>
          {said}
        </AccountStep>
      );
    case "deleted":
      return (
        <AccountStep
          {...its}
          title="Your account is deleted"
          main={["OK", back]}
        >
          <p>
            The locked copy on our server goes with it. The writing on your
            devices is still there.
          </p>
          <p>
            You can go on using Faden without an account. An email confirms the
            deletion.
          </p>
        </AccountStep>
      );
    case "not-removed":
      return (
        <AccountStep
          {...its}
          title="Your account is deleted"
          quiet={["Close", back]}
          main={["Try again", () => void run(again)]}
        >
          <p>
            But the account and its keys couldn’t be removed from this device.
            Your writing is still here.
          </p>
          <p>
            Try again now, or later with Forget on this device in the account
            menu.
          </p>
        </AccountStep>
      );
  }
}
