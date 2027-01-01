// What sync asks, and what it has to say: before this device joins the account,
// when many files were deleted on another device, after a restore, and what came
// in after joining. Loads on demand.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { answerSync, type SyncNews } from "../../syncNews";
import { AccountStep } from "./AccountFrame";
import type { SyncAsks } from "./accounts";
import { focusAccountButton } from "./focus";
import { RESTORED } from "./states";
import { useNews, useWho } from "./who";
import { FAILED, files } from "./words";

/** What the app calls a file without a title. */
const UNTITLED = "Untitled";

/** What `asks` is about, while it still holds. */
function found(news: SyncNews | null, asks: SyncAsks) {
  const standing = news?.standing;
  if (asks === "joined")
    return news?.joined ? { is: asks, ...news.joined } : null;
  if (standing?.is !== asks) return null;
  return standing.is === "off" && standing.restored !== "new" ? null : standing;
}

export default function SyncWindow({
  asks,
  close,
}: {
  asks: SyncAsks;
  close: () => void;
}) {
  const opener = useRef(document.activeElement);
  const email = useWho()?.email;
  const now = found(useNews(), asks);
  const isLater = !!now && "later" in now && now.later;
  const [wasLater] = useState(isLater);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const leave = () => {
    close();
    focusAccountButton(opener.current);
  };
  // Answered or put off in another tab, or it isn't asked any more.
  const isOver = !now || (isLater && !wasLater);
  const latest = useRef(leave);
  latest.current = leave;
  useEffect(() => {
    if (isOver) latest.current();
  }, [isOver]);
  if (isOver) return null;

  /** One answer at a time. If it isn't asked like this any more, what is asked
   *  now takes its place. */
  const run = (answer: () => Promise<boolean>) => async () => {
    if (busy) return;
    setFailed(false);
    setBusy(true);
    try {
      if (await answer()) leave();
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  /** The window goes in any case: what couldn't be stored comes back. */
  const put = (answer: () => Promise<boolean>) => () => {
    if (busy) return;
    void answer().catch(() => {});
    leave();
  };
  const later = put(answerSync.later);
  const its = { busy, readFirst: true };
  const said = failed && (
    <p className="panel-error" role="alert">
      {FAILED}
    </p>
  );
  switch (now.is) {
    case "join":
      return (
        <AccountStep
          {...its}
          title="Put your files together?"
          photo={false}
          unasked
          close={later}
          quiet={["Not now", later]}
          main={["Put together", run(answerSync.join)]}
        >
          {now.there !== undefined && (
            <dl className="account-counts">
              <div>
                <dt>On this device</dt>
                <dd>{files(now.here)}</dd>
              </div>
              <div>
                <dt>
                  In your account
                  <small>{email}</small>
                </dt>
                <dd>{files(now.there)}</dd>
              </div>
            </dl>
          )}
          <p>
            All of them are kept, and all your devices get them. They can’t be
            taken apart again.
          </p>
          <p>First, Faden saves a safety copy of this device.</p>
          {said}
        </AccountStep>
      );
    case "many-deleted": {
      const title = `${files(now.files.length)} deleted on another device`;
      return (
        <AccountStep
          // Others than before have to be read first.
          key={now.files.map(({ id }) => id).join()}
          {...its}
          plain
          title={title}
          close={later}
          aside={["Not now", later]}
          quiet={["Delete here too", run(() => answerSync.deletions("delete"))]}
          main={["Bring back", run(() => answerSync.deletions("back"))]}
        >
          <p>
            Delete them here too? They stay in Trash for 30 days. Or bring them
            back on all your devices.
          </p>
          <ul
            className="account-devices account-deleted"
            aria-label={title}
            // For the arrow keys, in a browser that doesn't do it itself.
            tabIndex={0}
          >
            {now.files.map(({ id, title, folder }) => (
              <li key={id}>
                <bdi>{title || UNTITLED}</bdi>
                <small>{folder}</small>
              </li>
            ))}
          </ul>
          {said || (
            <p className="account-quiet">
              Until you decide, this device gets and sends no changes.
            </p>
          )}
        </AccountStep>
      );
    }
    case "off": {
      const off = put(answerSync.leaveOff);
      return (
        <AccountStep
          {...its}
          plain
          title="Sync is off on this device"
          unasked
          close={off}
          quiet={["Switch on now", run(answerSync.switchOn)]}
          main={["Leave it off", off]}
        >
          <p>{RESTORED}</p>
          <p>
            Look through your writing first. Then switch sync on in the account
            menu. Your files here and in your account are then put together.
          </p>
          {said}
        </AccountStep>
      );
    }
    case "joined": {
      const done = put(answerSync.closeJoined);
      return (
        <AccountStep
          {...its}
          plain
          title="Your files are together"
          close={done}
          main={["Done", done]}
        >
          {now.came > 0 && <p>{files(now.came)} came from your account.</p>}
          <Changes
            head="New names"
            of={now.renamed}
            line={({ was, folder }) => (
              <>
                Was “<bdi>{was || UNTITLED}</bdi>”{folder && <>, in {folder}</>}
              </>
            )}
          />
          <Changes
            head="Different here and in your account"
            of={now.differed}
            line={() => "Both texts are in its version history"}
          />
          <Changes
            head="Deleted in your account"
            of={now.back}
            line={() => "Back on all your devices"}
          />
        </AccountStep>
      );
    }
  }
}

function Changes<File extends { id: string; title: string }>({
  head,
  of,
  line,
}: {
  head: string;
  of: File[];
  line: (file: File) => ReactNode;
}) {
  if (!of.length) return null;
  return (
    <>
      <h3>{head}</h3>
      <ul
        className="account-devices account-changes"
        aria-label={head}
        // For the arrow keys, if they don't all fit.
        tabIndex={0}
      >
        {of.map((file) => (
          <li key={file.id}>
            <span>
              <bdi>{file.title || UNTITLED}</bdi>
              <small>{line(file)}</small>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
