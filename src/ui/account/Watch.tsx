// While somebody is signed in: asks how the account's keys stand, and tells the
// writer what became of a recovery key they saved. Loads on demand.
import { useEffect, useRef, useState } from "react";
import type { Notice } from "../../core/account/kept";
import { toldNotice } from "../../platform/account/keys";
import { watchKeys } from "../../platform/account/watch";
import type { Who } from "../../platform/account/who";
import { focusAccountButton } from "./focus";
import { AlreadySetUp, FirstKeyWorks, NewerKey, NewKeyWorks } from "./notices";
import { openSync } from "./accounts";
import {
  lookAgain,
  saidEnough,
  setStanding,
  useNews,
  useWho,
  wasToldOfWaiting,
} from "./who";

/** Something to say, and what it is about: later it may not hold any more. */
type Said = { device: string } & (
  | { is: "first-works" | "new-works"; number: number }
  | { is: Notice; keys: boolean }
);
/** A recovery key that was confirmed after the writer was told to wait. */
type Works = { is: "first-works" | "new-works"; key: string };

/** What there is to say as things stand in `who`: nothing of a key that was
 *  overtaken, nor while another one waits. */
function toSay(who: Who | null, works: Works | null, read: Notice | null) {
  if (!who || who.waiting) return null;
  const { device, notice, counts, number } = who;
  if (notice && notice !== read) return { device, is: notice, keys: !!counts };
  return works && number && works.key === counts && saidEnough.of !== counts
    ? { device, is: works.is, number }
    : null;
}

export default function Watch() {
  useEffect(() => watchKeys(setStanding), []);
  const who = useWho();
  const [works, setWorks] = useState<Works | null>(null);
  const before = useRef<typeof who>(undefined);
  useEffect(() => {
    const was = before.current;
    before.current = who;
    if (!who) return;
    // It waited before this page was opened: that was told then.
    if (!was && who.waiting) wasToldOfWaiting.current = true;
    if (!was?.waiting || who.waiting) return;
    // It may also be gone because another device was first.
    if (was.waits && who.counts === was.waits && wasToldOfWaiting.current)
      setWorks({ is: `${was.waiting}-works`, key: was.waits });
    wasToldOfWaiting.current = false;
  }, [who]);

  /** Told here, and perhaps not stored yet. */
  const [read, setRead] = useState<Notice | null>(null);
  const notice = who?.notice ?? null;
  useEffect(() => {
    if (!notice) setRead(null);
  }, [notice]);

  const sync = useNews()?.standing;
  const asks =
    (sync?.is === "join" && !sync.later) ||
    (sync?.is === "off" && sync.restored === "new")
      ? sync.is
      : null;
  // Once: what couldn't be stored of an answer is asked at the next start.
  const [asked, setAsked] = useState<typeof asks>(null);
  useEffect(() => {
    if (!asks) setAsked(null);
  }, [asks]);
  useCalm(!!asks && asks !== asked, async () => {
    setAsked(asks);
    if (asks) openSync(asks);
  });

  const [said, setSaid] = useState<Said | null>(null);
  useCalm(!said && !!toSay(who ?? null, works, read), async (free) => {
    // By what is kept as it opens, not by what was true when it came up.
    const now = toSay((await lookAgain()) ?? null, works, read);
    if (!now) setWorks(null);
    else if (free()) setSaid(now);
  });
  // Told in another tab, or of another sign-in.
  const over =
    said &&
    (said.device !== who?.device ||
      ("keys" in said ? said.is !== notice : said.number !== who.number));
  useEffect(() => {
    if (over) setSaid(null);
  }, [over]);
  if (!said || over) return null;
  const close = () => {
    setSaid(null);
    if ("keys" in said) {
      setRead(said.is);
      void toldNotice(said.is);
    } else setWorks(null);
    focusAccountButton();
  };
  switch (said.is) {
    case "first-works":
      return <FirstKeyWorks unasked close={close} />;
    case "new-works":
      return <NewKeyWorks unasked number={said.number} close={close} />;
  }
  // Without keys here it was the account's first one that was refused.
  const News = said.keys ? NewerKey : AlreadySetUp;
  return <News unasked close={close} />;
}

const PAUSE = 3000;
/** Another window or menu, focus mode, and dictation: while it listens, and
 *  while its words wait to be accepted. */
const BUSY =
  '[role="dialog"], [role="menu"], .focus-mode, .dictating, .dictation-panel';
/** Calls `open` for something that isn't urgent once it may: not while the
 *  writer is busy, or typing. Again and again, for as long as it is wanted. */
function useCalm(
  wanted: boolean,
  open: (free: () => boolean) => Promise<void>,
) {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    if (!wanted) return;
    // Keys before this aren't known: the writer may be in a sentence.
    let last = Date.now();
    let over = false;
    const pressed = () => void (last = Date.now());
    const free = () =>
      !over &&
      !document.hidden &&
      Date.now() - last >= PAUSE &&
      !document.querySelector(BUSY);
    const timer = setInterval(() => {
      if (free()) void latest.current(free);
    }, 500);
    window.addEventListener("keydown", pressed, true);
    return () => {
      over = true;
      clearInterval(timer);
      window.removeEventListener("keydown", pressed, true);
    };
  }, [wanted]);
}
